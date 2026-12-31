import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  processColor,
  type ScrollView as NativeScrollView,
} from "react-native";

import {
  aiReviewSectionCommitsRpc,
  aiReviewSectionDiffRpc,
  type AiReviewDocument,
  type FileStatus,
  type LineComment,
  type ReviewAnnotation,
  type ReviewSearchHit,
  type ReviewSection,
  type SectionFileDiff,
  type SectionGitTarget,
} from "../../shared/ai-review";
import { watchRpc } from "../../shared/changes";
import type { diffRpc } from "../../shared/diff";
import type { TextRange } from "../changed-text";
import { pairingOf } from "../changed-words";
import { DiffLine } from "../diff-line";
import {
  githubDiffPaletteOf,
  monospace,
  useStyles,
  type GitHubDiffPalette,
} from "../diff-styles";
import type { FoundRange } from "../find";
import { FontSizesContext } from "../fonts";
import { createUniqueKeyId } from "../keyboard";
import { contextGaps, lineKey, numberLines } from "../lines";
import type { NumberedLine } from "../lines";
import { Separator } from "../separator";
import { rowKey, rowsOf, sides } from "../side-by-side";
import { Subscribed } from "../subscribed";
import { tintOf } from "../tints";
import {
  hasVisibleDwellSupport,
  scrollElementToTopInContainer,
  scrollToTop,
  stopScrollAnchoring,
  useFileViewed,
} from "../web";
import { useWindowFocus } from "../window-events";
import {
  ActiveReplyContext,
  AnnotationCard,
  InlineLineCommentComposer,
  LineCommentCard,
  ScrollContainerIdContext,
  ScrollContainerNodeContext,
} from "./annotation-card";
import {
  FileContextButton,
  FileContextGap,
  FullFileView,
  type FileLinesSource,
} from "./file-context";
import {
  buildGitHubFileTree,
  categoryMeta,
  compareGitHubDiffPath,
  diffstatBlocksOf,
  formatBranchRangeLabel,
  formatLineRange,
  inferFileStatus,
  isAnnotationAwaitingReply,
  isLineCommentAwaitingReply,
  isLineInAnnotation,
  lineAnchorKey,
  matchAnnotationsToHunks,
  parseManualGitTargetInput,
  sectionGuideItemsOf,
  sourceBadgeLabel,
  type FileTreeNode,
  type SectionGuideItem,
} from "./review-helpers";

type Diff = RpcOutput<typeof diffRpc>;
type Hunk = Diff["hunks"][number];

const noRanges: readonly TextRange[] = [];
const noFound: readonly FoundRange[] = [];

export type DiffMode = "auto" | "split" | "inline";
export type ExplanationPlacement = "beside" | "inline";

interface CommentDraftAnchor {
  path: string;
  hunkIndex: number;
  side: "new" | "old";
  line: number;
}

export interface ScrollRequest {
  key: string;
  path: string;
  nonce: number;
  searchHit?: ReviewSearchHit | undefined;
}

const fullFileTextKinds = new Set(["text", "whitespace", "mode", "renamed", "unchanged"]);

function searchAnchor(hit: ReviewSearchHit): string {
  return `search:${JSON.stringify([hit.sectionId, hit.path, hit.side, hit.line])}`;
}

interface SearchLineSelection {
  hit: ReviewSearchHit;
  nonce: number;
  onLayout: (row: View | null, nonce: number) => void;
}

export interface SectionDiffViewProps {
  workspaceDirectory: string;
  review: AiReviewDocument;
  section: ReviewSection;
  gitOverride?: SectionGitTarget | undefined;
  onChangeGitOverride: (next: SectionGitTarget | null) => void;
  hideWhitespace: boolean;
  diffMode: DiffMode;
  explanationPlacement: ExplanationPlacement;
  panelWidth: number;
  wantedSidebarWidth: number | null;
  onChangeSidebarWidth: (width: number | null) => void;
  selectedFile: string | null;
  onSelectFile: (path: string | null) => void;
  activeAnnotationId: string | null;
  onSelectAnnotation: (annotationId: string | null) => void;
  scrollRequest: ScrollRequest | null;
  draftTextOf: (annotationId: string) => string;
  commentDraftTextOf: (commentId: string) => string;
  savingDraftIds: ReadonlySet<string>;
  unreadAnnotationIds: ReadonlySet<string>;
  newAgentReplyAnnotationIds: ReadonlySet<string>;
  unreadCommentIds: ReadonlySet<string>;
  newAgentReplyCommentIds: ReadonlySet<string>;
  unreadDiffPaths: ReadonlySet<string>;
  onFilesDiffUpdated: (sectionId: string, paths: readonly string[]) => void;
  onClearFileDiffUnread: (sectionId: string, path: string) => void;
  onClearFileAllUnread: (sectionId: string, path: string) => void;
  onClearAnnotationUnread: (annotationId: string) => void;
  onClearCommentUnread: (commentId: string) => void;
  refreshToken: number;
  sending: boolean;
  onToggleResolved: (annotationId: string, resolved: boolean) => void;
  onChangeDraftText: (annotationId: string, text: string) => void;
  onSendImmediateReply: (annotationId: string) => Promise<void>;
  onDeleteReply: (annotationId: string, replyId: string) => Promise<void>;
  onAddLineComment: (
    path: string,
    side: "new" | "old",
    line: number,
    body: string,
    sendNow: boolean,
  ) => Promise<void>;
  onEditLineComment: (commentId: string, body: string) => Promise<void>;
  onDeleteLineComment: (commentId: string) => Promise<void>;
  onSendLineCommentImmediate: (commentId: string) => Promise<void>;
  onToggleLineCommentResolved: (commentId: string, resolved: boolean) => void;
  onChangeCommentDraftText: (commentId: string, text: string) => void;
  onSendLineCommentFollowUp: (commentId: string) => Promise<void>;
  onDeleteLineCommentReply: (commentId: string, replyId: string) => Promise<void>;
  theme: PluginTheme;
}

function quickTextHash(text: string): string {
  let hash = 2166136261;

  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0).toString(36);
}

function sectionSourceCacheKey(source: ReviewSection["source"]): string {
  switch (source.kind) {
    case "working":
    case "staged":
    case "unstaged":
      return source.kind;
    case "commit":
      return `commit:${source.commit}`;
    case "range":
      return `range:${source.from}..${source.to ?? ""}`;
    case "patch":
      return `patch:${String(source.patch.length)}:${quickTextHash(source.patch)}`;
  }
}

function lineNumberOnSide(line: NumberedLine, side: "new" | "old"): number | undefined {
  return side === "old" ? line.oldNumber : line.newNumber;
}

function defaultSideAndLine(
  line: NumberedLine,
): { side: "new" | "old"; number: number } | undefined {
  if (line.newNumber !== undefined) {
    return { side: "new", number: line.newNumber };
  }

  if (line.oldNumber !== undefined) {
    return { side: "old", number: line.oldNumber };
  }

  return undefined;
}

function FileStatusBadge({
  status,
  palette,
}: {
  status: FileStatus;
  palette: GitHubDiffPalette;
}): ReactElement {
  const label =
    status === "added"
      ? "新增文件"
      : status === "deleted"
        ? "删除文件"
        : status === "renamed"
          ? "重命名文件"
          : "修改文件";
  const color =
    status === "added"
      ? palette.addedText
      : status === "deleted"
        ? palette.removedText
        : status === "renamed"
          ? palette.renamedText
          : palette.modifiedText;

  return (
    <View
      accessibilityLabel={label}
      style={{
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: color,
        flexShrink: 0,
      }}
    />
  );
}

function DiffstatBar({
  added,
  removed,
  palette,
}: {
  added: number;
  removed: number;
  palette: GitHubDiffPalette;
}): ReactElement {
  const blocks = diffstatBlocksOf(added, removed, 5);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
      {blocks.map((block, idx) => (
        <View
          key={idx}
          style={{
            width: 7,
            height: 7,
            borderRadius: 1.5,
            backgroundColor:
              block === "added"
                ? palette.addedText
                : block === "removed"
                  ? palette.removedText
                  : palette.neutralBlock,
          }}
        />
      ))}
    </View>
  );
}

function HunkBlock({
  path,
  hunk,
  hunkIndex,
  searchLine,
  sideBySide,
  showBeside,
  rightRailWidth,
  hunkAnnotations,
  hunkComments,
  byLine,
  activeAnnotationId,
  onSelectAnnotation,
  draftTextOf,
  commentDraftTextOf,
  savingDraftIds,
  unreadAnnotationIds,
  newAgentReplyAnnotationIds,
  unreadCommentIds,
  newAgentReplyCommentIds,
  onClearAnnotationUnread,
  onClearCommentUnread,
  commenting,
  onStartComment,
  onCancelComment,
  sending,
  onToggleResolved,
  onChangeDraftText,
  onSendImmediateReply,
  onDeleteReply,
  onAddLineComment,
  onEditLineComment,
  onDeleteLineComment,
  onSendLineCommentImmediate,
  onToggleLineCommentResolved,
  onChangeCommentDraftText,
  onSendLineCommentFollowUp,
  onDeleteLineCommentReply,
  theme,
}: {
  path: string;
  hunk: Hunk;
  hunkIndex: number;
  searchLine?: SearchLineSelection | undefined;
  sideBySide: boolean;
  showBeside: boolean;
  rightRailWidth: number;
  hunkAnnotations: readonly ReviewAnnotation[];
  hunkComments: readonly LineComment[];
  byLine: ReadonlyMap<
    string,
    { annotations: ReviewAnnotation[]; lineComments: LineComment[] }
  >;
  activeAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  draftTextOf: (annotationId: string) => string;
  commentDraftTextOf: (commentId: string) => string;
  savingDraftIds: ReadonlySet<string>;
  unreadAnnotationIds: ReadonlySet<string>;
  newAgentReplyAnnotationIds: ReadonlySet<string>;
  unreadCommentIds: ReadonlySet<string>;
  newAgentReplyCommentIds: ReadonlySet<string>;
  onClearAnnotationUnread: (annotationId: string) => void;
  onClearCommentUnread: (commentId: string) => void;
  commenting: CommentDraftAnchor | null;
  onStartComment: (anchor: CommentDraftAnchor) => void;
  onCancelComment: () => void;
  sending: boolean;
  onToggleResolved: (annotationId: string, resolved: boolean) => void;
  onChangeDraftText: (annotationId: string, text: string) => void;
  onSendImmediateReply: (annotationId: string) => Promise<void>;
  onDeleteReply: (annotationId: string, replyId: string) => Promise<void>;
  onAddLineComment: (
    path: string,
    side: "new" | "old",
    line: number,
    body: string,
    sendNow: boolean,
  ) => Promise<void>;
  onEditLineComment: (commentId: string, body: string) => Promise<void>;
  onDeleteLineComment: (commentId: string) => Promise<void>;
  onSendLineCommentImmediate: (commentId: string) => Promise<void>;
  onToggleLineCommentResolved: (commentId: string, resolved: boolean) => void;
  onChangeCommentDraftText: (commentId: string, text: string) => void;
  onSendLineCommentFollowUp: (commentId: string) => Promise<void>;
  onDeleteLineCommentReply: (commentId: string, replyId: string) => Promise<void>;
  theme: PluginTheme;
}): ReactElement {
  const diffStyles = useStyles(theme);
  const gh = useMemo(() => githubDiffPaletteOf(theme), [theme]);
  const fonts = useContext(FontSizesContext);
  const scrollContainerId = useContext(ScrollContainerIdContext);
  const searchRow = useRef<View>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const lines = useMemo(() => numberLines(hunk), [hunk]);
  const pairing = useMemo(() => pairingOf(lines), [lines]);
  const rows = useMemo(
    () => (sideBySide ? rowsOf(lines, pairing.partners) : undefined),
    [sideBySide, lines, pairing.partners],
  );

  const oldCount = useMemo(() => lines.filter((l) => l.kind !== "added").length, [lines]);
  const newCount = useMemo(() => lines.filter((l) => l.kind !== "removed").length, [lines]);
  const activeAnn = useMemo(
    () => hunkAnnotations.find((ann) => ann.id === activeAnnotationId),
    [hunkAnnotations, activeAnnotationId],
  );
  const hit = searchLine?.hit;
  const found: readonly FoundRange[] =
    hit === undefined
      ? noFound
      : [{ start: hit.column, end: hit.column + hit.match.length, current: true }];

  function isSearchLine(line: NumberedLine | undefined, side?: "old" | "new") {
    return (
      hit !== undefined &&
      line !== undefined &&
      (side === undefined || side === hit.side) &&
      lineNumberOnSide(line, hit.side) === hit.line
    );
  }

  function searchRowProps(current: boolean) {
    if (!current || searchLine === undefined || scrollContainerId === null) {
      return undefined;
    }

    return {
      nativeID: `${scrollContainerId}__${searchAnchor(searchLine.hit)}`,
      ref: searchRow,
      onLayout:
        Platform.OS === "web"
          ? undefined
          : () => {
              searchLine.onLayout(searchRow.current, searchLine.nonce);
            },
    };
  }

  const styles = useMemo(
    () =>
      StyleSheet.create({
        wrap: {
          borderTopWidth: 1,
          borderColor: theme.colors.border,
        },
        hunkHeader: {
          paddingHorizontal: 12,
          paddingVertical: 4,
          backgroundColor: gh.hunkBg,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
        },
        hunkHeaderText: {
          fontFamily: monospace,
          fontSize: fonts.small,
          color: gh.hunkText,
        },
        pairedBody: {
          flexDirection: "row",
          alignItems: "stretch",
        },
        codeColumn: {
          flex: 1,
          minWidth: 0,
        },
        railColumn: {
          width: rightRailWidth,
          borderLeftWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          padding: 10,
          gap: 10,
        },
        railEmptyText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
          fontStyle: "italic",
        },
        annotatedRow: {
          borderLeftWidth: 2,
          borderLeftColor: tintOf(processColor(theme.colors.accent), 0.55) ?? theme.colors.accent,
        },
        activeAnnotatedRow: {
          borderLeftWidth: 3,
          borderLeftColor: theme.colors.accent,
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.08) ?? "transparent",
        },
        inlineCardsWrap: {
          paddingHorizontal: 16,
          paddingVertical: 8,
          gap: 8,
          backgroundColor: theme.colors.surface0,
          borderTopWidth: 1,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
        },
        composerPad: {
          paddingHorizontal: 14,
          paddingVertical: 6,
          backgroundColor: theme.colors.surface0,
        },
      }),
    [theme, gh, fonts, rightRailWidth],
  );

  function lineHighlightStyle(line: NumberedLine, preferredSide?: "new" | "old") {
    const checkSide = (side: "new" | "old") => {
      const num = lineNumberOnSide(line, side);

      if (num === undefined) {
        return { covered: false, active: false };
      }

      const active = activeAnn !== undefined && isLineInAnnotation(activeAnn, side, num);
      const covered = hunkAnnotations.some((ann) => isLineInAnnotation(ann, side, num));

      return { covered, active };
    };

    const result =
      preferredSide !== undefined
        ? checkSide(preferredSide)
        : (() => {
            const n = checkSide("new");
            const o = checkSide("old");

            return { covered: n.covered || o.covered, active: n.active || o.active };
          })();

    if (result.active) {
      return styles.activeAnnotatedRow;
    }

    if (result.covered) {
      return styles.annotatedRow;
    }

    return undefined;
  }

  function renderAnnotationCards(
    annotations: readonly ReviewAnnotation[],
    comments: readonly LineComment[],
  ): ReactElement[] {
    return [
      ...annotations.map((ann) => (
        <AnnotationCard
          key={ann.id}
          annotation={ann}
          highlighted={ann.id === activeAnnotationId}
          hasUnreadUpdate={unreadAnnotationIds.has(ann.id)}
          hasNewAgentReply={newAgentReplyAnnotationIds.has(ann.id)}
          awaitingReply={isAnnotationAwaitingReply(ann)}
          draftText={draftTextOf(ann.id)}
          savingDraft={savingDraftIds.has(ann.id)}
          sending={sending}
          onSelect={() => {
            onClearAnnotationUnread(ann.id);
            onSelectAnnotation(ann.id);
          }}
          onMarkRead={() => {
            onClearAnnotationUnread(ann.id);
          }}
          onToggleResolved={(resolved) => {
            onClearAnnotationUnread(ann.id);
            onToggleResolved(ann.id, resolved);
          }}
          onChangeDraftText={(text) => {
            onChangeDraftText(ann.id, text);
          }}
          onSendImmediateReply={() => onSendImmediateReply(ann.id)}
          onDeleteReply={(replyId) => onDeleteReply(ann.id, replyId)}
          theme={theme}
        />
      )),
      ...comments.map((cmt) => (
        <LineCommentCard
          key={cmt.id}
          comment={cmt}
          hasUnreadUpdate={unreadCommentIds.has(cmt.id)}
          hasNewAgentReply={newAgentReplyCommentIds.has(cmt.id)}
          awaitingReply={isLineCommentAwaitingReply(cmt)}
          draftText={commentDraftTextOf(cmt.id)}
          savingDraft={savingDraftIds.has(`cmt:${cmt.id}`)}
          sending={sending}
          onMarkRead={() => {
            onClearCommentUnread(cmt.id);
          }}
          onToggleResolved={(resolved) => {
            onClearCommentUnread(cmt.id);
            onToggleLineCommentResolved(cmt.id, resolved);
          }}
          onChangeDraftText={(text) => {
            onChangeCommentDraftText(cmt.id, text);
          }}
          onSendFollowUpReply={() => onSendLineCommentFollowUp(cmt.id)}
          onDeleteReply={(replyId) => onDeleteLineCommentReply(cmt.id, replyId)}
          onEdit={(body) => onEditLineComment(cmt.id, body)}
          onDelete={() => onDeleteLineComment(cmt.id)}
          onSendImmediate={() => onSendLineCommentImmediate(cmt.id)}
          theme={theme}
        />
      )),
    ];
  }

  function renderComposerIfAt(side: "new" | "old", lineNumber: number | undefined): ReactElement | null {
    if (
      commenting === null ||
      lineNumber === undefined ||
      commenting.path !== path ||
      commenting.hunkIndex !== hunkIndex ||
      commenting.side !== side ||
      commenting.line !== lineNumber
    ) {
      return null;
    }

    return (
      <View style={styles.composerPad}>
        <InlineLineCommentComposer
          path={path}
          side={side}
          line={lineNumber}
          sending={sending}
          onSaveDraft={async (body) => {
            await onAddLineComment(path, side, lineNumber, body, false);
            onCancelComment();
          }}
          onSendImmediate={async (body) => {
            await onAddLineComment(path, side, lineNumber, body, true);
            onCancelComment();
          }}
          onCancel={onCancelComment}
          theme={theme}
        />
      </View>
    );
  }

  const codeElements =
    rows !== undefined
      ? rows.flatMap((row) => {
          const rKey = rowKey(row);
          const oldLine = row.old?.line;
          const newLine = row.new?.line;
          const inlineCards: ReactElement[] = [];

          if (!showBeside) {
            const oldBucket =
              oldLine?.oldNumber !== undefined
                ? byLine.get(lineAnchorKey("old", oldLine.oldNumber))
                : undefined;
            const newBucket =
              newLine?.newNumber !== undefined
                ? byLine.get(lineAnchorKey("new", newLine.newNumber))
                : undefined;
            const seenAnn = new Set<string>();
            const seenCmt = new Set<string>();
            const anns: ReviewAnnotation[] = [];
            const cmts: LineComment[] = [];

            for (const bucket of [newBucket, oldBucket]) {
              for (const ann of bucket?.annotations ?? []) {
                if (!seenAnn.has(ann.id)) {
                  seenAnn.add(ann.id);
                  anns.push(ann);
                }
              }

              for (const cmt of bucket?.lineComments ?? []) {
                if (!seenCmt.has(cmt.id)) {
                  seenCmt.add(cmt.id);
                  cmts.push(cmt);
                }
              }
            }

            if (anns.length > 0 || cmts.length > 0) {
              inlineCards.push(
                <View key={`${rKey}:cards`} style={styles.inlineCardsWrap}>
                  {renderAnnotationCards(anns, cmts)}
                </View>,
              );
            }
          }

          const composerNode =
            renderComposerIfAt("new", newLine?.newNumber) ??
            renderComposerIfAt("old", oldLine?.oldNumber);
          const isMatchingRow = isSearchLine(oldLine, "old") || isSearchLine(newLine, "new");

          return [
            <View
              key={isMatchingRow ? `${rKey}:${String(searchLine?.nonce)}` : rKey}
              style={diffStyles.line}
              {...searchRowProps(isMatchingRow)}
            >
              {sides.map((side) => {
                const shown = row[side];
                const num = shown === undefined ? undefined : lineNumberOnSide(shown.line, side);
                const cellHoverKey = `${rKey}:${side}`;
                const canComment = num !== undefined;

                return (
                  <View
                    key={side}
                    style={[
                      diffStyles.half,
                      diffStyles[side],
                      shown !== undefined ? lineHighlightStyle(shown.line, side) : undefined,
                    ]}
                  >
                    {shown === undefined ? (
                      <View style={diffStyles.filler} />
                    ) : (
                      <DiffLine
                        id={`air:${path}:${String(hunkIndex)}:${side}:${String(shown.index)}`}
                        line={shown.line}
                        selected={false}
                        side={side}
                        selectable
                        changes={pairing.changes[shown.index] ?? noRanges}
                        found={isSearchLine(shown.line, side) ? found : noFound}
                        pointer={{
                          onPointerEnter: () => {
                            setHoveredKey(cellHoverKey);
                          },
                          onPointerLeave: () => {
                            setHoveredKey((curr) => (curr === cellHoverKey ? null : curr));
                          },
                        }}
                        onComment={
                          canComment && hoveredKey === cellHoverKey
                            ? () => {
                                onStartComment({ path, hunkIndex, side, line: num });
                              }
                            : undefined
                        }
                        styles={diffStyles}
                        githubStyle
                      />
                    )}
                  </View>
                );
              })}
            </View>,
            ...(composerNode !== null ? [<View key={`${rKey}:cmp`}>{composerNode}</View>] : []),
            ...inlineCards,
          ];
        })
      : lines.flatMap((line, idx) => {
          const lKey = lineKey(line);
          const anchor = defaultSideAndLine(line);
          const cellHoverKey = `${lKey}:inline`;
          const inlineCards: ReactElement[] = [];

          if (!showBeside) {
            const seenAnn = new Set<string>();
            const seenCmt = new Set<string>();
            const anns: ReviewAnnotation[] = [];
            const cmts: LineComment[] = [];

            const lookups: (readonly ["new" | "old", number])[] = [];

            if (line.newNumber !== undefined) {
              lookups.push(["new", line.newNumber]);
            }

            if (line.oldNumber !== undefined) {
              lookups.push(["old", line.oldNumber]);
            }

            for (const [s, n] of lookups) {
              const bucket = byLine.get(lineAnchorKey(s, n));

              for (const ann of bucket?.annotations ?? []) {
                if (!seenAnn.has(ann.id)) {
                  seenAnn.add(ann.id);
                  anns.push(ann);
                }
              }

              for (const cmt of bucket?.lineComments ?? []) {
                if (!seenCmt.has(cmt.id)) {
                  seenCmt.add(cmt.id);
                  cmts.push(cmt);
                }
              }
            }

            if (anns.length > 0 || cmts.length > 0) {
              inlineCards.push(
                <View key={`${lKey}:cards`} style={styles.inlineCardsWrap}>
                  {renderAnnotationCards(anns, cmts)}
                </View>,
              );
            }
          }

          const composerNode =
            renderComposerIfAt("new", line.newNumber) ?? renderComposerIfAt("old", line.oldNumber);
          const isMatchingRow = isSearchLine(line);

          return [
            <View
              key={isMatchingRow ? `${lKey}:${String(searchLine?.nonce)}` : lKey}
              style={lineHighlightStyle(line)}
              {...searchRowProps(isMatchingRow)}
            >
              <DiffLine
                id={`air:${path}:${String(hunkIndex)}:i:${String(idx)}`}
                line={line}
                selected={false}
                side={undefined}
                selectable
                changes={pairing.changes[idx] ?? noRanges}
                found={isMatchingRow ? found : noFound}
                pointer={{
                  onPointerEnter: () => {
                    setHoveredKey(cellHoverKey);
                  },
                  onPointerLeave: () => {
                    setHoveredKey((curr) => (curr === cellHoverKey ? null : curr));
                  },
                }}
                onComment={
                  anchor !== undefined && hoveredKey === cellHoverKey
                    ? () => {
                        onStartComment({
                          path,
                          hunkIndex,
                          side: anchor.side,
                          line: anchor.number,
                        });
                      }
                    : undefined
                }
                styles={diffStyles}
                githubStyle
              />
            </View>,
            ...(composerNode !== null ? [<View key={`${lKey}:cmp`}>{composerNode}</View>] : []),
            ...inlineCards,
          ];
        });

  const hasRightItems = hunkAnnotations.length > 0 || hunkComments.length > 0;

  return (
    <View style={styles.wrap}>
      <View style={styles.hunkHeader}>
        <Text style={styles.hunkHeaderText}>
          @@ -{String(hunk.oldStart)},{String(oldCount)} +{String(hunk.newStart)},{String(newCount)}{" "}
          @@
        </Text>
      </View>
      {showBeside ? (
        <View style={styles.pairedBody}>
          <View style={styles.codeColumn}>{codeElements}</View>
          <View style={styles.railColumn}>
            {hasRightItems ? (
              renderAnnotationCards(hunkAnnotations, hunkComments)
            ) : (
              <Text style={styles.railEmptyText}>
                暂无 AI 解释（悬停代码行左侧可点气泡添加意见）
              </Text>
            )}
          </View>
        </View>
      ) : (
        <View style={styles.codeColumn}>{codeElements}</View>
      )}
    </View>
  );
}

function SectionAutoRefresh({
  directory,
  onChanged,
}: {
  directory: string;
  onChanged: () => void;
}): ReactElement {
  const lastVersion = useRef<string | null>(null);
  const onChangedRef = useRef(onChanged);

  onChangedRef.current = onChanged;

  useEffect(() => {
    lastVersion.current = null;
  }, [directory]);

  return (
    <Subscribed
      contract={watchRpc}
      input={{ directory }}
      onEvent={(event) => {
        const snapshot = `${event.version}\0${event.commits}`;

        if (lastVersion.current === null) {
          lastVersion.current = snapshot;

          return;
        }

        if (lastVersion.current !== snapshot) {
          lastVersion.current = snapshot;
          onChangedRef.current();
        }
      }}
    />
  );
}

function guideToneColor(
  theme: PluginTheme,
  tone: "accent" | "success" | "warning" | "danger" | "muted",
): string {
  switch (tone) {
    case "accent":
      return theme.colors.accent;
    case "success":
      return theme.colors.statusSuccess;
    case "warning":
      return theme.colors.statusWarning;
    case "danger":
      return theme.colors.statusDanger;
    case "muted":
      return theme.colors.foregroundMuted;
  }
}

function FileCard({
  file,
  readSource,
  searchLine,
  annotations,
  lineComments,
  onlyMatchedAnnotations = false,
  sideBySide,
  showBeside,
  rightRailWidth,
  activeAnnotationId,
  onSelectAnnotation,
  draftTextOf,
  commentDraftTextOf,
  savingDraftIds,
  unreadAnnotationIds,
  newAgentReplyAnnotationIds,
  unreadCommentIds,
  newAgentReplyCommentIds,
  hasDiffUpdate,
  hasAnyUnread,
  defaultCollapsed = false,
  forceExpanded = false,
  expandForTarget,
  onExpandLargeFile,
  onFileViewed,
  onClearAnnotationUnread,
  onClearCommentUnread,
  onLayoutFile,
  onLayoutAnchor,
  commenting,
  onStartComment,
  onCancelComment,
  sending,
  onToggleResolved,
  onChangeDraftText,
  onSendImmediateReply,
  onDeleteReply,
  onAddLineComment,
  onEditLineComment,
  onDeleteLineComment,
  onSendLineCommentImmediate,
  onToggleLineCommentResolved,
  onChangeCommentDraftText,
  onSendLineCommentFollowUp,
  onDeleteLineCommentReply,
  theme,
}: {
  file: SectionFileDiff;
  readSource: Omit<FileLinesSource, "path" | "version">;
  searchLine?: SearchLineSelection | undefined;
  annotations: readonly ReviewAnnotation[];
  lineComments: readonly LineComment[];
  onlyMatchedAnnotations?: boolean | undefined;
  sideBySide: boolean;
  showBeside: boolean;
  rightRailWidth: number;
  activeAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  draftTextOf: (annotationId: string) => string;
  commentDraftTextOf: (commentId: string) => string;
  savingDraftIds: ReadonlySet<string>;
  unreadAnnotationIds: ReadonlySet<string>;
  newAgentReplyAnnotationIds: ReadonlySet<string>;
  unreadCommentIds: ReadonlySet<string>;
  newAgentReplyCommentIds: ReadonlySet<string>;
  hasDiffUpdate: boolean;
  hasAnyUnread: boolean;
  defaultCollapsed?: boolean | undefined;
  forceExpanded?: boolean | undefined;
  expandForTarget: boolean;
  onExpandLargeFile: (path: string) => void;
  onFileViewed: () => void;
  onClearAnnotationUnread: (annotationId: string) => void;
  onClearCommentUnread: (commentId: string) => void;
  onLayoutFile: (path: string, y: number) => void;
  onLayoutAnchor: (anchorKey: string, path: string, yInFile: number) => void;
  commenting: CommentDraftAnchor | null;
  onStartComment: (anchor: CommentDraftAnchor) => void;
  onCancelComment: () => void;
  sending: boolean;
  onToggleResolved: (annotationId: string, resolved: boolean) => void;
  onChangeDraftText: (annotationId: string, text: string) => void;
  onSendImmediateReply: (annotationId: string) => Promise<void>;
  onDeleteReply: (annotationId: string, replyId: string) => Promise<void>;
  onAddLineComment: (
    path: string,
    side: "new" | "old",
    line: number,
    body: string,
    sendNow: boolean,
  ) => Promise<void>;
  onEditLineComment: (commentId: string, body: string) => Promise<void>;
  onDeleteLineComment: (commentId: string) => Promise<void>;
  onSendLineCommentImmediate: (commentId: string) => Promise<void>;
  onToggleLineCommentResolved: (commentId: string, resolved: boolean) => void;
  onChangeCommentDraftText: (commentId: string, text: string) => void;
  onSendLineCommentFollowUp: (commentId: string) => Promise<void>;
  onDeleteLineCommentReply: (commentId: string, replyId: string) => Promise<void>;
  theme: PluginTheme;
}): ReactElement {
  const fonts = useContext(FontSizesContext);
  const gh = useMemo(() => githubDiffPaletteOf(theme), [theme]);
  const scrollContainerId = useContext(ScrollContainerIdContext);
  const scrollContainerNode = useContext(ScrollContainerNodeContext);
  const [fileNode, setFileNode] = useState<unknown>(null);
  const [bottomNode, setBottomNode] = useState<unknown>(null);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [fullFile, setFullFile] = useState(false);
  const fileStatus = useMemo(() => inferFileStatus(file), [file]);

  useFileViewed(
    fileNode,
    bottomNode,
    scrollContainerNode,
    scrollContainerId,
    !collapsed && !fullFile && hasAnyUnread,
    onFileViewed,
    700,
  );

  const isError = "error" in file;
  const serverCollapsedKind = !isError ? file.collapsed : undefined;
  const { source } = readSource.section;
  const isStoredPatch = source.kind === "patch" && readSource.commitHash === undefined;
  const hasSuppliedText =
    isStoredPatch &&
    source.fileContents?.some(
      ({ path }) => path.replaceAll("\\", "/").replace(/^\.\//u, "") === file.path,
    ) === true;
  const canReadFullFile =
    !isError &&
    fullFileTextKinds.has(file.kind) &&
    (!isStoredPatch || hasSuppliedText || fileStatus === "added" || fileStatus === "deleted");
  const linesSource: FileLinesSource = {
    ...readSource,
    path: file.path,
    version: isError ? undefined : file.version,
  };
  const linesKey = JSON.stringify([
    readSource.workspaceDirectory,
    readSource.section.id,
    readSource.commitHash,
    readSource.gitOverride,
    readSource.hideWhitespace,
    file.path,
    isError ? undefined : file.version,
  ]);
  const gaps = useMemo(
    () =>
      !isError && file.collapsed === undefined && canReadFullFile
        ? contextGaps(file.hunks, undefined, readSource.hideWhitespace !== true)
        : [],
    [isError, file, canReadFullFile, readSource.hideWhitespace],
  );

  useEffect(() => {
    setFullFile(false);
  }, [linesKey]);

  useEffect(() => {
    if (expandForTarget || forceExpanded) {
      setCollapsed(false);
    }

    if (expandForTarget) {
      setFullFile(false);
    }

    if (expandForTarget && serverCollapsedKind !== undefined) {
      onExpandLargeFile(file.path);
    }
  }, [expandForTarget, forceExpanded, serverCollapsedKind, onExpandLargeFile, file.path]);
  const layout = useMemo(
    () =>
      isError
        ? matchAnnotationsToHunks(annotations, lineComments, [])
        : matchAnnotationsToHunks(annotations, lineComments, file.hunks),
    [isError, file, annotations, lineComments],
  );

  const matchedAnnotations = useMemo(() => {
    const list: ReviewAnnotation[] = [];

    for (const bucket of layout.byHunk.values()) {
      for (const ann of bucket.annotations) {
        list.push(ann);
      }
    }

    return list;
  }, [layout.byHunk]);

  const matchedComments = useMemo(() => {
    const list: LineComment[] = [];

    for (const bucket of layout.byHunk.values()) {
      for (const cmt of bucket.lineComments) {
        list.push(cmt);
      }
    }

    return list;
  }, [layout.byHunk]);

  const visibleAnnotations = onlyMatchedAnnotations ? matchedAnnotations : annotations;
  const visibleComments = onlyMatchedAnnotations ? matchedComments : lineComments;
  const fileAwaitingReply = useMemo(
    () =>
      visibleAnnotations.some((ann) => isAnnotationAwaitingReply(ann)) ||
      visibleComments.some((cmt) => isLineCommentAwaitingReply(cmt)),
    [visibleAnnotations, visibleComments],
  );
  const effectiveShowBeside = onlyMatchedAnnotations
    ? showBeside && (matchedAnnotations.length > 0 || matchedComments.length > 0)
    : showBeside;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        card: {
          marginBottom: 14,
          borderWidth: 1,
          borderRadius: 8,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        header: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderTopLeftRadius: 7,
          borderTopRightRadius: 7,
          borderBottomLeftRadius: collapsed ? 7 : 0,
          borderBottomRightRadius: collapsed ? 7 : 0,
          backgroundColor: theme.colors.surface1,
        },
        pathText: {
          fontFamily: monospace,
          fontSize: fonts.text,
          fontWeight: "600",
          color: theme.colors.foreground,
          flexShrink: 1,
        },
        spacer: { flex: 1 },
        statRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          flexShrink: 0,
        },
        statAdded: {
          fontFamily: monospace,
          fontSize: fonts.small,
          fontWeight: "600",
          color: gh.addedText,
        },
        statRemoved: {
          fontFamily: monospace,
          fontSize: fonts.small,
          fontWeight: "600",
          color: gh.removedText,
        },
        annPill: {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: 10,
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.14) ?? theme.colors.surface0,
        },
        annPillText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.accent,
        },
        diffUpdatedPill: {
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: 10,
          backgroundColor:
            tintOf(processColor(theme.colors.statusSuccess), 0.18) ?? theme.colors.surface0,
        },
        diffUpdatedText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.statusSuccess,
        },
        awaitingPill: {
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: 10,
          backgroundColor:
            tintOf(processColor(theme.colors.statusWarning), 0.2) ?? theme.colors.surface0,
        },
        awaitingPillText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.statusWarning,
        },
        fileNotesWrap: {
          padding: 10,
          gap: 8,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        unmatchedLabel: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.foregroundMuted,
          marginBottom: 2,
        },
        notice: {
          padding: 12,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
          fontSize: fonts.text,
          color: theme.colors.foregroundMuted,
        },
        collapsedNoticeRow: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          padding: 12,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        collapsedNoticeText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
          flexShrink: 1,
        },
        expandLargeBtn: {
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: tintOf(processColor(theme.colors.accent), 0.45) ?? theme.colors.border,
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.1) ?? theme.colors.surface1,
        },
        expandLargeBtnText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.accent,
        },
        errorText: {
          padding: 12,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
          fontSize: fonts.text,
          color: theme.colors.statusDanger,
        },
      }),
    [theme, gh, fonts, collapsed],
  );

  return (
    <View
      ref={setFileNode}
      style={styles.card}
      onLayout={({ nativeEvent: { layout: box } }) => {
        onLayoutFile(file.path, box.y);
      }}
    >
      <Pressable
        accessibilityRole="button"
        style={styles.header}
        onPress={() => {
          if (!collapsed && hasAnyUnread) {
            onFileViewed();
          }

          setCollapsed((now) => !now);
        }}
      >
        <Icon
          name={collapsed ? "ChevronRight" : "ChevronDown"}
          size={15}
          color={theme.colors.foregroundMuted}
        />
        <FileStatusBadge status={fileStatus} palette={gh} />
        <Text style={styles.pathText} numberOfLines={1}>
          {!isError && file.renamedFrom !== undefined
            ? `${file.renamedFrom} → ${file.path}`
            : file.path}
        </Text>
        <View style={styles.spacer} />
        {hasDiffUpdate ? (
          <Pressable
            accessibilityRole="button"
            style={styles.diffUpdatedPill}
            onPress={onFileViewed}
          >
            <Text style={styles.diffUpdatedText}>代码已更新 · 点击确认</Text>
          </Pressable>
        ) : null}
        {fileAwaitingReply ? (
          <View style={styles.awaitingPill}>
            <Text style={styles.awaitingPillText}>待回复</Text>
          </View>
        ) : null}
        {!isError ? (
          <View style={styles.statRow}>
            {file.added > 0 ? <Text style={styles.statAdded}>+{String(file.added)}</Text> : null}
            {file.removed > 0 ? (
              <Text style={styles.statRemoved}>-{String(file.removed)}</Text>
            ) : null}
            <DiffstatBar added={file.added} removed={file.removed} palette={gh} />
          </View>
        ) : null}
        {visibleAnnotations.length > 0 ? (
          <View style={styles.annPill}>
            <Icon name="MessageSquare" size={11} color={theme.colors.accent} />
            <Text style={styles.annPillText}>{String(visibleAnnotations.length)} 解释</Text>
          </View>
        ) : null}
        {canReadFullFile && !collapsed ? (
          <FileContextButton
            label={fullFile ? "返回 Diff" : "全文"}
            icon={fullFile ? "ArrowLeft" : "FileText"}
            onPress={() => {
              setFullFile((current) => !current);
            }}
            theme={theme}
          />
        ) : null}
      </Pressable>

      {collapsed ? null : (
        <>
          {!onlyMatchedAnnotations && layout.fileLevel.length > 0 ? (
            <View
              style={styles.fileNotesWrap}
              onLayout={({ nativeEvent: { layout: box } }) => {
                for (const ann of layout.fileLevel) {
                  onLayoutAnchor(`ann:${ann.id}`, file.path, box.y);
                }
              }}
            >
              {layout.fileLevel.map((ann) => (
                <AnnotationCard
                  key={ann.id}
                  annotation={ann}
                  highlighted={ann.id === activeAnnotationId}
                  hasUnreadUpdate={unreadAnnotationIds.has(ann.id)}
                  hasNewAgentReply={newAgentReplyAnnotationIds.has(ann.id)}
                  awaitingReply={isAnnotationAwaitingReply(ann)}
                  draftText={draftTextOf(ann.id)}
                  savingDraft={savingDraftIds.has(ann.id)}
                  sending={sending}
                  onSelect={() => {
                    onClearAnnotationUnread(ann.id);
                    onSelectAnnotation(ann.id);
                  }}
                  onMarkRead={() => {
                    onClearAnnotationUnread(ann.id);
                  }}
                  onToggleResolved={(resolved) => {
                    onClearAnnotationUnread(ann.id);
                    onToggleResolved(ann.id, resolved);
                  }}
                  onChangeDraftText={(text) => {
                    onChangeDraftText(ann.id, text);
                  }}
                  onSendImmediateReply={() => onSendImmediateReply(ann.id)}
                  onDeleteReply={(replyId) => onDeleteReply(ann.id, replyId)}
                  theme={theme}
                />
              ))}
            </View>
          ) : null}

          {isError ? (
            <Text style={styles.errorText}>读取 Diff 失败: {file.error}</Text>
          ) : fullFile ? (
            <FullFileView
              key={linesKey}
              source={linesSource}
              onClose={() => {
                setFullFile(false);
              }}
              theme={theme}
            />
          ) : file.collapsed !== undefined ? (
            <View style={styles.collapsedNoticeRow}>
              <Text style={styles.collapsedNoticeText}>
                {file.collapsed === "generated"
                  ? `生成文件 / 锁文件（+${String(file.added)} -${String(file.removed)}），已默认折叠以节省主机内存`
                  : `单文件改动较大（+${String(file.added)} -${String(file.removed)} 行），已默认折叠以节省主机内存`}
              </Text>
              <Pressable
                accessibilityRole="button"
                style={styles.expandLargeBtn}
                onPress={() => {
                  onExpandLargeFile(file.path);
                }}
              >
                <Text style={styles.expandLargeBtnText}>展开完整 Diff</Text>
              </Pressable>
            </View>
          ) : file.hunks.length === 0 ? (
            <Text style={styles.notice}>
              {file.kind === "whitespace"
                ? "仅空格/缩进改动（已按 ?w=1 忽略）"
                : file.kind === "binary"
                  ? "二进制文件改动"
                  : file.kind === "renamed"
                    ? "仅文件重命名（内容无变化）"
                    : file.kind === "mode"
                      ? `文件权限变更 (${file.mode?.old ?? ""} → ${file.mode?.new ?? ""})`
                      : "该文件当前无文本行改动"}
            </Text>
          ) : (
            <>
              {file.hunks.map((hunk, hunkIndex) => {
                const bucket = layout.byHunk.get(hunkIndex);
                const gap = gaps[hunkIndex];

                return (
                  <Fragment
                    key={`${file.path}:hunk:${String(hunk.oldStart)}:${String(hunk.newStart)}:${String(hunkIndex)}`}
                  >
                    {gap !== undefined ? (
                      <FileContextGap
                        key={`${linesKey}:gap:${String(hunkIndex)}`}
                        gap={gap}
                        source={linesSource}
                        split={sideBySide}
                        railWidth={effectiveShowBeside ? rightRailWidth : 0}
                        theme={theme}
                      />
                    ) : null}
                    <View
                      onLayout={({ nativeEvent: { layout: box } }) => {
                        for (const ann of bucket?.annotations ?? []) {
                          onLayoutAnchor(`ann:${ann.id}`, file.path, box.y);
                        }

                        for (const cmt of bucket?.lineComments ?? []) {
                          onLayoutAnchor(`cmt:${cmt.id}`, file.path, box.y);
                        }
                      }}
                    >
                      <HunkBlock
                        path={file.path}
                        hunk={hunk}
                        hunkIndex={hunkIndex}
                        searchLine={
                          searchLine?.hit.hunkIndex === hunkIndex &&
                          searchLine.hit.version === file.version
                            ? searchLine
                            : undefined
                        }
                        sideBySide={sideBySide}
                        showBeside={effectiveShowBeside}
                        rightRailWidth={rightRailWidth}
                        hunkAnnotations={bucket?.annotations ?? []}
                        hunkComments={bucket?.lineComments ?? []}
                        byLine={layout.byLine}
                        activeAnnotationId={activeAnnotationId}
                        onSelectAnnotation={onSelectAnnotation}
                        draftTextOf={draftTextOf}
                        commentDraftTextOf={commentDraftTextOf}
                        savingDraftIds={savingDraftIds}
                        unreadAnnotationIds={unreadAnnotationIds}
                        newAgentReplyAnnotationIds={newAgentReplyAnnotationIds}
                        unreadCommentIds={unreadCommentIds}
                        newAgentReplyCommentIds={newAgentReplyCommentIds}
                        onClearAnnotationUnread={onClearAnnotationUnread}
                        onClearCommentUnread={onClearCommentUnread}
                        commenting={commenting}
                        onStartComment={onStartComment}
                        onCancelComment={onCancelComment}
                        sending={sending}
                        onToggleResolved={onToggleResolved}
                        onChangeDraftText={onChangeDraftText}
                        onSendImmediateReply={onSendImmediateReply}
                        onDeleteReply={onDeleteReply}
                        onAddLineComment={onAddLineComment}
                        onEditLineComment={onEditLineComment}
                        onDeleteLineComment={onDeleteLineComment}
                        onSendLineCommentImmediate={onSendLineCommentImmediate}
                        onToggleLineCommentResolved={onToggleLineCommentResolved}
                        onChangeCommentDraftText={onChangeCommentDraftText}
                        onSendLineCommentFollowUp={onSendLineCommentFollowUp}
                        onDeleteLineCommentReply={onDeleteLineCommentReply}
                        theme={theme}
                      />
                    </View>
                  </Fragment>
                );
              })}
              {gaps[file.hunks.length] !== undefined ? (
                <FileContextGap
                  key={`${linesKey}:gap:${String(file.hunks.length)}`}
                  gap={gaps[file.hunks.length]!}
                  source={linesSource}
                  split={sideBySide}
                  railWidth={effectiveShowBeside ? rightRailWidth : 0}
                  theme={theme}
                />
              ) : null}
            </>
          )}

          {!onlyMatchedAnnotations &&
          (layout.unmatchedAnnotations.length > 0 || layout.unmatchedComments.length > 0) ? (
            <View
              style={styles.fileNotesWrap}
              onLayout={({ nativeEvent: { layout: box } }) => {
                for (const ann of layout.unmatchedAnnotations) {
                  onLayoutAnchor(`ann:${ann.id}`, file.path, box.y);
                }

                for (const cmt of layout.unmatchedComments) {
                  onLayoutAnchor(`cmt:${cmt.id}`, file.path, box.y);
                }
              }}
            >
              <Text style={styles.unmatchedLabel}>关联到非改动上下文行的解释 / 意见</Text>
              {layout.unmatchedAnnotations.map((ann) => (
                <AnnotationCard
                  key={ann.id}
                  annotation={ann}
                  highlighted={ann.id === activeAnnotationId}
                  hasUnreadUpdate={unreadAnnotationIds.has(ann.id)}
                  hasNewAgentReply={newAgentReplyAnnotationIds.has(ann.id)}
                  awaitingReply={isAnnotationAwaitingReply(ann)}
                  draftText={draftTextOf(ann.id)}
                  savingDraft={savingDraftIds.has(ann.id)}
                  sending={sending}
                  onSelect={() => {
                    onClearAnnotationUnread(ann.id);
                    onSelectAnnotation(ann.id);
                  }}
                  onMarkRead={() => {
                    onClearAnnotationUnread(ann.id);
                  }}
                  onToggleResolved={(resolved) => {
                    onClearAnnotationUnread(ann.id);
                    onToggleResolved(ann.id, resolved);
                  }}
                  onChangeDraftText={(text) => {
                    onChangeDraftText(ann.id, text);
                  }}
                  onSendImmediateReply={() => onSendImmediateReply(ann.id)}
                  onDeleteReply={(replyId) => onDeleteReply(ann.id, replyId)}
                  theme={theme}
                />
              ))}
              {layout.unmatchedComments.map((cmt) => (
                <LineCommentCard
                  key={cmt.id}
                  comment={cmt}
                  hasUnreadUpdate={unreadCommentIds.has(cmt.id)}
                  hasNewAgentReply={newAgentReplyCommentIds.has(cmt.id)}
                  awaitingReply={isLineCommentAwaitingReply(cmt)}
                  draftText={commentDraftTextOf(cmt.id)}
                  savingDraft={savingDraftIds.has(`cmt:${cmt.id}`)}
                  sending={sending}
                  onMarkRead={() => {
                    onClearCommentUnread(cmt.id);
                  }}
                  onToggleResolved={(resolved) => {
                    onClearCommentUnread(cmt.id);
                    onToggleLineCommentResolved(cmt.id, resolved);
                  }}
                  onChangeDraftText={(text) => {
                    onChangeCommentDraftText(cmt.id, text);
                  }}
                  onSendFollowUpReply={() => onSendLineCommentFollowUp(cmt.id)}
                  onDeleteReply={(replyId) => onDeleteLineCommentReply(cmt.id, replyId)}
                  onEdit={(body) => onEditLineComment(cmt.id, body)}
                  onDelete={() => onDeleteLineComment(cmt.id)}
                  onSendImmediate={() => onSendLineCommentImmediate(cmt.id)}
                  theme={theme}
                />
              ))}
            </View>
          ) : null}
          <View ref={setBottomNode} style={{ height: 1 }} />
        </>
      )}
    </View>
  );
}

export function SectionDiffView({
  workspaceDirectory,
  review,
  section,
  gitOverride,
  onChangeGitOverride,
  hideWhitespace,
  diffMode,
  explanationPlacement,
  panelWidth,
  wantedSidebarWidth,
  onChangeSidebarWidth,
  selectedFile,
  onSelectFile,
  activeAnnotationId,
  onSelectAnnotation,
  scrollRequest,
  draftTextOf,
  commentDraftTextOf,
  savingDraftIds,
  unreadAnnotationIds,
  newAgentReplyAnnotationIds,
  unreadCommentIds,
  newAgentReplyCommentIds,
  unreadDiffPaths,
  onFilesDiffUpdated,
  onClearFileDiffUnread,
  onClearFileAllUnread,
  onClearAnnotationUnread,
  onClearCommentUnread,
  refreshToken,
  sending,
  onToggleResolved,
  onChangeDraftText,
  onSendImmediateReply,
  onDeleteReply,
  onAddLineComment,
  onEditLineComment,
  onDeleteLineComment,
  onSendLineCommentImmediate,
  onToggleLineCommentResolved,
  onChangeCommentDraftText,
  onSendLineCommentFollowUp,
  onDeleteLineCommentReply,
  theme,
}: SectionDiffViewProps): ReactElement {
  const fonts = useContext(FontSizesContext);
  const gh = useMemo(() => githubDiffPaletteOf(theme), [theme]);
  const { onActivateReply } = useContext(ActiveReplyContext);
  const [mainScrollId] = useState(() => createUniqueKeyId("cr-scroll"));
  const [scrollContainerNode, setScrollContainerNode] = useState<unknown>(null);
  const readSectionDiff = useRpc(aiReviewSectionDiffRpc);
  const readSectionCommits = useRpc(aiReviewSectionCommitsRpc);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [filesPaneOpen, setFilesPaneOpen] = useState(true);
  const [fileListMode, setFileListMode] = useState<"tree" | "flat">("tree");
  const [collapsedDirs, setCollapsedDirs] = useState<ReadonlySet<string>>(() => new Set());
  const [guidePaneOpen, setGuidePaneOpen] = useState(true);
  const [commitsOpen, setCommitsOpen] = useState(false);
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [expandedLargePaths, setExpandedLargePaths] = useState<readonly string[]>([]);
  const [expandAllQuietFiles, setExpandAllQuietFiles] = useState(false);
  const [editingGitBinding, setEditingGitBinding] = useState(false);
  const [gitBindingDraft, setGitBindingDraft] = useState("");
  const [activeGuideKey, setActiveGuideKey] = useState<string | null>(null);
  const [commenting, setCommenting] = useState<CommentDraftAnchor | null>(null);
  const [pendingScroll, setPendingScroll] = useState<ScrollRequest | null>(null);
  const activeScrollRequestRef = useRef<ScrollRequest | null>(scrollRequest);
  activeScrollRequestRef.current = scrollRequest;

  const mainScrollRef = useRef<NativeScrollView>(null);

  const layoutSearchLine = useCallback((row: View | null, nonce: number) => {
    if (Platform.OS === "web" || row === null) {
      return;
    }

    const scroller = mainScrollRef.current as
      | (NativeScrollView & { getInnerViewRef?: () => View | null })
      | null;
    const inner = scroller?.getInnerViewRef?.() ?? scroller?.getInnerViewNode();

    if (scroller === null || inner == null) {
      return;
    }

    row.measureLayout(inner, (_x, y) => {
      if (activeScrollRequestRef.current?.nonce !== nonce) {
        return;
      }

      scroller.scrollTo({ y: Math.max(0, y - 16), animated: false });
      setPendingScroll((target) => (target?.nonce === nonce ? null : target));
    });
  }, []);
  const setMainScrollRef = useCallback((node: NativeScrollView | null) => {
    mainScrollRef.current = node;
    setScrollContainerNode(node);
  }, []);
  const fileOffsetsRef = useRef(new Map<string, number>());
  const anchorOffsetsRef = useRef(new Map<string, { path: string; yInFile: number }>());
  const fileVersionsBySectionRef = useRef(new Map<string, Map<string, string>>());
  const prevViewedSingleFileRef = useRef<{ sectionId: string; path: string } | null>(null);
  const clearFileAllUnreadRef = useRef(onClearFileAllUnread);

  clearFileAllUnreadRef.current = onClearFileAllUnread;

  const handleExpandLargeFile = useCallback((path: string) => {
    setExpandedLargePaths((curr) => (curr.includes(path) ? curr : [...curr, path]));
  }, []);

  // Reset per-section transient state and drop stale layout offset caches when switching sections.
  useEffect(() => {
    setCommitsOpen(false);
    setSelectedCommitHash(null);
    setExpandedLargePaths([]);
    setExpandAllQuietFiles(false);
    setCollapsedDirs(new Set());
    setEditingGitBinding(false);
    fileOffsetsRef.current.clear();
    anchorOffsetsRef.current.clear();
  }, [review.id, section.id]);

  useEffect(() => {
    fileVersionsBySectionRef.current.clear();
  }, [review.id, hideWhitespace]);

  // When leaving a viewed single file (switching to another file, "All files", or another section),
  // clear all unread update badges for that file from both sidebar and top update banner.
  useEffect(() => {
    const prev = prevViewedSingleFileRef.current;

    if (prev !== null && (prev.sectionId !== section.id || prev.path !== selectedFile)) {
      onClearFileAllUnread(prev.sectionId, prev.path);
    }

    prevViewedSingleFileRef.current =
      selectedFile !== null ? { sectionId: section.id, path: selectedFile } : null;
  }, [section.id, selectedFile, onClearFileAllUnread]);

  useEffect(
    () => () => {
      const prev = prevViewedSingleFileRef.current;

      if (prev !== null) {
        clearFileAllUnreadRef.current(prev.sectionId, prev.path);
        prevViewedSingleFileRef.current = null;
      }
    },
    [],
  );

  const sourceKey = useMemo(() => sectionSourceCacheKey(section.source), [section.source]);
  const filesWhitelistKey = useMemo(() => section.files?.join("\0") ?? "", [section.files]);
  const expandedPathsKey = useMemo(
    () => [...expandedLargePaths].toSorted().join("\0"),
    [expandedLargePaths],
  );

  const commitsQuery = useQuery({
    queryKey: [
      "ai-code-review",
      "section-commits",
      workspaceDirectory,
      section.id,
      section.directory,
      section.source.kind === "patch" ? "patch" : sourceKey,
      section.git?.worktree ?? "",
      section.git?.branch ?? "",
      section.git?.baseBranch ?? "",
      gitOverride?.worktree ?? "",
      gitOverride?.branch ?? "",
      gitOverride?.baseBranch ?? "",
      hideWhitespace,
    ],
    queryFn: () =>
      readSectionCommits({
        workspaceDirectory,
        section,
        hideWhitespace,
        ...(gitOverride !== undefined ? { gitOverride } : {}),
      }),
    gcTime: 60_000,
    placeholderData: (previousData) => previousData,
  });

  const commits = commitsQuery.data?.commits ?? [];
  const totalCommits = commitsQuery.data?.totalCommits ?? commits.length;
  const selectedCommit = useMemo(
    () =>
      selectedCommitHash === null
        ? undefined
        : commits.find((c) => c.hash === selectedCommitHash),
    [commits, selectedCommitHash],
  );
  const selectedCommitIndex =
    selectedCommit !== undefined ? commits.findIndex((c) => c.hash === selectedCommit.hash) : -1;

  const diffQuery = useQuery({
    queryKey: [
      "ai-code-review",
      "section-diff",
      workspaceDirectory,
      section.id,
      section.directory,
      sourceKey,
      filesWhitelistKey,
      section.git?.worktree ?? "",
      section.git?.branch ?? "",
      section.git?.baseBranch ?? "",
      gitOverride?.worktree ?? "",
      gitOverride?.branch ?? "",
      gitOverride?.baseBranch ?? "",
      selectedCommit?.hash ?? null,
      hideWhitespace,
      expandedPathsKey,
    ],
    queryFn: () =>
      readSectionDiff({
        workspaceDirectory,
        section,
        hideWhitespace,
        ...(selectedCommit !== undefined ? { commitHash: selectedCommit.hash } : {}),
        ...(gitOverride !== undefined ? { gitOverride } : {}),
        ...(expandedLargePaths.length > 0 ? { expandPaths: [...expandedLargePaths] } : {}),
      }),
    gcTime: 60_000,
    placeholderData: (previousData) => previousData,
  });

  // Refresh in place when user clicks the top refresh button without creating new cache keys.
  const prevRefreshTokenRef = useRef(refreshToken);

  useEffect(() => {
    if (prevRefreshTokenRef.current === refreshToken) {
      return;
    }

    prevRefreshTokenRef.current = refreshToken;
    void diffQuery.refetch();
    void commitsQuery.refetch();
  }, [refreshToken, diffQuery, commitsQuery]);

  useEffect(() => {
    if (selectedCommitHash !== null) {
      return;
    }

    const files = diffQuery.data?.files;

    if (files === undefined) {
      return;
    }

    const sectionKey = `${review.id}:${section.id}`;
    const nextMap = new Map<string, string>();

    for (const file of files) {
      if (!("error" in file)) {
        nextMap.set(file.path, file.version);
      }
    }

    const prevMap = fileVersionsBySectionRef.current.get(sectionKey);

    if (prevMap === undefined) {
      fileVersionsBySectionRef.current.set(sectionKey, nextMap);

      return;
    }

    const changedPaths: string[] = [];

    for (const [path, version] of nextMap) {
      if (prevMap.get(path) !== version) {
        changedPaths.push(path);
      }
    }

    fileVersionsBySectionRef.current.set(sectionKey, nextMap);

    if (changedPaths.length > 0) {
      onFilesDiffUpdated(section.id, changedPaths);
    }
  }, [diffQuery.data?.files, review.id, section.id, selectedCommitHash, onFilesDiffUpdated]);

  const watchDirectory =
    commitsQuery.data?.resolvedDirectory ?? diffQuery.data?.resolvedDirectory;
  const canAutoWatch =
    (section.source.kind !== "patch" ||
      gitOverride !== undefined ||
      section.git !== undefined) &&
    watchDirectory !== undefined &&
    diffQuery.data?.error === undefined;

  const refetchSilently = useCallback(() => {
    void diffQuery.refetch();
    void commitsQuery.refetch();
  }, [diffQuery, commitsQuery]);

  useWindowFocus(() => {
    if (canAutoWatch) {
      refetchSilently();
    }
  });

  useEffect(() => {
    stopScrollAnchoring(mainScrollId);
  }, [mainScrollId, diffQuery.data]);

  const tryScrollToAnchor = useCallback(
    (target: ScrollRequest): boolean => {
      if (target.searchHit !== undefined) {
        if (diffQuery.data === undefined || selectedCommitHash !== null) {
          return false;
        }

        const file = diffQuery.data.files.find(({ path }) => path === target.path);

        if (file !== undefined && !("error" in file)) {
          if (file.collapsed !== undefined) {
            return false;
          }

          if (file.version === target.searchHit.version) {
            return scrollElementToTopInContainer(
              `${mainScrollId}__${searchAnchor(target.searchHit)}`,
              16,
              mainScrollId,
            );
          }
        }

        if (diffQuery.isFetching) {
          return false;
        }

        const fileY = fileOffsetsRef.current.get(target.path);

        if (fileY !== undefined) {
          mainScrollRef.current?.scrollTo({ y: Math.max(0, fileY - 16), animated: false });

          return true;
        }

        return false;
      }

      if (scrollElementToTopInContainer(`${mainScrollId}__${target.key}`, 16, mainScrollId)) {
        return true;
      }

      const fileY = fileOffsetsRef.current.get(target.path);
      const anchor = anchorOffsetsRef.current.get(target.key);

      if (fileY === undefined || anchor === undefined || anchor.path !== target.path) {
        return false;
      }

      const y = fileY + anchor.yInFile;

      mainScrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: false });

      return true;
    },
    [diffQuery.data, diffQuery.isFetching, selectedCommitHash, mainScrollId],
  );

  const handleLayoutFile = useCallback(
    (path: string, y: number) => {
      fileOffsetsRef.current.set(path, y);

      if (pendingScroll !== null && pendingScroll.path === path && tryScrollToAnchor(pendingScroll)) {
        setPendingScroll(null);
      }
    },
    [pendingScroll, tryScrollToAnchor],
  );

  const handleLayoutAnchor = useCallback(
    (anchorKey: string, path: string, yInFile: number) => {
      anchorOffsetsRef.current.set(anchorKey, { path, yInFile });

      if (
        pendingScroll !== null &&
        pendingScroll.key === anchorKey &&
        tryScrollToAnchor(pendingScroll)
      ) {
        setPendingScroll(null);
      }
    },
    [pendingScroll, tryScrollToAnchor],
  );

  useEffect(() => {
    if (pendingScroll === null) {
      return () => {};
    }

    if (tryScrollToAnchor(pendingScroll)) {
      setPendingScroll(null);

      return () => {};
    }

    // Retry briefly after React commits newly selected file / expanded FileCard DOM nodes.
    const t1 = setTimeout(() => {
      if (tryScrollToAnchor(pendingScroll)) {
        setPendingScroll(null);
      }
    }, 32);
    const t2 = setTimeout(() => {
      if (tryScrollToAnchor(pendingScroll)) {
        setPendingScroll(null);
      }
    }, 120);
    const t3 = setTimeout(() => {
      if (tryScrollToAnchor(pendingScroll)) {
        setPendingScroll(null);
      }
    }, 300);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [pendingScroll, selectedFile, diffQuery.data, tryScrollToAnchor]);

  // Only scroll when an explicit external jump (from Overview or top update banner) is requested.
  useEffect(() => {
    if (scrollRequest === null) {
      return;
    }

    setSelectedCommitHash(null);
    setActiveGuideKey(scrollRequest.key);
    setPendingScroll(scrollRequest);
  }, [scrollRequest]);

  const sectionAnnotations = useMemo(
    () => review.annotations.filter((ann) => ann.sectionId === section.id),
    [review.annotations, section.id],
  );

  const awaitingAnnotationIds = useMemo(
    () => new Set(sectionAnnotations.filter(isAnnotationAwaitingReply).map((ann) => ann.id)),
    [sectionAnnotations],
  );

  const sectionComments = useMemo(
    () => review.lineComments.filter((cmt) => cmt.sectionId === section.id),
    [review.lineComments, section.id],
  );

  const awaitingCommentIds = useMemo(
    () => new Set(sectionComments.filter(isLineCommentAwaitingReply).map((cmt) => cmt.id)),
    [sectionComments],
  );

  const guideItems = useMemo(
    () => sectionGuideItemsOf(sectionAnnotations, sectionComments),
    [sectionAnnotations, sectionComments],
  );

  const jumpToGuideItem = useCallback(
    (item: SectionGuideItem) => {
      setActiveGuideKey(item.key);
      onActivateReply(null);

      if (item.kind === "annotation") {
        onSelectAnnotation(item.id);
      }

      if (!hasVisibleDwellSupport()) {
        if (item.kind === "annotation") {
          onClearAnnotationUnread(item.id);
        } else {
          onClearCommentUnread(item.id);
        }

        onClearFileDiffUnread(section.id, item.path);
      }

      const target: ScrollRequest = { key: item.key, path: item.path, nonce: 0 };
      const switchingFile = selectedFile !== null && selectedFile !== item.path;

      if (switchingFile) {
        onSelectFile(item.path);
        setPendingScroll(target);

        return;
      }

      if (!tryScrollToAnchor(target)) {
        setPendingScroll(target);
      }
    },
    [
      onActivateReply,
      onClearAnnotationUnread,
      onClearCommentUnread,
      onClearFileDiffUnread,
      onSelectAnnotation,
      onSelectFile,
      section.id,
      selectedFile,
      tryScrollToAnchor,
    ],
  );

  const annotationsByFile = useMemo(() => {
    const map = new Map<string, ReviewAnnotation[]>();

    for (const ann of sectionAnnotations) {
      const list = map.get(ann.path) ?? [];

      list.push(ann);
      map.set(ann.path, list);
    }

    return map;
  }, [sectionAnnotations]);

  const commentsByFile = useMemo(() => {
    const map = new Map<string, LineComment[]>();

    for (const cmt of sectionComments) {
      const list = map.get(cmt.path) ?? [];

      list.push(cmt);
      map.set(cmt.path, list);
    }

    return map;
  }, [sectionComments]);

  // Combine git-diff files with any annotated files (when filtering by a single commit, show
  // strictly the files touched by that commit).
  const allFiles = useMemo<SectionFileDiff[]>(() => {
    const raw = diffQuery.data?.files ?? [];

    if (selectedCommit !== undefined) {
      return raw;
    }

    const seen = new Set(raw.map((f) => f.path));
    const extra: SectionFileDiff[] = [];

    for (const path of annotationsByFile.keys()) {
      if (!seen.has(path)) {
        seen.add(path);
        extra.push({
          path,
          version: "empty",
          kind: "unchanged",
          added: 0,
          removed: 0,
          hunks: [],
          contents: [],
          newLines: 0,
        });
      }
    }

    return [...raw, ...extra].toSorted((a, b) => compareGitHubDiffPath(a.path, b.path));
  }, [diffQuery.data?.files, annotationsByFile, selectedCommit]);

  const fileTree = useMemo(() => buildGitHubFileTree(allFiles), [allFiles]);

  const toggleDirCollapsed = useCallback((dirKey: string) => {
    setCollapsedDirs((curr) => {
      const next = new Set(curr);

      if (next.has(dirKey)) {
        next.delete(dirKey);
      } else {
        next.add(dirKey);
      }

      return next;
    });
  }, []);

  // When a commit filter is active, determine which AI explanations & comments actually overlap
  // that commit's diff hunks so sidebar counts, guide items, and FileCard stay in lockstep.
  const commitMatched = useMemo(() => {
    if (selectedCommit === undefined) {
      return null;
    }

    const annIds = new Set<string>();
    const cmtIds = new Set<string>();
    const annCountByPath = new Map<string, number>();
    const awaitingPaths = new Set<string>();

    for (const file of allFiles) {
      if ("error" in file) {
        continue;
      }

      const fileAnns = annotationsByFile.get(file.path) ?? [];
      const fileCmts = commentsByFile.get(file.path) ?? [];
      const layout = matchAnnotationsToHunks(fileAnns, fileCmts, file.hunks);
      let matchedAnns = 0;

      for (const bucket of layout.byHunk.values()) {
        for (const ann of bucket.annotations) {
          annIds.add(ann.id);
          matchedAnns += 1;

          if (awaitingAnnotationIds.has(ann.id)) {
            awaitingPaths.add(file.path);
          }
        }

        for (const cmt of bucket.lineComments) {
          cmtIds.add(cmt.id);

          if (awaitingCommentIds.has(cmt.id)) {
            awaitingPaths.add(file.path);
          }
        }
      }

      if (matchedAnns > 0) {
        annCountByPath.set(file.path, matchedAnns);
      }
    }

    return { annIds, cmtIds, annCountByPath, awaitingPaths };
  }, [
    selectedCommit,
    allFiles,
    annotationsByFile,
    commentsByFile,
    awaitingAnnotationIds,
    awaitingCommentIds,
  ]);

  const visibleGuideItems = useMemo(() => {
    if (commitMatched === null) {
      return guideItems;
    }

    return guideItems.filter((item) =>
      item.kind === "annotation"
        ? commitMatched.annIds.has(item.id)
        : commitMatched.cmtIds.has(item.id),
    );
  }, [guideItems, commitMatched]);

  const displayedFiles = useMemo(() => {
    if (selectedFile === null) {
      return allFiles;
    }

    const match = allFiles.filter((f) => f.path === selectedFile);

    return match.length > 0 ? match : allFiles;
  }, [allFiles, selectedFile]);

  const diffFilesStats = useMemo(() => {
    const raw = diffQuery.data?.files;

    if (raw === undefined || raw.length === 0) {
      return null;
    }

    let files = 0;
    let added = 0;
    let removed = 0;

    for (const file of raw) {
      if ("error" in file) {
        continue;
      }

      files += 1;
      added += file.added;
      removed += file.removed;
    }

    return files > 0 ? { files, added, removed } : null;
  }, [diffQuery.data?.files]);

  const hasExplicitGitContext =
    gitOverride !== undefined || section.git !== undefined || section.source.kind === "range";
  const baseStats = commitsQuery.data?.baseStats;
  const scaleStats =
    selectedCommit !== undefined
      ? diffFilesStats
      : hasExplicitGitContext && baseStats !== undefined && baseStats.files > 0
        ? baseStats
        : diffFilesStats ?? (baseStats !== undefined && baseStats.files > 0 ? baseStats : null);

  const showSidebar = sidebarOpen && panelWidth >= 700;
  const defaultSidebarWidth = panelWidth >= 1200 ? 260 : 228;
  const minSidebarWidth = 136;
  const maxSidebarWidth = Math.max(minSidebarWidth, Math.min(480, panelWidth - 320));
  const clampSidebarWidth = useCallback(
    (wanted: number) => Math.max(minSidebarWidth, Math.min(wanted, maxSidebarWidth)),
    [maxSidebarWidth],
  );
  const sidebarWidth = clampSidebarWidth(wantedSidebarWidth ?? defaultSidebarWidth);
  const mainWidth = showSidebar ? panelWidth - sidebarWidth : panelWidth;
  const showBeside = explanationPlacement === "beside" && mainWidth >= 780;
  const rightRailWidth = mainWidth >= 1200 ? 380 : 320;
  const codeWidth = showBeside ? mainWidth - rightRailWidth : mainWidth;
  const sideBySide =
    diffMode === "split" ? true : diffMode === "inline" ? false : codeWidth >= 900;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        root: { flex: 1, flexDirection: "row", minHeight: 0 },
        sidebar: {
          backgroundColor: theme.colors.surface0,
          minHeight: 0,
        },
        sidebarPane: {
          flex: 1,
          minHeight: 0,
        },
        sidebarPaneDivider: {
          borderTopWidth: 1,
          borderColor: theme.colors.border,
        },
        sidebarHeader: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 7,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
        sidebarHeaderLeft: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          flex: 1,
          minWidth: 0,
        },
        sidebarTitle: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.foregroundMuted,
          flexShrink: 1,
        },
        guideRow: {
          gap: 3,
          paddingHorizontal: 10,
          paddingVertical: 7,
          borderBottomWidth: 1,
          borderColor: tintOf(processColor(theme.colors.border), 0.4) ?? theme.colors.border,
        },
        guideRowHead: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
        },
        guideDot: {
          width: 7,
          height: 7,
          borderRadius: 4,
        },
        guideStep: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.accent,
        },
        guideTitle: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.foreground,
          flex: 1,
        },
        guideMeta: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        guideEmpty: {
          padding: 12,
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        liveBadge: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: 10,
          backgroundColor:
            tintOf(processColor(theme.colors.statusSuccess), 0.14) ?? theme.colors.surface0,
        },
        liveDot: {
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: theme.colors.statusSuccess,
        },
        liveText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.statusSuccess,
        },
        fileRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 7,
          borderBottomWidth: 1,
          borderColor: tintOf(processColor(theme.colors.border), 0.4) ?? theme.colors.border,
        },
        fileRowActive: {
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.14) ?? theme.colors.surface1,
        },
        treeDirRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingRight: 10,
          paddingVertical: 5,
          borderBottomWidth: 1,
          borderColor: tintOf(processColor(theme.colors.border), 0.28) ?? theme.colors.border,
          backgroundColor: tintOf(processColor(theme.colors.surface1), 0.45) ?? theme.colors.surface0,
        },
        treeDirName: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.foregroundMuted,
          flex: 1,
          minWidth: 0,
        },
        treeFileRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingRight: 10,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderColor: tintOf(processColor(theme.colors.border), 0.35) ?? theme.colors.border,
        },
        sidebarHeaderActions: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
        },
        fileName: {
          fontSize: fonts.text,
          color: theme.colors.foreground,
          flexShrink: 1,
        },
        fileDir: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        countChip: {
          paddingHorizontal: 5,
          paddingVertical: 1,
          borderRadius: 8,
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.14) ?? theme.colors.surface1,
        },
        countChipText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.accent,
        },
        draftDot: {
          width: 7,
          height: 7,
          borderRadius: 4,
          backgroundColor: theme.colors.statusWarning,
        },
        updatePill: {
          paddingHorizontal: 5,
          paddingVertical: 1,
          borderRadius: 8,
          backgroundColor:
            tintOf(processColor(theme.colors.statusSuccess), 0.18) ?? theme.colors.surface1,
        },
        updatePillText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.statusSuccess,
        },
        awaitingPill: {
          paddingHorizontal: 5,
          paddingVertical: 1,
          borderRadius: 8,
          backgroundColor:
            tintOf(processColor(theme.colors.statusWarning), 0.2) ?? theme.colors.surface1,
        },
        awaitingPillText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.statusWarning,
        },
        clearFilterLink: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.accent,
        },
        main: { flex: 1, minWidth: 0, minHeight: 0 },
        metaBar: {
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
        dirBadge: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 5,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        dirText: {
          fontFamily: monospace,
          fontSize: fonts.small,
          color: theme.colors.foreground,
        },
        scaleBadge: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 5,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        scaleFiles: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        scaleAdded: {
          fontFamily: monospace,
          fontSize: fonts.small,
          fontWeight: "700",
          color: gh.addedText,
        },
        scaleRemoved: {
          fontFamily: monospace,
          fontSize: fonts.small,
          fontWeight: "700",
          color: gh.removedText,
        },
        sourceText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        scrollContent: {
          padding: 12,
          paddingBottom: 120,
        },
        summaryBox: {
          padding: 12,
          marginBottom: 12,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
        errorBox: {
          padding: 12,
          marginBottom: 12,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.statusDanger,
          backgroundColor:
            tintOf(processColor(theme.colors.statusDanger), 0.1) ?? theme.colors.surface1,
        },
        errorText: {
          fontSize: fonts.text,
          color: theme.colors.statusDanger,
        },
        emptyText: {
          padding: 20,
          fontSize: fonts.text,
          color: theme.colors.foregroundMuted,
        },
        commitsToggleBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        commitsToggleBtnActive: {
          borderColor: theme.colors.accent,
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.14) ?? theme.colors.surface1,
        },
        commitsToggleText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.foreground,
        },
        commitsToggleTextActive: {
          color: theme.colors.accent,
        },
        commitsStrip: {
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        commitsStripHead: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 5,
          borderBottomWidth: 1,
          borderColor: tintOf(processColor(theme.colors.border), 0.5) ?? theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
        commitsStripList: {
          maxHeight: 184,
        },
        commitStripRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderColor: tintOf(processColor(theme.colors.border), 0.35) ?? theme.colors.border,
        },
        commitStripRowActive: {
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.12) ?? theme.colors.surface1,
        },
        commitStripSubject: {
          flex: 1,
          minWidth: 0,
          fontSize: fonts.small,
          fontWeight: "500",
          color: theme.colors.foreground,
        },
        commitStripAuthor: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
          flexShrink: 0,
        },
        bindRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        bindInput: {
          flex: 1,
          minWidth: 0,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          color: theme.colors.foreground,
          fontSize: fonts.small,
        },
        bindSaveBtn: {
          paddingHorizontal: 9,
          paddingVertical: 4,
          borderRadius: 5,
          backgroundColor: theme.colors.accent,
        },
        bindSaveText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.surface0,
        },
        commitBanner: {
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 9,
          marginBottom: 12,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: tintOf(processColor(theme.colors.accent), 0.4) ?? theme.colors.border,
          backgroundColor:
            tintOf(processColor(theme.colors.accent), 0.08) ?? theme.colors.surface1,
        },
        commitHashPill: {
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 4,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        commitHashText: {
          fontFamily: monospace,
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.accent,
        },
        commitSubjectText: {
          flex: 1,
          minWidth: 160,
          fontSize: fonts.text,
          fontWeight: "600",
          color: theme.colors.foreground,
        },
        commitNavBtn: {
          paddingHorizontal: 7,
          paddingVertical: 3,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
      }),
    [theme, gh, fonts],
  );

  function fileHasAwaitingReply(path: string): boolean {
    if (commitMatched !== null) {
      return commitMatched.awaitingPaths.has(path);
    }

    const anns = annotationsByFile.get(path) ?? [];
    const cmts = commentsByFile.get(path) ?? [];

    return (
      anns.some((ann) => awaitingAnnotationIds.has(ann.id)) ||
      cmts.some((cmt) => awaitingCommentIds.has(cmt.id))
    );
  }

  function fileHasDraft(path: string): boolean {
    const anns = annotationsByFile.get(path) ?? [];
    const cmts = commentsByFile.get(path) ?? [];

    return (
      anns.some((ann) => draftTextOf(ann.id).trim().length > 0) ||
      cmts.some(
        (cmt) => cmt.status === "draft" || commentDraftTextOf(cmt.id).trim().length > 0,
      )
    );
  }

  function fileHasUnreadUpdate(path: string): boolean {
    if (selectedCommit === undefined && unreadDiffPaths.has(path)) {
      return true;
    }

    const anns = annotationsByFile.get(path) ?? [];
    const cmts = commentsByFile.get(path) ?? [];

    return (
      anns.some(
        (ann) =>
          unreadAnnotationIds.has(ann.id) &&
          (commitMatched === null || commitMatched.annIds.has(ann.id)),
      ) ||
      cmts.some(
        (cmt) =>
          unreadCommentIds.has(cmt.id) &&
          (commitMatched === null || commitMatched.cmtIds.has(cmt.id)),
      )
    );
  }

  const totalDisplayedHunkLines = useMemo(() => {
    let lines = 0;

    for (const file of displayedFiles) {
      if ("error" in file) {
        continue;
      }

      for (const hunk of file.hunks) {
        lines += hunk.lines.length;
      }
    }

    return lines;
  }, [displayedFiles]);

  // On large multi-file "all files" views, start unannotated files collapsed so thousands of
  // unused diff-line DOM nodes aren't mounted on the host until the user clicks them.
  const shouldAutoCollapseQuiet =
    selectedFile === null &&
    !expandAllQuietFiles &&
    (displayedFiles.length > 12 || totalDisplayedHunkLines > 1500);

  const quietCollapsedCount = useMemo(() => {
    if (!shouldAutoCollapseQuiet) {
      return 0;
    }

    let count = 0;

    for (const file of displayedFiles) {
      const hasAnns = (annotationsByFile.get(file.path)?.length ?? 0) > 0;
      const hasCmts = (commentsByFile.get(file.path)?.length ?? 0) > 0;
      const hasUnread = selectedCommit === undefined && unreadDiffPaths.has(file.path);

      if (!hasAnns && !hasCmts && !hasUnread) {
        count += 1;
      }
    }

    return count;
  }, [
    shouldAutoCollapseQuiet,
    displayedFiles,
    annotationsByFile,
    commentsByFile,
    selectedCommit,
    unreadDiffPaths,
  ]);

  const branchRangeLabel = formatBranchRangeLabel(
    commitsQuery.data?.baseRef,
    commitsQuery.data?.headRef,
    commitsQuery.data?.branch,
  );
  const showSourceBadge =
    selectedCommit === undefined &&
    section.source.kind !== "range" &&
    section.source.kind !== "commit";

  return (
    <View style={styles.root}>
      {canAutoWatch && watchDirectory !== undefined ? (
        <SectionAutoRefresh directory={watchDirectory} onChanged={refetchSilently} />
      ) : null}

      {showSidebar ? (
        <>
          <View style={[styles.sidebar, { width: sidebarWidth }]}>
            <View style={filesPaneOpen ? styles.sidebarPane : undefined}>
              <View style={styles.sidebarHeader}>
                <Pressable
                  accessibilityRole="button"
                  style={styles.sidebarHeaderLeft}
                  onPress={() => {
                    setFilesPaneOpen((open) => !open);
                  }}
                >
                  <Icon
                    name={filesPaneOpen ? "ChevronDown" : "ChevronRight"}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={styles.sidebarTitle} numberOfLines={1}>
                    {selectedCommit !== undefined
                      ? `本 Commit 文件 (${String(allFiles.length)})`
                      : `文件导览 (${String(allFiles.length)})`}
                  </Text>
                </Pressable>
                <View style={styles.sidebarHeaderActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      fileListMode === "tree" ? "切换为平铺文件列表" : "切换为目录树结构"
                    }
                    onPress={() => {
                      setFileListMode((mode) => (mode === "tree" ? "flat" : "tree"));
                    }}
                  >
                    <Icon
                      name={fileListMode === "tree" ? "FolderTree" : "List"}
                      size={14}
                      color={theme.colors.accent}
                    />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setSidebarOpen(false);
                    }}
                  >
                    <Icon name="PanelLeft" size={14} color={theme.colors.foregroundMuted} />
                  </Pressable>
                </View>
              </View>
              {filesPaneOpen ? (
                <ScrollView style={{ flex: 1 }}>
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.fileRow, selectedFile === null && styles.fileRowActive]}
                    onPress={() => {
                      onSelectFile(null);
                    }}
                  >
                    <Text style={[styles.fileName, { fontWeight: "600", flex: 1 }]}>
                      全部文件 ({String(allFiles.length)})
                    </Text>
                    {(commitMatched !== null ? commitMatched.annIds.size : sectionAnnotations.length) >
                    0 ? (
                      <View style={styles.countChip}>
                        <Text style={styles.countChipText}>
                          {String(
                            commitMatched !== null
                              ? commitMatched.annIds.size
                              : sectionAnnotations.length,
                          )}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>

                  {fileListMode === "tree"
                    ? (() => {
                        const summarizeDir = (
                          nodes: readonly FileTreeNode<SectionFileDiff>[],
                        ): { annCount: number; hasUpdate: boolean; hasAwaiting: boolean; hasDraft: boolean } => {
                          let annCount = 0;
                          let hasUpdate = false;
                          let hasAwaiting = false;
                          let hasDraft = false;

                          for (const node of nodes) {
                            if (node.kind === "dir") {
                              const sub = summarizeDir(node.children);

                              annCount += sub.annCount;
                              hasUpdate ||= sub.hasUpdate;
                              hasAwaiting ||= sub.hasAwaiting;
                              hasDraft ||= sub.hasDraft;
                            } else {
                              annCount +=
                                commitMatched !== null
                                  ? (commitMatched.annCountByPath.get(node.file.path) ?? 0)
                                  : (annotationsByFile.get(node.file.path)?.length ?? 0);
                              hasUpdate ||= fileHasUnreadUpdate(node.file.path);
                              hasAwaiting ||= fileHasAwaitingReply(node.file.path);
                              hasDraft ||= fileHasDraft(node.file.path);
                            }
                          }

                          return { annCount, hasUpdate, hasAwaiting, hasDraft };
                        };

                        const renderTreeNodes = (
                          nodes: readonly FileTreeNode<SectionFileDiff>[],
                          depth: number,
                        ): ReactElement[] =>
                          nodes.flatMap((node) => {
                            if (node.kind === "dir") {
                              const isCollapsed = collapsedDirs.has(node.key);
                              const dirSummary = isCollapsed ? summarizeDir(node.children) : null;

                              return [
                                <Pressable
                                  key={`dir:${node.key}`}
                                  accessibilityRole="button"
                                  style={[
                                    styles.treeDirRow,
                                    { paddingLeft: depth * 12 + 8 },
                                  ]}
                                  onPress={() => {
                                    toggleDirCollapsed(node.key);
                                  }}
                                >
                                  <Icon
                                    name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                                    size={12}
                                    color={theme.colors.foregroundMuted}
                                  />
                                  <Icon
                                    name={isCollapsed ? "Folder" : "FolderOpen"}
                                    size={13}
                                    color={theme.colors.foregroundMuted}
                                  />
                                  <Text style={styles.treeDirName} numberOfLines={1}>
                                    {node.name}
                                  </Text>
                                  {dirSummary !== null ? (
                                    <>
                                      {dirSummary.hasUpdate ? (
                                        <View style={styles.updatePill}>
                                          <Text style={styles.updatePillText}>更新</Text>
                                        </View>
                                      ) : null}
                                      {dirSummary.hasAwaiting ? (
                                        <View style={styles.awaitingPill}>
                                          <Text style={styles.awaitingPillText}>待回复</Text>
                                        </View>
                                      ) : null}
                                      {dirSummary.hasDraft ? <View style={styles.draftDot} /> : null}
                                      {dirSummary.annCount > 0 ? (
                                        <View style={styles.countChip}>
                                          <Text style={styles.countChipText}>
                                            {String(dirSummary.annCount)}
                                          </Text>
                                        </View>
                                      ) : null}
                                    </>
                                  ) : null}
                                </Pressable>,
                                ...(isCollapsed ? [] : renderTreeNodes(node.children, depth + 1)),
                              ];
                            }

                            const file = node.file;
                            const status = inferFileStatus(file);
                            const annCount =
                              commitMatched !== null
                                ? (commitMatched.annCountByPath.get(file.path) ?? 0)
                                : (annotationsByFile.get(file.path)?.length ?? 0);
                            const hasDraft = fileHasDraft(file.path);
                            const hasUpdate = fileHasUnreadUpdate(file.path);
                            const hasAwaiting = fileHasAwaitingReply(file.path);

                            return [
                              <Pressable
                                key={`file:${file.path}`}
                                accessibilityRole="button"
                                style={[
                                  styles.treeFileRow,
                                  { paddingLeft: depth * 12 + 10 },
                                  selectedFile === file.path && styles.fileRowActive,
                                ]}
                                onPress={() => {
                                  if (selectedCommit === undefined && selectedFile === file.path) {
                                    onClearFileAllUnread(section.id, file.path);
                                  }

                                  onSelectFile(file.path);
                                  scrollToTop(mainScrollId);
                                }}
                              >
                                <FileStatusBadge status={status} palette={gh} />
                                <Text style={[styles.fileName, { flex: 1 }]} numberOfLines={1}>
                                  {node.name}
                                </Text>
                                {hasUpdate ? (
                                  <View style={styles.updatePill}>
                                    <Text style={styles.updatePillText}>更新</Text>
                                  </View>
                                ) : null}
                                {hasAwaiting ? (
                                  <View style={styles.awaitingPill}>
                                    <Text style={styles.awaitingPillText}>待回复</Text>
                                  </View>
                                ) : null}
                                {hasDraft ? <View style={styles.draftDot} /> : null}
                                {annCount > 0 ? (
                                  <View style={styles.countChip}>
                                    <Text style={styles.countChipText}>{String(annCount)}</Text>
                                  </View>
                                ) : null}
                              </Pressable>,
                            ];
                          });

                        return renderTreeNodes(fileTree, 0);
                      })()
                    : allFiles.map((file) => {
                        const parts = file.path.split("/");
                        const name = parts.at(-1) ?? file.path;
                        const parent = parts.slice(0, -1).join("/");
                        const status = inferFileStatus(file);
                        const annCount =
                          commitMatched !== null
                            ? (commitMatched.annCountByPath.get(file.path) ?? 0)
                            : (annotationsByFile.get(file.path)?.length ?? 0);
                        const hasDraft = fileHasDraft(file.path);
                        const hasUpdate = fileHasUnreadUpdate(file.path);
                        const hasAwaiting = fileHasAwaitingReply(file.path);

                        return (
                          <Pressable
                            key={file.path}
                            accessibilityRole="button"
                            style={[
                              styles.fileRow,
                              selectedFile === file.path && styles.fileRowActive,
                            ]}
                            onPress={() => {
                              if (selectedCommit === undefined && selectedFile === file.path) {
                                onClearFileAllUnread(section.id, file.path);
                              }

                              onSelectFile(file.path);
                              scrollToTop(mainScrollId);
                            }}
                          >
                            <FileStatusBadge status={status} palette={gh} />
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <Text style={styles.fileName} numberOfLines={1}>
                                {name}
                              </Text>
                              {parent.length > 0 ? (
                                <Text style={styles.fileDir} numberOfLines={1}>
                                  {parent}
                                </Text>
                              ) : null}
                            </View>
                            {hasUpdate ? (
                              <View style={styles.updatePill}>
                                <Text style={styles.updatePillText}>更新</Text>
                              </View>
                            ) : null}
                            {hasAwaiting ? (
                              <View style={styles.awaitingPill}>
                                <Text style={styles.awaitingPillText}>待回复</Text>
                              </View>
                            ) : null}
                            {hasDraft ? <View style={styles.draftDot} /> : null}
                            {annCount > 0 ? (
                              <View style={styles.countChip}>
                                <Text style={styles.countChipText}>{String(annCount)}</Text>
                              </View>
                            ) : null}
                          </Pressable>
                        );
                      })}
                </ScrollView>
              ) : null}
            </View>

            <View
              style={[styles.sidebarPaneDivider, guidePaneOpen ? styles.sidebarPane : undefined]}
            >
              <View style={styles.sidebarHeader}>
                <Pressable
                  accessibilityRole="button"
                  style={styles.sidebarHeaderLeft}
                  onPress={() => {
                    setGuidePaneOpen((open) => !open);
                  }}
                >
                  <Icon
                    name={guidePaneOpen ? "ChevronDown" : "ChevronRight"}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={styles.sidebarTitle} numberOfLines={1}>
                    {selectedCommit !== undefined
                      ? `本 Commit 意见 (${String(visibleGuideItems.length)})`
                      : `意见与解释导览 (${String(visibleGuideItems.length)})`}
                  </Text>
                </Pressable>
                {selectedCommit !== undefined ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setSelectedCommitHash(null);
                      onSelectFile(null);
                    }}
                  >
                    <Text style={styles.clearFilterLink}>看全部</Text>
                  </Pressable>
                ) : null}
              </View>
              {guidePaneOpen ? (
                <ScrollView style={{ flex: 1 }}>
                  {visibleGuideItems.length === 0 ? (
                    <Text style={styles.guideEmpty}>
                      {selectedCommit !== undefined
                        ? `该 Commit 改动行暂未匹配到 AI 解释（点击「看全部」可查看全部 ${String(guideItems.length)} 条意见）。`
                        : "当前子目录暂无解释或意见。"}
                    </Text>
                  ) : (
                    visibleGuideItems.map((item) => {
                      const fileShort = item.path.split("/").at(-1) ?? item.path;
                      const meta =
                        item.category !== undefined ? categoryMeta(item.category) : undefined;
                      const isActive =
                        activeGuideKey === item.key ||
                        (item.kind === "annotation" && activeAnnotationId === item.id);
                      const hasUnread =
                        item.kind === "annotation"
                          ? unreadAnnotationIds.has(item.id)
                          : unreadCommentIds.has(item.id);
                      const hasNewReply =
                        item.kind === "annotation"
                          ? newAgentReplyAnnotationIds.has(item.id)
                          : newAgentReplyCommentIds.has(item.id);
                      const isAwaiting =
                        item.kind === "annotation"
                          ? awaitingAnnotationIds.has(item.id)
                          : awaitingCommentIds.has(item.id);
                      // Cancel gray text and green checkmark whenever AI has an unread reply/update.
                      const showResolved = item.resolved && !hasUnread;
                      const dotColor =
                        item.kind === "line-comment"
                          ? showResolved
                            ? theme.colors.statusSuccess
                            : theme.colors.statusWarning
                          : meta !== undefined
                            ? guideToneColor(theme, meta.tone)
                            : theme.colors.accent;
                      const hasLiveDraft =
                        item.kind === "annotation"
                          ? draftTextOf(item.id).trim().length > 0
                          : item.hasDraft || commentDraftTextOf(item.id).trim().length > 0;

                      return (
                        <Pressable
                          key={item.key}
                          accessibilityRole="button"
                          style={[styles.guideRow, isActive && styles.fileRowActive]}
                          onPress={() => {
                            jumpToGuideItem(item);
                          }}
                        >
                          <View style={styles.guideRowHead}>
                            <View style={[styles.guideDot, { backgroundColor: dotColor }]} />
                            {item.order !== undefined ? (
                              <Text style={styles.guideStep}>#{String(item.order)}</Text>
                            ) : null}
                            <Text
                              style={[
                                styles.guideTitle,
                                showResolved && { color: theme.colors.foregroundMuted },
                              ]}
                              numberOfLines={1}
                            >
                              {item.title}
                            </Text>
                            {hasUnread ? (
                              <View style={styles.updatePill}>
                                <Text style={styles.updatePillText}>
                                  {hasNewReply ? "新回复" : "已更新"}
                                </Text>
                              </View>
                            ) : null}
                            {isAwaiting ? (
                              <View style={styles.awaitingPill}>
                                <Text style={styles.awaitingPillText}>待回复</Text>
                              </View>
                            ) : null}
                            {showResolved ? (
                              <Icon
                                name="Check"
                                size={12}
                                color={theme.colors.statusSuccess}
                              />
                            ) : null}
                            {hasLiveDraft ? <View style={styles.draftDot} /> : null}
                          </View>
                          <Text style={styles.guideMeta} numberOfLines={1}>
                            {fileShort} ·{" "}
                            {formatLineRange(item.startLine, item.endLine, item.side)}
                            {meta !== undefined ? ` · ${meta.label}` : " · 行内意见"}
                            {item.replyCount > 0 ? ` · ${String(item.replyCount)}回复` : ""}
                          </Text>
                        </Pressable>
                      );
                    })
                  )}
                </ScrollView>
              ) : null}
            </View>
          </View>
          <Separator
            width={sidebarWidth}
            onResize={(wanted) => {
              onChangeSidebarWidth(clampSidebarWidth(wanted));
            }}
            onResized={(wanted) => {
              onChangeSidebarWidth(clampSidebarWidth(wanted));
            }}
            onFit={() => {
              onChangeSidebarWidth(null);
            }}
            theme={theme}
          />
        </>
      ) : null}

      <View style={styles.main}>
        <View style={styles.metaBar}>
          {!showSidebar ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setSidebarOpen(true);
              }}
            >
              <Icon name="PanelLeft" size={15} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            style={[
              styles.commitsToggleBtn,
              (commitsOpen || selectedCommit !== undefined) && styles.commitsToggleBtnActive,
            ]}
            onPress={() => {
              setCommitsOpen((open) => !open);
            }}
          >
            <Icon
              name={commitsOpen ? "ChevronDown" : "ChevronRight"}
              size={13}
              color={
                commitsOpen || selectedCommit !== undefined
                  ? theme.colors.accent
                  : theme.colors.foregroundMuted
              }
            />
            <Icon
              name="GitCommitHorizontal"
              size={13}
              color={
                commitsOpen || selectedCommit !== undefined
                  ? theme.colors.accent
                  : theme.colors.foregroundMuted
              }
            />
            <Text
              style={[
                styles.commitsToggleText,
                (commitsOpen || selectedCommit !== undefined) && styles.commitsToggleTextActive,
              ]}
            >
              {selectedCommit !== undefined
                ? `Commit #${String(selectedCommitIndex + 1)}/${String(totalCommits)}`
                : commitsQuery.isPending && commitsQuery.data === undefined
                  ? "Commits…"
                  : `Commits (${String(totalCommits)})`}
            </Text>
          </Pressable>

          {selectedCommit !== undefined ? (
            <Pressable
              accessibilityRole="button"
              style={styles.commitNavBtn}
              onPress={() => {
                setSelectedCommitHash(null);
                onSelectFile(null);
                scrollToTop(mainScrollId);
              }}
            >
              <Text style={styles.clearFilterLink}>恢复全部</Text>
            </Pressable>
          ) : null}

          {branchRangeLabel !== null ? (
            <View style={styles.dirBadge}>
              <Icon name="GitBranch" size={12} color={theme.colors.accent} />
              <Text style={styles.dirText}>{branchRangeLabel}</Text>
            </View>
          ) : null}
          {scaleStats !== null ? (
            <View style={styles.scaleBadge}>
              <Text style={styles.scaleFiles}>{String(scaleStats.files)} 文件</Text>
              <Text style={styles.scaleAdded}>+{String(scaleStats.added)}</Text>
              <Text style={styles.scaleRemoved}>-{String(scaleStats.removed)}</Text>
              <DiffstatBar added={scaleStats.added} removed={scaleStats.removed} palette={gh} />
            </View>
          ) : null}
          {showSourceBadge ? (
            <Text style={styles.sourceText}>{sourceBadgeLabel(section.source)}</Text>
          ) : null}
          {canAutoWatch && selectedCommit === undefined ? (
            <View style={styles.liveBadge}>
              <View style={styles.liveDot} />
              <Text style={styles.liveText}>自动同步 Diff</Text>
            </View>
          ) : null}

          <View style={{ flex: 1 }} />

          <Pressable
            accessibilityRole="button"
            style={styles.commitNavBtn}
            onPress={() => {
              if (!editingGitBinding) {
                const curPath =
                  gitOverride?.worktree ?? section.git?.worktree ?? section.directory;
                const curBase = gitOverride?.baseBranch ?? section.git?.baseBranch;
                const curBranch = gitOverride?.branch ?? section.git?.branch;
                const refSuffix =
                  curBase !== undefined && curBranch !== undefined
                    ? ` @ ${curBase}..${curBranch}`
                    : curBranch !== undefined
                      ? ` @ ${curBranch}`
                      : curBase !== undefined
                        ? ` @ ${curBase}..HEAD`
                        : "";

                setGitBindingDraft(`${curPath}${refSuffix}`);
              }

              setEditingGitBinding((open) => !open);
            }}
          >
            <Text style={styles.sourceText}>
              {gitOverride !== undefined ? "已绑定分支" : "绑定分支/路径"}
            </Text>
          </Pressable>
        </View>

        {commitsOpen ? (
          <View style={styles.commitsStrip}>
            <View style={styles.commitsStripHead}>
              <Pressable
                accessibilityRole="button"
                style={[
                  styles.commitNavBtn,
                  selectedCommit === undefined && styles.commitsToggleBtnActive,
                ]}
                onPress={() => {
                  setSelectedCommitHash(null);
                  onSelectFile(null);
                  scrollToTop(mainScrollId);
                }}
              >
                <Text
                  style={[
                    styles.sourceText,
                    selectedCommit === undefined && styles.commitsToggleTextActive,
                  ]}
                >
                  全部改动 (共 {String(totalCommits)} 个 Commit)
                </Text>
              </Pressable>
              <Text style={[styles.sourceText, { flex: 1 }]} numberOfLines={1}>
                {totalCommits > commits.length
                  ? `当前显示最近 ${String(commits.length)} / 共 ${String(totalCommits)} 条，点击单条筛选，再点恢复全部`
                  : "点击单条 Commit 可在当前页筛选其文件与对应解释，再次点击恢复全部"}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setCommitsOpen(false);
                }}
              >
                <Text style={styles.sourceText}>收起</Text>
              </Pressable>
            </View>
            {commitsQuery.isPending && commits.length === 0 ? (
              <Text style={styles.guideEmpty}>正在读取分支提交列表…</Text>
            ) : commits.length === 0 ? (
              <Text style={styles.guideEmpty}>
                {commitsQuery.data?.error ??
                  "当前分支相对基准分支暂无新增 Commit（若在 worktree 中开发，可点右上角「绑定分支/路径」填入 worktree @ base..branch）。"}
              </Text>
            ) : (
              <ScrollView style={styles.commitsStripList}>
                {commits.map((commit, idx) => {
                  const isCurrent = commit.hash === selectedCommit?.hash;

                  return (
                    <Pressable
                      key={commit.hash}
                      accessibilityRole="button"
                      style={[styles.commitStripRow, isCurrent && styles.commitStripRowActive]}
                      onPress={() => {
                        setSelectedCommitHash((curr) => (curr === commit.hash ? null : commit.hash));
                        onSelectFile(null);
                        scrollToTop(mainScrollId);
                      }}
                    >
                      <Text style={styles.guideStep}>#{String(idx + 1)}</Text>
                      <Text
                        style={[
                          styles.commitStripSubject,
                          isCurrent && { color: theme.colors.accent, fontWeight: "700" },
                        ]}
                        numberOfLines={1}
                      >
                        {commit.subject}
                      </Text>
                      {commit.author.length > 0 ? (
                        <Text style={styles.commitStripAuthor} numberOfLines={1}>
                          {commit.author}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        ) : null}

        {editingGitBinding ? (
          <View style={styles.bindRow}>
            <TextInput
              value={gitBindingDraft}
              onChangeText={setGitBindingDraft}
              onSubmitEditing={() => {
                const parsed = parseManualGitTargetInput(gitBindingDraft);

                if (parsed !== null) {
                  onChangeGitOverride({
                    worktree: parsed.worktree ?? parsed.directory,
                    ...(parsed.branch !== undefined ? { branch: parsed.branch } : {}),
                    ...(parsed.baseBranch !== undefined ? { baseBranch: parsed.baseBranch } : {}),
                  });
                  setEditingGitBinding(false);
                }
              }}
              placeholder="worktree/子仓路径 @ base..branch（例如 worktrees/wt/XiangShan @ origin/master..feat/vl）"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.bindInput}
            />
            <Pressable
              accessibilityRole="button"
              style={styles.bindSaveBtn}
              onPress={() => {
                const parsed = parseManualGitTargetInput(gitBindingDraft);

                if (parsed !== null) {
                  onChangeGitOverride({
                    worktree: parsed.worktree ?? parsed.directory,
                    ...(parsed.branch !== undefined ? { branch: parsed.branch } : {}),
                    ...(parsed.baseBranch !== undefined ? { baseBranch: parsed.baseBranch } : {}),
                  });
                  setEditingGitBinding(false);
                }
              }}
            >
              <Text style={styles.bindSaveText}>确定</Text>
            </Pressable>
            {gitOverride !== undefined ? (
              <Pressable
                accessibilityRole="button"
                style={styles.commitNavBtn}
                onPress={() => {
                  onChangeGitOverride(null);
                  setEditingGitBinding(false);
                }}
              >
                <Text style={styles.sourceText}>清除</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {diffQuery.isPending && diffQuery.data === undefined ? (
          <Loading />
        ) : (
          <ScrollView
            ref={setMainScrollRef}
            nativeID={mainScrollId}
            style={{ flex: 1 }}
            contentContainerStyle={styles.scrollContent}
          >
            <ScrollContainerIdContext value={mainScrollId}>
            <ScrollContainerNodeContext value={scrollContainerNode}>
            {selectedCommit !== undefined ? (
              <View style={styles.commitBanner}>
                <Text style={styles.guideStep}>
                  Commit #{String(selectedCommitIndex + 1)}/{String(totalCommits)}
                </Text>
                <Text style={styles.commitSubjectText} numberOfLines={2}>
                  {selectedCommit.subject}
                </Text>
                {selectedCommitIndex > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.commitNavBtn}
                    onPress={() => {
                      const prev = commits[selectedCommitIndex - 1];

                      if (prev !== undefined) {
                        setSelectedCommitHash(prev.hash);
                        onSelectFile(null);
                        scrollToTop(mainScrollId);
                      }
                    }}
                  >
                    <Text style={styles.sourceText}>上一条</Text>
                  </Pressable>
                ) : null}
                {selectedCommitIndex >= 0 && selectedCommitIndex < commits.length - 1 ? (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.commitNavBtn}
                    onPress={() => {
                      const next = commits[selectedCommitIndex + 1];

                      if (next !== undefined) {
                        setSelectedCommitHash(next.hash);
                        onSelectFile(null);
                        scrollToTop(mainScrollId);
                      }
                    }}
                  >
                    <Text style={styles.sourceText}>下一条</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  style={styles.commitNavBtn}
                  onPress={() => {
                    setSelectedCommitHash(null);
                    onSelectFile(null);
                    scrollToTop(mainScrollId);
                  }}
                >
                  <Text style={[styles.sourceText, { color: theme.colors.accent }]}>
                    恢复全部改动
                  </Text>
                </Pressable>
              </View>
            ) : section.summary !== undefined && section.summary.trim().length > 0 ? (
              <View style={styles.summaryBox}>
                <Markdown>{section.summary}</Markdown>
              </View>
            ) : null}

            {diffQuery.error !== null ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>加载子目录 Diff 出错: {diffQuery.error.message}</Text>
              </View>
            ) : null}

            {diffQuery.data?.error !== undefined ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{diffQuery.data.error}</Text>
              </View>
            ) : null}

            {quietCollapsedCount > 0 ? (
              <View style={[styles.summaryBox, { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 7 }]}>
                <Text style={[styles.sourceText, { flex: 1 }]}>
                  当前改动较大，已默认折叠 {String(quietCollapsedCount)} 个无意见文件以节省主机内存（点击文件名或在左栏选择即可展开）
                </Text>
                <Pressable
                  accessibilityRole="button"
                  style={styles.commitNavBtn}
                  onPress={() => {
                    setExpandAllQuietFiles(true);
                  }}
                >
                  <Text style={styles.clearFilterLink}>全部展开</Text>
                </Pressable>
              </View>
            ) : null}

            {displayedFiles.length === 0 ? (
              <Text style={styles.emptyText}>该子目录在所选范围内暂无代码改动。</Text>
            ) : (
              displayedFiles.map((file) => {
                const fileAnns = annotationsByFile.get(file.path) ?? [];
                const fileCmts = commentsByFile.get(file.path) ?? [];
                const hasDiffUpdate = selectedCommit === undefined && unreadDiffPaths.has(file.path);
                const hasAnyUnread = fileHasUnreadUpdate(file.path);
                const isQuietFile = fileAnns.length === 0 && fileCmts.length === 0 && !hasDiffUpdate;

                return (
                <FileCard
                  key={file.path}
                  file={file}
                  readSource={{
                    workspaceDirectory,
                    section,
                    hideWhitespace,
                    gitOverride,
                    commitHash: selectedCommitHash ?? undefined,
                  }}
                  searchLine={
                    selectedCommitHash === null &&
                    scrollRequest?.searchHit?.sectionId === section.id &&
                    scrollRequest.path === file.path
                      ? {
                          hit: scrollRequest.searchHit,
                          nonce: scrollRequest.nonce,
                          onLayout: layoutSearchLine,
                        }
                      : undefined
                  }
                  annotations={fileAnns}
                  lineComments={fileCmts}
                  onlyMatchedAnnotations={selectedCommit !== undefined}
                  sideBySide={sideBySide}
                  showBeside={showBeside}
                  rightRailWidth={rightRailWidth}
                  activeAnnotationId={activeAnnotationId}
                  onSelectAnnotation={onSelectAnnotation}
                  draftTextOf={draftTextOf}
                  commentDraftTextOf={commentDraftTextOf}
                  savingDraftIds={savingDraftIds}
                  unreadAnnotationIds={unreadAnnotationIds}
                  newAgentReplyAnnotationIds={newAgentReplyAnnotationIds}
                  unreadCommentIds={unreadCommentIds}
                  newAgentReplyCommentIds={newAgentReplyCommentIds}
                  hasDiffUpdate={hasDiffUpdate}
                  hasAnyUnread={hasAnyUnread}
                  defaultCollapsed={shouldAutoCollapseQuiet && isQuietFile}
                  forceExpanded={expandAllQuietFiles || selectedFile === file.path}
                  expandForTarget={pendingScroll?.path === file.path}
                  onExpandLargeFile={handleExpandLargeFile}
                  onFileViewed={() => {
                    onClearFileAllUnread(section.id, file.path);
                  }}
                  onClearAnnotationUnread={onClearAnnotationUnread}
                  onClearCommentUnread={onClearCommentUnread}
                  onLayoutFile={handleLayoutFile}
                  onLayoutAnchor={handleLayoutAnchor}
                  commenting={commenting}
                  onStartComment={setCommenting}
                  onCancelComment={() => {
                    setCommenting(null);
                  }}
                  sending={sending}
                  onToggleResolved={onToggleResolved}
                  onChangeDraftText={onChangeDraftText}
                  onSendImmediateReply={onSendImmediateReply}
                  onDeleteReply={onDeleteReply}
                  onAddLineComment={onAddLineComment}
                  onEditLineComment={onEditLineComment}
                  onDeleteLineComment={onDeleteLineComment}
                  onSendLineCommentImmediate={onSendLineCommentImmediate}
                  onToggleLineCommentResolved={onToggleLineCommentResolved}
                  onChangeCommentDraftText={onChangeCommentDraftText}
                  onSendLineCommentFollowUp={onSendLineCommentFollowUp}
                  onDeleteLineCommentReply={onDeleteLineCommentReply}
                  theme={theme}
                />
                );
              })
            )}
            </ScrollContainerNodeContext>
            </ScrollContainerIdContext>
          </ScrollView>
        )}
      </View>
    </View>
  );
}
