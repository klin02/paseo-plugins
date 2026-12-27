import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import {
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
  type LineComment,
  type ReviewAnnotation,
  type ReviewSection,
  type SectionFileDiff,
  type SectionGitTarget,
} from "../../shared/ai-review";
import { watchRpc } from "../../shared/changes";
import type { diffRpc } from "../../shared/diff";
import type { TextRange } from "../changed-text";
import { pairingOf } from "../changed-words";
import { DiffLine } from "../diff-line";
import { monospace, useStyles } from "../diff-styles";
import type { FoundRange } from "../find";
import { FontSizesContext } from "../fonts";
import { lineKey, numberLines } from "../lines";
import type { NumberedLine } from "../lines";
import { Separator } from "../separator";
import { rowKey, rowsOf, sides } from "../side-by-side";
import { Subscribed } from "../subscribed";
import { tintOf } from "../tints";
import {
  scrollElementToTopInContainer,
  scrollToTop,
  stopScrollAnchoring,
} from "../web";
import { useWindowFocus } from "../window-events";
import {
  ActiveReplyContext,
  AnnotationCard,
  InlineLineCommentComposer,
  LineCommentCard,
  ScrollContainerIdContext,
} from "./annotation-card";
import {
  categoryMeta,
  formatLineRange,
  isLineInAnnotation,
  lineAnchorKey,
  matchAnnotationsToHunks,
  parseManualGitTargetInput,
  sectionGuideItemsOf,
  sourceBadgeLabel,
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
  savingDraftIds: ReadonlySet<string>;
  unreadAnnotationIds: ReadonlySet<string>;
  newAgentReplyAnnotationIds: ReadonlySet<string>;
  unreadDiffPaths: ReadonlySet<string>;
  onFilesDiffUpdated: (sectionId: string, paths: readonly string[]) => void;
  onClearFileDiffUnread: (sectionId: string, path: string) => void;
  onClearAnnotationUnread: (annotationId: string) => void;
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
  theme: PluginTheme;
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

function HunkBlock({
  path,
  hunk,
  hunkIndex,
  sideBySide,
  showBeside,
  rightRailWidth,
  hunkAnnotations,
  hunkComments,
  byLine,
  activeAnnotationId,
  onSelectAnnotation,
  draftTextOf,
  savingDraftIds,
  unreadAnnotationIds,
  newAgentReplyAnnotationIds,
  onClearAnnotationUnread,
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
  theme,
}: {
  path: string;
  hunk: Hunk;
  hunkIndex: number;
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
  savingDraftIds: ReadonlySet<string>;
  unreadAnnotationIds: ReadonlySet<string>;
  newAgentReplyAnnotationIds: ReadonlySet<string>;
  onClearAnnotationUnread: (annotationId: string) => void;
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
  theme: PluginTheme;
}): ReactElement {
  const diffStyles = useStyles(theme);
  const fonts = useContext(FontSizesContext);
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
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.08) ?? theme.colors.surface1,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
        },
        hunkHeaderText: {
          fontFamily: monospace,
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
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
    [theme, fonts, rightRailWidth],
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
          draftText={draftTextOf(ann.id)}
          savingDraft={savingDraftIds.has(ann.id)}
          sending={sending}
          onSelect={() => {
            onClearAnnotationUnread(ann.id);
            onSelectAnnotation(ann.id);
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
          sending={sending}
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

          return [
            <View key={rKey} style={diffStyles.line}>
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
                        found={noFound}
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

          return [
            <View key={lKey} style={lineHighlightStyle(line)}>
              <DiffLine
                id={`air:${path}:${String(hunkIndex)}:i:${String(idx)}`}
                line={line}
                selected={false}
                side={undefined}
                selectable
                changes={pairing.changes[idx] ?? noRanges}
                found={noFound}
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
  annotations,
  lineComments,
  sideBySide,
  showBeside,
  rightRailWidth,
  activeAnnotationId,
  onSelectAnnotation,
  draftTextOf,
  savingDraftIds,
  unreadAnnotationIds,
  newAgentReplyAnnotationIds,
  hasDiffUpdate,
  expandForTarget,
  onClearDiffUpdate,
  onClearAnnotationUnread,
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
  theme,
}: {
  file: SectionFileDiff;
  annotations: readonly ReviewAnnotation[];
  lineComments: readonly LineComment[];
  sideBySide: boolean;
  showBeside: boolean;
  rightRailWidth: number;
  activeAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  draftTextOf: (annotationId: string) => string;
  savingDraftIds: ReadonlySet<string>;
  unreadAnnotationIds: ReadonlySet<string>;
  newAgentReplyAnnotationIds: ReadonlySet<string>;
  hasDiffUpdate: boolean;
  expandForTarget: boolean;
  onClearDiffUpdate: () => void;
  onClearAnnotationUnread: (annotationId: string) => void;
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
  theme: PluginTheme;
}): ReactElement {
  const fonts = useContext(FontSizesContext);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (expandForTarget) {
      setCollapsed(false);
    }
  }, [expandForTarget]);

  const isError = "error" in file;
  const layout = useMemo(
    () =>
      isError
        ? matchAnnotationsToHunks(annotations, lineComments, [])
        : matchAnnotationsToHunks(annotations, lineComments, file.hunks),
    [isError, file, annotations, lineComments],
  );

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
        renamedText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        spacer: { flex: 1 },
        statAdded: { fontFamily: monospace, fontSize: fonts.small, color: theme.colors.statusSuccess },
        statRemoved: { fontFamily: monospace, fontSize: fonts.small, color: theme.colors.statusDanger },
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
        errorText: {
          padding: 12,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
          fontSize: fonts.text,
          color: theme.colors.statusDanger,
        },
      }),
    [theme, fonts, collapsed],
  );

  return (
    <View
      style={styles.card}
      onLayout={({ nativeEvent: { layout: box } }) => {
        onLayoutFile(file.path, box.y);
      }}
    >
      <Pressable
        accessibilityRole="button"
        style={styles.header}
        onPress={() => {
          setCollapsed((now) => !now);
        }}
      >
        <Icon
          name={collapsed ? "ChevronRight" : "ChevronDown"}
          size={15}
          color={theme.colors.foregroundMuted}
        />
        <Icon name="FileText" size={14} color={theme.colors.foregroundMuted} />
        <Text style={styles.pathText} numberOfLines={1}>
          {file.path}
        </Text>
        {!isError && file.renamedFrom !== undefined ? (
          <Text style={styles.renamedText}>← {file.renamedFrom}</Text>
        ) : null}
        <View style={styles.spacer} />
        {hasDiffUpdate ? (
          <Pressable
            accessibilityRole="button"
            style={styles.diffUpdatedPill}
            onPress={onClearDiffUpdate}
          >
            <Text style={styles.diffUpdatedText}>代码已更新 · 点击确认</Text>
          </Pressable>
        ) : null}
        {!isError ? (
          <>
            {file.added > 0 ? <Text style={styles.statAdded}>+{String(file.added)}</Text> : null}
            {file.removed > 0 ? (
              <Text style={styles.statRemoved}>-{String(file.removed)}</Text>
            ) : null}
          </>
        ) : null}
        {annotations.length > 0 ? (
          <View style={styles.annPill}>
            <Icon name="MessageSquare" size={11} color={theme.colors.accent} />
            <Text style={styles.annPillText}>{String(annotations.length)} 解释</Text>
          </View>
        ) : null}
      </Pressable>

      {collapsed ? null : (
        <>
          {layout.fileLevel.length > 0 ? (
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
                  draftText={draftTextOf(ann.id)}
                  savingDraft={savingDraftIds.has(ann.id)}
                  sending={sending}
                  onSelect={() => {
                    onClearAnnotationUnread(ann.id);
                    onSelectAnnotation(ann.id);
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
          ) : file.hunks.length === 0 ? (
            <Text style={styles.notice}>
              {file.kind === "binary"
                ? "二进制文件改动"
                : file.kind === "renamed"
                  ? "仅文件重命名（内容无变化）"
                  : file.kind === "mode"
                    ? `文件权限变更 (${file.mode?.old ?? ""} → ${file.mode?.new ?? ""})`
                    : "该文件当前无文本行改动"}
            </Text>
          ) : (
            file.hunks.map((hunk, hunkIndex) => {
              const bucket = layout.byHunk.get(hunkIndex);

              return (
                <View
                  key={`${file.path}:hunk:${String(hunk.oldStart)}:${String(hunk.newStart)}:${String(hunkIndex)}`}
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
                    sideBySide={sideBySide}
                    showBeside={showBeside}
                    rightRailWidth={rightRailWidth}
                    hunkAnnotations={bucket?.annotations ?? []}
                    hunkComments={bucket?.lineComments ?? []}
                    byLine={layout.byLine}
                    activeAnnotationId={activeAnnotationId}
                    onSelectAnnotation={onSelectAnnotation}
                    draftTextOf={draftTextOf}
                    savingDraftIds={savingDraftIds}
                    unreadAnnotationIds={unreadAnnotationIds}
                    newAgentReplyAnnotationIds={newAgentReplyAnnotationIds}
                    onClearAnnotationUnread={onClearAnnotationUnread}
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
                    theme={theme}
                  />
                </View>
              );
            })
          )}

          {layout.unmatchedAnnotations.length > 0 || layout.unmatchedComments.length > 0 ? (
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
                  draftText={draftTextOf(ann.id)}
                  savingDraft={savingDraftIds.has(ann.id)}
                  sending={sending}
                  onSelect={() => {
                    onClearAnnotationUnread(ann.id);
                    onSelectAnnotation(ann.id);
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
                  sending={sending}
                  onEdit={(body) => onEditLineComment(cmt.id, body)}
                  onDelete={() => onDeleteLineComment(cmt.id)}
                  onSendImmediate={() => onSendLineCommentImmediate(cmt.id)}
                  theme={theme}
                />
              ))}
            </View>
          ) : null}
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
  savingDraftIds,
  unreadAnnotationIds,
  newAgentReplyAnnotationIds,
  unreadDiffPaths,
  onFilesDiffUpdated,
  onClearFileDiffUnread,
  onClearAnnotationUnread,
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
  theme,
}: SectionDiffViewProps): ReactElement {
  const fonts = useContext(FontSizesContext);
  const { onActivateReply } = useContext(ActiveReplyContext);
  const mainScrollId = useId();
  const readSectionDiff = useRpc(aiReviewSectionDiffRpc);
  const readSectionCommits = useRpc(aiReviewSectionCommitsRpc);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [filesPaneOpen, setFilesPaneOpen] = useState(true);
  const [guidePaneOpen, setGuidePaneOpen] = useState(true);
  const [viewScope, setViewScope] = useState<"all" | "commit">("all");
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [commitFileFilter, setCommitFileFilter] = useState<string | null>(null);
  const [editingGitBinding, setEditingGitBinding] = useState(false);
  const [gitBindingDraft, setGitBindingDraft] = useState("");
  const [activeGuideKey, setActiveGuideKey] = useState<string | null>(null);
  const [commenting, setCommenting] = useState<CommentDraftAnchor | null>(null);
  const [pendingScroll, setPendingScroll] = useState<{ key: string; path: string } | null>(null);

  const mainScrollRef = useRef<NativeScrollView>(null);
  const fileOffsetsRef = useRef(new Map<string, number>());
  const anchorOffsetsRef = useRef(new Map<string, { path: string; yInFile: number }>());
  const fileVersionsBySectionRef = useRef(new Map<string, Map<string, string>>());

  // Reset per-commit selection when switching sections.
  useEffect(() => {
    setViewScope("all");
    setSelectedCommitHash(null);
    setCommitFileFilter(null);
    setEditingGitBinding(false);
  }, [review.id, section.id]);

  const commitsQuery = useQuery({
    queryKey: [
      "ai-code-review",
      "section-commits",
      workspaceDirectory,
      section.id,
      section.directory,
      section.source.kind === "patch" ? "patch" : section.source,
      section.git,
      gitOverride,
      refreshToken,
    ],
    queryFn: () =>
      readSectionCommits({
        workspaceDirectory,
        section,
        ...(gitOverride !== undefined ? { gitOverride } : {}),
      }),
    placeholderData: (previousData) => previousData,
  });

  const commits = commitsQuery.data?.commits ?? [];
  const activeCommit = useMemo(() => {
    if (viewScope !== "commit" || commits.length === 0) {
      return undefined;
    }

    if (selectedCommitHash !== null) {
      const found = commits.find((c) => c.hash === selectedCommitHash);

      if (found !== undefined) {
        return found;
      }
    }

    return commits[0];
  }, [viewScope, commits, selectedCommitHash]);

  const activeCommitIndex =
    activeCommit !== undefined ? commits.findIndex((c) => c.hash === activeCommit.hash) : -1;

  const diffQuery = useQuery({
    queryKey: [
      "ai-code-review",
      "section-diff",
      workspaceDirectory,
      section,
      gitOverride,
      activeCommit?.hash ?? null,
      hideWhitespace,
      refreshToken,
    ],
    queryFn: () =>
      readSectionDiff({
        workspaceDirectory,
        section,
        hideWhitespace,
        ...(activeCommit !== undefined ? { commitHash: activeCommit.hash } : {}),
        ...(gitOverride !== undefined ? { gitOverride } : {}),
      }),
    placeholderData: (previousData) => previousData,
  });

  useEffect(() => {
    if (viewScope !== "all") {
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
  }, [diffQuery.data?.files, review.id, section.id, onFilesDiffUpdated]);

  const canAutoWatch =
    section.source.kind !== "patch" &&
    diffQuery.data?.resolvedDirectory !== undefined &&
    diffQuery.data.error === undefined;

  const refetchSilently = useCallback(() => {
    void diffQuery.refetch();
  }, [diffQuery]);

  useWindowFocus(() => {
    if (canAutoWatch) {
      refetchSilently();
    }
  });

  useEffect(() => {
    stopScrollAnchoring(mainScrollId);
  }, [mainScrollId, diffQuery.data]);

  const tryScrollToAnchor = useCallback(
    (target: { key: string; path: string }): boolean => {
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
    [mainScrollId],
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

    setViewScope("all");
    setActiveGuideKey(scrollRequest.key);
    setPendingScroll({ key: scrollRequest.key, path: scrollRequest.path });
  }, [scrollRequest]);

  const sectionAnnotations = useMemo(
    () => review.annotations.filter((ann) => ann.sectionId === section.id),
    [review.annotations, section.id],
  );

  const sectionComments = useMemo(
    () => review.lineComments.filter((cmt) => cmt.sectionId === section.id),
    [review.lineComments, section.id],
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
        onClearAnnotationUnread(item.id);
        onSelectAnnotation(item.id);
      }

      onClearFileDiffUnread(section.id, item.path);

      const target = { key: item.key, path: item.path };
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

  // Combine git-diff files with any annotated files (only in "all" mode; in per-commit mode show
  // strictly the files touched by the selected commit).
  const allFiles = useMemo<SectionFileDiff[]>(() => {
    const raw = diffQuery.data?.files ?? [];

    if (viewScope === "commit") {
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

    return [...raw, ...extra];
  }, [diffQuery.data?.files, annotationsByFile, viewScope]);

  const effectiveFileFilter = viewScope === "commit" ? commitFileFilter : selectedFile;

  const displayedFiles = useMemo(() => {
    if (effectiveFileFilter === null) {
      return allFiles;
    }

    const match = allFiles.filter((f) => f.path === effectiveFileFilter);

    return match.length > 0 ? match : allFiles;
  }, [allFiles, effectiveFileFilter]);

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
        scopeSwitch: {
          flexDirection: "row",
          borderWidth: 1,
          borderRadius: 5,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          overflow: "hidden",
        },
        scopeBtn: {
          paddingHorizontal: 8,
          paddingVertical: 3,
        },
        scopeBtnActive: {
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.16) ?? theme.colors.surface1,
        },
        scopeText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.foregroundMuted,
        },
        scopeTextActive: {
          color: theme.colors.accent,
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
    [theme, fonts],
  );

  function fileHasDraft(path: string): boolean {
    const anns = annotationsByFile.get(path) ?? [];
    const cmts = commentsByFile.get(path) ?? [];

    return (
      anns.some((ann) => draftTextOf(ann.id).trim().length > 0) ||
      cmts.some((cmt) => cmt.status === "draft")
    );
  }

  function fileHasUnreadUpdate(path: string): boolean {
    if (unreadDiffPaths.has(path)) {
      return true;
    }

    const anns = annotationsByFile.get(path) ?? [];

    return anns.some((ann) => unreadAnnotationIds.has(ann.id));
  }

  return (
    <View style={styles.root}>
      {canAutoWatch && diffQuery.data?.resolvedDirectory !== undefined ? (
        <SectionAutoRefresh
          directory={diffQuery.data.resolvedDirectory}
          onChanged={refetchSilently}
        />
      ) : null}

      {showSidebar ? (
        <>
          <View style={[styles.sidebar, { width: sidebarWidth }]}>
            {viewScope === "commit" ? (
              <>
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
                        分支 Commit ({String(commits.length)})
                      </Text>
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
                  {filesPaneOpen ? (
                    <ScrollView style={{ flex: 1 }}>
                      {commitsQuery.isPending && commits.length === 0 ? (
                        <Text style={styles.guideEmpty}>正在读取分支提交列表…</Text>
                      ) : commits.length === 0 ? (
                        <Text style={styles.guideEmpty}>
                          {commitsQuery.data?.error ??
                            "当前分支相对基准分支暂无新增提交（可点右上角「绑定分支/路径」指定 worktree 或 base..branch）。"}
                        </Text>
                      ) : (
                        commits.map((commit, idx) => {
                          const isCurrent = commit.hash === activeCommit?.hash;

                          return (
                            <Pressable
                              key={commit.hash}
                              accessibilityRole="button"
                              style={[styles.guideRow, isCurrent && styles.fileRowActive]}
                              onPress={() => {
                                setSelectedCommitHash(commit.hash);
                                setCommitFileFilter(null);
                                scrollToTop(mainScrollId);
                              }}
                            >
                              <View style={styles.guideRowHead}>
                                <Text style={styles.guideStep}>#{String(idx + 1)}</Text>
                                <Text style={styles.commitHashText}>{commit.short}</Text>
                                <Text style={styles.guideTitle} numberOfLines={1}>
                                  {commit.subject}
                                </Text>
                              </View>
                              {commit.author.length > 0 ? (
                                <Text style={styles.guideMeta} numberOfLines={1}>
                                  {commit.author}
                                </Text>
                              ) : null}
                            </Pressable>
                          );
                        })
                      )}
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
                        本 Commit 文件 ({String(allFiles.length)})
                      </Text>
                    </Pressable>
                  </View>
                  {guidePaneOpen ? (
                    <ScrollView style={{ flex: 1 }}>
                      <Pressable
                        accessibilityRole="button"
                        style={[styles.fileRow, commitFileFilter === null && styles.fileRowActive]}
                        onPress={() => {
                          setCommitFileFilter(null);
                          scrollToTop(mainScrollId);
                        }}
                      >
                        <Text style={[styles.fileName, { fontWeight: "600", flex: 1 }]}>
                          全部文件 ({String(allFiles.length)})
                        </Text>
                      </Pressable>
                      {allFiles.map((file) => {
                        const parts = file.path.split("/");
                        const name = parts.at(-1) ?? file.path;
                        const parent = parts.slice(0, -1).join("/");

                        return (
                          <Pressable
                            key={file.path}
                            accessibilityRole="button"
                            style={[
                              styles.fileRow,
                              commitFileFilter === file.path && styles.fileRowActive,
                            ]}
                            onPress={() => {
                              setCommitFileFilter(file.path);
                              scrollToTop(mainScrollId);
                            }}
                          >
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
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  ) : null}
                </View>
              </>
            ) : (
              <>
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
                        文件导览 ({String(allFiles.length)})
                      </Text>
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
                        {sectionAnnotations.length > 0 ? (
                          <View style={styles.countChip}>
                            <Text style={styles.countChipText}>
                              {String(sectionAnnotations.length)}
                            </Text>
                          </View>
                        ) : null}
                      </Pressable>

                      {allFiles.map((file) => {
                        const parts = file.path.split("/");
                        const name = parts.at(-1) ?? file.path;
                        const parent = parts.slice(0, -1).join("/");
                        const annCount = annotationsByFile.get(file.path)?.length ?? 0;
                        const hasDraft = fileHasDraft(file.path);
                        const hasUpdate = fileHasUnreadUpdate(file.path);

                        return (
                          <Pressable
                            key={file.path}
                            accessibilityRole="button"
                            style={[
                              styles.fileRow,
                              selectedFile === file.path && styles.fileRowActive,
                            ]}
                            onPress={() => {
                              onClearFileDiffUnread(section.id, file.path);
                              onSelectFile(file.path);
                              scrollToTop(mainScrollId);
                            }}
                          >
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
                        意见与解释导览 ({String(guideItems.length)})
                      </Text>
                    </Pressable>
                  </View>
                  {guidePaneOpen ? (
                    <ScrollView style={{ flex: 1 }}>
                      {guideItems.length === 0 ? (
                        <Text style={styles.guideEmpty}>当前子目录暂无解释或意见。</Text>
                      ) : (
                        guideItems.map((item) => {
                          const fileShort = item.path.split("/").at(-1) ?? item.path;
                          const meta =
                            item.category !== undefined ? categoryMeta(item.category) : undefined;
                          const dotColor =
                            item.kind === "line-comment"
                              ? theme.colors.statusWarning
                              : meta !== undefined
                                ? guideToneColor(theme, meta.tone)
                                : theme.colors.accent;
                          const isActive =
                            activeGuideKey === item.key ||
                            (item.kind === "annotation" && activeAnnotationId === item.id);
                          const hasUnread =
                            item.kind === "annotation" && unreadAnnotationIds.has(item.id);
                          const hasNewReply =
                            item.kind === "annotation" && newAgentReplyAnnotationIds.has(item.id);
                          const hasLiveDraft =
                            item.kind === "annotation"
                              ? draftTextOf(item.id).trim().length > 0
                              : item.hasDraft;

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
                                    item.resolved && { color: theme.colors.foregroundMuted },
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
                                {item.resolved ? (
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
              </>
            )}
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

          <View style={styles.scopeSwitch}>
            <Pressable
              accessibilityRole="button"
              style={[styles.scopeBtn, viewScope === "all" && styles.scopeBtnActive]}
              onPress={() => {
                setViewScope("all");
                scrollToTop(mainScrollId);
              }}
            >
              <Text style={[styles.scopeText, viewScope === "all" && styles.scopeTextActive]}>
                全部改动
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={[styles.scopeBtn, viewScope === "commit" && styles.scopeBtnActive]}
              onPress={() => {
                setViewScope("commit");
                setCommitFileFilter(null);
                scrollToTop(mainScrollId);
              }}
            >
              <Text style={[styles.scopeText, viewScope === "commit" && styles.scopeTextActive]}>
                按 Commit{commits.length > 0 ? ` (${String(commits.length)})` : ""}
              </Text>
            </Pressable>
          </View>

          <View style={styles.dirBadge}>
            <Icon name="Folder" size={13} color={theme.colors.foregroundMuted} />
            <Text style={styles.dirText}>
              {gitOverride?.worktree ?? section.git?.worktree ?? section.directory}
            </Text>
          </View>
          {commitsQuery.data?.baseRef !== undefined || commitsQuery.data?.headRef !== undefined ? (
            <View style={styles.dirBadge}>
              <Icon name="GitBranch" size={12} color={theme.colors.accent} />
              <Text style={styles.dirText}>
                {commitsQuery.data.baseRef !== undefined
                  ? `${commitsQuery.data.baseRef}..${commitsQuery.data.headRef ?? commitsQuery.data.branch ?? "HEAD"}`
                  : commitsQuery.data.headRef ?? commitsQuery.data.branch ?? "HEAD"}
              </Text>
            </View>
          ) : null}
          {viewScope === "all" ? (
            <Text style={styles.sourceText}>{sourceBadgeLabel(section.source)}</Text>
          ) : null}
          {canAutoWatch && viewScope === "all" ? (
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
            ref={mainScrollRef}
            nativeID={mainScrollId}
            style={{ flex: 1 }}
            contentContainerStyle={styles.scrollContent}
          >
            <ScrollContainerIdContext value={mainScrollId}>
            {viewScope === "commit" ? (
              activeCommit !== undefined ? (
                <View style={styles.commitBanner}>
                  <Text style={styles.guideStep}>
                    #{String(activeCommitIndex + 1)}/{String(commits.length)}
                  </Text>
                  <View style={styles.commitHashPill}>
                    <Text style={styles.commitHashText}>{activeCommit.short}</Text>
                  </View>
                  <Text style={styles.commitSubjectText} numberOfLines={2}>
                    {activeCommit.subject}
                  </Text>
                  {activeCommitIndex > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      style={styles.commitNavBtn}
                      onPress={() => {
                        const prev = commits[activeCommitIndex - 1];

                        if (prev !== undefined) {
                          setSelectedCommitHash(prev.hash);
                          setCommitFileFilter(null);
                          scrollToTop(mainScrollId);
                        }
                      }}
                    >
                      <Text style={styles.sourceText}>上一条</Text>
                    </Pressable>
                  ) : null}
                  {activeCommitIndex >= 0 && activeCommitIndex < commits.length - 1 ? (
                    <Pressable
                      accessibilityRole="button"
                      style={styles.commitNavBtn}
                      onPress={() => {
                        const next = commits[activeCommitIndex + 1];

                        if (next !== undefined) {
                          setSelectedCommitHash(next.hash);
                          setCommitFileFilter(null);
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
                      setViewScope("all");
                      scrollToTop(mainScrollId);
                    }}
                  >
                    <Text style={[styles.sourceText, { color: theme.colors.accent }]}>
                      返回全部改动与 AI 解释
                    </Text>
                  </Pressable>
                </View>
              ) : (
                <View style={styles.summaryBox}>
                  <Text style={styles.sourceText}>
                    {commitsQuery.isPending
                      ? "正在读取分支提交列表…"
                      : commitsQuery.data?.error ??
                        "该分支相对基准分支暂无新增 Commit（若该评审基于 worktree，可点右上角「绑定分支/路径」填入 worktree @ base..branch）。"}
                  </Text>
                </View>
              )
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

            {viewScope === "commit" && activeCommit === undefined ? null : displayedFiles.length ===
              0 ? (
              <Text style={styles.emptyText}>该子目录在所选范围内暂无代码改动。</Text>
            ) : (
              displayedFiles.map((file) => (
                <FileCard
                  key={file.path}
                  file={file}
                  annotations={viewScope === "commit" ? [] : annotationsByFile.get(file.path) ?? []}
                  lineComments={viewScope === "commit" ? [] : commentsByFile.get(file.path) ?? []}
                  sideBySide={sideBySide}
                  showBeside={viewScope === "commit" ? false : showBeside}
                  rightRailWidth={rightRailWidth}
                  activeAnnotationId={activeAnnotationId}
                  onSelectAnnotation={onSelectAnnotation}
                  draftTextOf={draftTextOf}
                  savingDraftIds={savingDraftIds}
                  unreadAnnotationIds={unreadAnnotationIds}
                  newAgentReplyAnnotationIds={newAgentReplyAnnotationIds}
                  hasDiffUpdate={unreadDiffPaths.has(file.path)}
                  expandForTarget={pendingScroll?.path === file.path}
                  onClearDiffUpdate={() => {
                    onClearFileDiffUnread(section.id, file.path);
                  }}
                  onClearAnnotationUnread={onClearAnnotationUnread}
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
                  theme={theme}
                />
              ))
            )}
            </ScrollContainerIdContext>
          </ScrollView>
        )}
      </View>
    </View>
  );
}
