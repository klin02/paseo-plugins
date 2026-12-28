import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import type { ReactElement, ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  processColor,
  type StyleProp,
  type TextInput as NativeTextInput,
  type ViewStyle,
} from "react-native";

import type { LineComment, ReviewAnnotation, ThreadReply } from "../../shared/ai-review";
import type { EnterBehavior } from "../../shared/settings";
import { FontSizesContext } from "../fonts";
import { createUniqueKeyId, useElementKeys, type PageKeyboardEvent } from "../keyboard";
import { tintOf } from "../tints";
import { scrollElementIntoContainer, useStuckAtBottom, useVisibleDwell } from "../web";
import {
  categoryMeta,
  formatLineRange,
  shouldSendOnKey,
  splitThreadReplies,
} from "./review-helpers";

export const EnterBehaviorContext = createContext<EnterBehavior>("send");
export const ScrollContainerIdContext = createContext<string | null>(null);
export const ScrollContainerNodeContext = createContext<unknown>(null);

export interface ActiveReplyState {
  activeReplyAnnotationId: string | null;
  onActivateReply: (annotationId: string | null) => void;
}

export const ActiveReplyContext = createContext<ActiveReplyState>({
  activeReplyAnnotationId: null,
  onActivateReply: () => {},
});

// Wraps an input container inside the exact conditional branch where the TextInput renders so the
// keydown listener always binds to the live mounted node (surviving collapse/expand, draft->sent,
// edit toggles, global dock toggles, and multi-tab panels).
export function KeySubmitView({
  onKeyDown,
  style,
  children,
}: {
  onKeyDown: (event: PageKeyboardEvent) => boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}): ReactElement {
  const [node, setNode] = useState<unknown>(null);
  const [boxId] = useState(() => createUniqueKeyId("cr-input"));

  useElementKeys(node, boxId, onKeyDown, true);

  return (
    <View ref={setNode} nativeID={boxId} style={style}>
      {children}
    </View>
  );
}

function useEnsureBoxInView(boxId: string): { ensure: () => void; cancel: () => void } {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => cancel, [cancel]);

  const ensure = useCallback(() => {
    cancel();

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      scrollElementIntoContainer(boxId);
    }, 16);
  }, [boxId, cancel]);

  return useMemo(() => ({ ensure, cancel }), [ensure, cancel]);
}

export interface AnnotationCardProps {
  annotation: ReviewAnnotation;
  highlighted: boolean;
  hasUnreadUpdate: boolean;
  hasNewAgentReply: boolean;
  awaitingReply?: boolean | undefined;
  draftText: string;
  savingDraft: boolean;
  sending: boolean;
  onSelect: () => void;
  onMarkRead?: (() => void) | undefined;
  onToggleResolved: (resolved: boolean) => void;
  onChangeDraftText: (text: string) => void;
  onSendImmediateReply: () => Promise<void>;
  onDeleteReply: (replyId: string) => Promise<void>;
  theme: PluginTheme;
}

function toneColor(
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

function HistoryReplyRow({
  reply,
  sending,
  onDelete,
  theme,
}: {
  reply: ThreadReply;
  sending: boolean;
  onDelete: () => Promise<void>;
  theme: PluginTheme;
}): ReactElement {
  const fonts = useContext(FontSizesContext);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        row: {
          gap: 4,
          padding: 8,
          borderRadius: 6,
          borderWidth: 1,
          borderColor:
            reply.author === "agent"
              ? (tintOf(processColor(theme.colors.accent), 0.35) ?? theme.colors.border)
              : theme.colors.border,
          backgroundColor:
            reply.author === "agent"
              ? (tintOf(processColor(theme.colors.accent), 0.08) ?? theme.colors.surface0)
              : theme.colors.surface0,
        },
        head: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
        },
        author: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: reply.author === "agent" ? theme.colors.accent : theme.colors.foreground,
        },
        badge: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        actionText: { fontSize: fonts.small, color: theme.colors.foregroundMuted },
      }),
    [theme, fonts, reply.author],
  );

  return (
    <View style={styles.row}>
      <View style={styles.head}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text style={styles.author}>{reply.author === "agent" ? "AI 回复" : "你"}</Text>
          {reply.author === "user" ? <Text style={styles.badge}>· 已发回原对话</Text> : null}
        </View>
        {reply.author === "user" ? (
          <Pressable
            accessibilityRole="button"
            disabled={sending}
            onPress={() => {
              void onDelete();
            }}
          >
            <Text style={styles.actionText}>删除</Text>
          </Pressable>
        ) : null}
      </View>
      <Markdown>{reply.body}</Markdown>
    </View>
  );
}

export function AnnotationCard({
  annotation,
  highlighted,
  hasUnreadUpdate,
  hasNewAgentReply,
  awaitingReply = false,
  draftText,
  savingDraft,
  sending,
  onSelect,
  onMarkRead,
  onToggleResolved,
  onChangeDraftText,
  onSendImmediateReply,
  onDeleteReply,
  theme,
}: AnnotationCardProps): ReactElement {
  const fonts = useContext(FontSizesContext);
  const enterBehavior = useContext(EnterBehaviorContext);
  const scrollContainerId = useContext(ScrollContainerIdContext);
  const scrollContainerNode = useContext(ScrollContainerNodeContext);
  const { activeReplyAnnotationId, onActivateReply } = useContext(ActiveReplyContext);
  const [cardNode, setCardNode] = useState<unknown>(null);
  const [composerBoxId] = useState(() => createUniqueKeyId("cr-composer"));
  const inputRef = useRef<NativeTextInput>(null);
  const isFocusedRef = useRef(false);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cardAnchorId =
    scrollContainerId !== null ? `${scrollContainerId}__ann:${annotation.id}` : undefined;
  const ensureComposerInView = useEnsureBoxInView(composerBoxId);
  const [focused, setFocused] = useState(false);
  const [showEarlierReplies, setShowEarlierReplies] = useState(false);
  const [collapsed, setCollapsed] = useState(
    annotation.resolved && !hasUnreadUpdate && draftText.trim().length === 0,
  );
  const prevResolvedRef = useRef(annotation.resolved);
  const [busy, setBusy] = useState(false);
  const isSticky = !collapsed && focused && activeReplyAnnotationId === annotation.id;

  useEffect(
    () => () => {
      if (blurTimerRef.current !== null) {
        clearTimeout(blurTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!isSticky) {
      ensureComposerInView.cancel();
    }
  }, [isSticky, ensureComposerInView]);

  useStuckAtBottom(composerBoxId, isSticky ? 8 : undefined);
  useVisibleDwell(
    cardAnchorId,
    scrollContainerId,
    hasUnreadUpdate,
    onMarkRead,
    900,
    cardNode,
    scrollContainerNode,
  );

  useEffect(() => {
    if (hasUnreadUpdate) {
      setCollapsed(false);
    }
  }, [hasUnreadUpdate]);

  useEffect(() => {
    const wasResolved = prevResolvedRef.current;

    prevResolvedRef.current = annotation.resolved;

    if (wasResolved === annotation.resolved) {
      return;
    }

    if (annotation.resolved) {
      if (!hasUnreadUpdate && draftText.trim().length === 0) {
        setCollapsed(true);
      }
    } else {
      setCollapsed(false);
    }
  }, [annotation.resolved, hasUnreadUpdate, draftText]);

  const meta = categoryMeta(annotation.category);
  const accent = toneColor(theme, meta.tone);
  const rangeText = formatLineRange(annotation.startLine, annotation.endLine, annotation.side);
  const collapsedPreview = useMemo(() => {
    if (annotation.title !== undefined && annotation.title.trim().length > 0) {
      return annotation.title.trim();
    }

    const firstLine = annotation.body
      .split("\n")
      .map((line) => line.replace(/^#+\s*/u, "").trim())
      .find((line) => line.length > 0);

    return firstLine ?? "";
  }, [annotation.title, annotation.body]);
  const historyReplies = useMemo(
    () => annotation.replies.filter((rep) => !(rep.author === "user" && rep.status === "draft")),
    [annotation.replies],
  );
  const { earlier: earlierReplies, visible: visibleReplies } = useMemo(
    () => splitThreadReplies(historyReplies),
    [historyReplies],
  );
  const hasDraft = draftText.trim().length > 0;
  // When AI has an unread reply/update, cancel muted gray styling and checked checkmark visually.
  const showResolved = annotation.resolved && !hasUnreadUpdate;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        card: {
          gap: collapsed ? 0 : 8,
          paddingHorizontal: 10,
          paddingVertical: collapsed ? 7 : 10,
          borderRadius: 8,
          borderWidth: 1,
          borderLeftWidth: 3,
          borderColor: hasUnreadUpdate
            ? theme.colors.statusSuccess
            : highlighted
              ? theme.colors.accent
              : hasDraft
                ? (tintOf(processColor(theme.colors.statusWarning), 0.55) ?? theme.colors.border)
                : theme.colors.border,
          borderLeftColor: hasUnreadUpdate
            ? theme.colors.statusSuccess
            : showResolved
              ? theme.colors.statusSuccess
              : accent,
          backgroundColor: hasUnreadUpdate
            ? (tintOf(processColor(theme.colors.statusSuccess), 0.06) ?? theme.colors.surface1)
            : highlighted
              ? (tintOf(processColor(theme.colors.accent), 0.06) ?? theme.colors.surface1)
              : theme.colors.surface1,
          opacity: showResolved && collapsed ? 0.78 : 1,
        },
        headerRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
        },
        headerMain: {
          flex: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "center",
          flexWrap: collapsed ? "nowrap" : "wrap",
          gap: 6,
        },
        headerActions: {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          flexShrink: 0,
        },
        collapsedPreview: {
          flex: 1,
          minWidth: 0,
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        resolveCheckBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 6,
          paddingVertical: 2,
          borderRadius: 4,
        },
        checkboxBox: {
          width: 14,
          height: 14,
          borderRadius: 3,
          borderWidth: 1.5,
          borderColor: theme.colors.foregroundMuted,
          backgroundColor: theme.colors.surface0,
          alignItems: "center",
          justifyContent: "center",
        },
        checkboxBoxChecked: {
          borderColor: theme.colors.statusSuccess,
          backgroundColor: theme.colors.statusSuccess,
        },
        stepBadge: {
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 4,
          backgroundColor: tintOf(processColor(theme.colors.accent), 0.16) ?? theme.colors.surface0,
        },
        stepText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.accent,
        },
        catBadge: {
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: tintOf(processColor(accent), 0.45) ?? theme.colors.border,
        },
        catText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: accent,
        },
        rangeBadge: {
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 4,
          backgroundColor: theme.colors.surface0,
        },
        rangeText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        updatedBadge: {
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 10,
          backgroundColor:
            tintOf(processColor(theme.colors.statusSuccess), 0.18) ?? theme.colors.surface0,
        },
        updatedBadgeText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.statusSuccess,
        },
        awaitingBadge: {
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 10,
          backgroundColor:
            tintOf(processColor(theme.colors.statusWarning), 0.2) ?? theme.colors.surface0,
        },
        awaitingBadgeText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.statusWarning,
        },
        title: {
          fontSize: fonts.text,
          fontWeight: "600",
          color: theme.colors.foreground,
        },
        spacer: { flex: 1 },
        mutedBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 6,
          paddingVertical: 2,
          borderRadius: 4,
        },
        mutedBtnText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        repliesWrap: { gap: 6 },
        earlierToggle: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        earlierToggleText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        composer: {
          gap: 6,
          paddingTop: 6,
          backgroundColor: theme.colors.surface1,
        },
        composerSticky: {
          padding: 8,
          marginHorizontal: -2,
          borderRadius: 7,
          borderWidth: 1,
          borderColor: focused
            ? theme.colors.accent
            : (tintOf(processColor(theme.colors.accent), 0.45) ?? theme.colors.border),
          backgroundColor: theme.colors.surface1,
          shadowColor: theme.colors.foreground,
          shadowOpacity: 0.14,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: -2 },
        },
        input: {
          minHeight: 38,
          paddingHorizontal: 8,
          paddingVertical: 6,
          borderWidth: 1,
          borderRadius: 6,
          borderColor: focused
            ? theme.colors.accent
            : hasDraft
              ? (tintOf(processColor(theme.colors.statusWarning), 0.6) ?? theme.colors.border)
              : theme.colors.border,
          backgroundColor: theme.colors.surface0,
          color: theme.colors.foreground,
          fontSize: fonts.commentText,
        },
        composerFooter: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 6,
        },
        statusHint: {
          fontSize: fonts.small,
          color: isSticky
            ? theme.colors.accent
            : hasDraft
              ? theme.colors.statusWarning
              : theme.colors.foregroundMuted,
        },
        composerBtns: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        },
        primaryBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 5,
          backgroundColor: theme.colors.accent,
        },
        primaryBtnText: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: theme.colors.surface0,
        },
        disabled: { opacity: 0.45 },
      }),
    [
      theme,
      fonts,
      accent,
      highlighted,
      hasUnreadUpdate,
      focused,
      isSticky,
      hasDraft,
      showResolved,
      collapsed,
    ],
  );

  async function submitImmediate(): Promise<void> {
    if (!hasDraft || busy || sending) {
      return;
    }

    if (blurTimerRef.current !== null) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }

    isFocusedRef.current = false;
    ensureComposerInView.cancel();
    inputRef.current?.blur();
    setFocused(false);

    if (activeReplyAnnotationId === annotation.id) {
      onActivateReply(null);
    }

    setBusy(true);

    try {
      await onSendImmediateReply();
    } finally {
      setBusy(false);
    }
  }

  return (
    <View ref={setCardNode} nativeID={cardAnchorId} style={styles.card}>
      <View style={styles.headerRow}>
        <Pressable
          accessibilityRole="button"
          style={styles.headerMain}
          onPress={() => {
            onSelect();

            if (collapsed) {
              setCollapsed(false);
            }
          }}
        >
          {annotation.order !== undefined ? (
            <View style={styles.stepBadge}>
              <Text style={styles.stepText}>#{annotation.order}</Text>
            </View>
          ) : null}
          <View style={styles.catBadge}>
            <Text style={styles.catText}>{meta.label}</Text>
          </View>
          <View style={styles.rangeBadge}>
            <Text style={styles.rangeText}>{rangeText}</Text>
          </View>
          {hasUnreadUpdate ? (
            <View style={styles.updatedBadge}>
              <Text style={styles.updatedBadgeText}>
                {hasNewAgentReply ? "AI 有新回复" : "AI 已更新"}
              </Text>
            </View>
          ) : null}
          {awaitingReply ? (
            <View style={styles.awaitingBadge}>
              <Text style={styles.awaitingBadgeText}>待回复</Text>
            </View>
          ) : null}
          {collapsed && collapsedPreview.length > 0 ? (
            <Text style={styles.collapsedPreview} numberOfLines={1}>
              {collapsedPreview}
            </Text>
          ) : null}
        </Pressable>
        <View style={styles.headerActions}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: showResolved }}
            style={styles.resolveCheckBtn}
            onPress={() => {
              const nextResolved = !showResolved;

              onMarkRead?.();
              setCollapsed(nextResolved);
              onToggleResolved(nextResolved);
            }}
          >
            <View
              style={[styles.checkboxBox, showResolved && styles.checkboxBoxChecked]}
            >
              {showResolved ? (
                <Icon name="Check" size={10} color={theme.colors.surface0} />
              ) : null}
            </View>
            <Text
              style={[
                styles.mutedBtnText,
                showResolved
                  ? { color: theme.colors.statusSuccess, fontWeight: "600" }
                  : null,
              ]}
            >
              已解决
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={collapsed ? "展开解释卡片" : "折叠解释卡片"}
            style={styles.mutedBtn}
            onPress={() => {
              onMarkRead?.();
              setCollapsed((now) => !now);
            }}
          >
            <Icon
              name={collapsed ? "ChevronRight" : "ChevronDown"}
              size={14}
              color={theme.colors.foregroundMuted}
            />
          </Pressable>
        </View>
      </View>

      {collapsed ? null : (
        <>
          {annotation.title !== undefined && annotation.title.length > 0 ? (
            <Text style={styles.title}>{annotation.title}</Text>
          ) : null}

          <Markdown>{annotation.body}</Markdown>

          {historyReplies.length > 0 ? (
            <View style={styles.repliesWrap}>
              {earlierReplies.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.earlierToggle}
                  onPress={() => {
                    setShowEarlierReplies((open) => !open);
                  }}
                >
                  <Icon
                    name={showEarlierReplies ? "ChevronDown" : "ChevronRight"}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={styles.earlierToggleText}>
                    {showEarlierReplies
                      ? `收起更早的 ${String(earlierReplies.length)} 条历史对话`
                      : `展开更早的 ${String(earlierReplies.length)} 条历史对话`}
                  </Text>
                </Pressable>
              ) : null}
              {showEarlierReplies
                ? earlierReplies.map((rep) => (
                    <HistoryReplyRow
                      key={rep.id}
                      reply={rep}
                      sending={sending}
                      onDelete={() => onDeleteReply(rep.id)}
                      theme={theme}
                    />
                  ))
                : null}
              {visibleReplies.map((rep) => (
                <HistoryReplyRow
                  key={rep.id}
                  reply={rep}
                  sending={sending}
                  onDelete={() => onDeleteReply(rep.id)}
                  theme={theme}
                />
              ))}
            </View>
          ) : null}

          <View nativeID={composerBoxId} style={[styles.composer, isSticky && styles.composerSticky]}>
            <KeySubmitView
              onKeyDown={(event) => {
                if (!shouldSendOnKey(event, enterBehavior)) {
                  return false;
                }

                if (!event.repeat && hasDraft && !busy && !sending) {
                  void submitImmediate();
                }

                return true;
              }}
            >
              <TextInput
                ref={inputRef}
                multiline
                value={draftText}
                onChangeText={onChangeDraftText}
                onFocus={() => {
                  if (blurTimerRef.current !== null) {
                    clearTimeout(blurTimerRef.current);
                    blurTimerRef.current = null;
                  }

                  isFocusedRef.current = true;
                  setFocused(true);
                  onMarkRead?.();
                  onSelect();
                  onActivateReply(annotation.id);
                  ensureComposerInView.ensure();
                }}
                onContentSizeChange={() => {
                  if (isFocusedRef.current && isSticky) {
                    ensureComposerInView.ensure();
                  }
                }}
                onBlur={() => {
                  isFocusedRef.current = false;
                  ensureComposerInView.cancel();

                  if (blurTimerRef.current !== null) {
                    clearTimeout(blurTimerRef.current);
                  }

                  // Brief grace window so clicking 立即发送/清空 inside the sticky box completes its press.
                  blurTimerRef.current = setTimeout(() => {
                    blurTimerRef.current = null;
                    setFocused(false);

                    if (activeReplyAnnotationId === annotation.id) {
                      onActivateReply(null);
                    }
                  }, 120);
                }}
                style={styles.input}
                placeholder={
                  enterBehavior === "send"
                    ? "输入意见，Enter 立即发送，Shift+Enter 换行…"
                    : "输入意见，Enter 换行，Ctrl/⌘+Enter 立即发送…"
                }
                placeholderTextColor={theme.colors.foregroundMuted}
              />
            </KeySubmitView>
            <View style={styles.composerFooter}>
              <Text style={styles.statusHint}>
                {hasDraft
                  ? savingDraft
                    ? "准备发送…"
                    : "已填写 · 将随全局一起发送"
                  : ""}
              </Text>
              <View style={styles.composerBtns}>
                {hasDraft ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy || sending}
                    onPress={() => {
                      onChangeDraftText("");
                    }}
                  >
                    <Text style={styles.mutedBtnText}>清空</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  disabled={busy || sending || !hasDraft}
                  style={[styles.primaryBtn, (busy || sending || !hasDraft) && styles.disabled]}
                  onPress={() => {
                    void submitImmediate();
                  }}
                >
                  <Icon name="Send" size={12} color={theme.colors.surface0} />
                  <Text style={styles.primaryBtnText}>立即发送</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </>
      )}
    </View>
  );
}

export function LineCommentCard({
  comment,
  hasUnreadUpdate = false,
  hasNewAgentReply = false,
  awaitingReply = false,
  draftText = "",
  savingDraft = false,
  sending,
  onMarkRead,
  onToggleResolved,
  onChangeDraftText,
  onSendFollowUpReply,
  onDeleteReply,
  onEdit,
  onDelete,
  onSendImmediate,
  theme,
}: {
  comment: LineComment;
  hasUnreadUpdate?: boolean | undefined;
  hasNewAgentReply?: boolean | undefined;
  awaitingReply?: boolean | undefined;
  draftText?: string | undefined;
  savingDraft?: boolean | undefined;
  sending: boolean;
  onMarkRead?: (() => void) | undefined;
  onToggleResolved: (resolved: boolean) => void;
  onChangeDraftText?: ((text: string) => void) | undefined;
  onSendFollowUpReply?: (() => Promise<void>) | undefined;
  onDeleteReply?: ((replyId: string) => Promise<void>) | undefined;
  onEdit: (body: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onSendImmediate: () => Promise<void>;
  theme: PluginTheme;
}): ReactElement {
  const fonts = useContext(FontSizesContext);
  const enterBehavior = useContext(EnterBehaviorContext);
  const scrollContainerId = useContext(ScrollContainerIdContext);
  const scrollContainerNode = useContext(ScrollContainerNodeContext);
  const [cardNode, setCardNode] = useState<unknown>(null);
  const [editBoxId] = useState(() => createUniqueKeyId("cr-edit-box"));
  const [replyBoxId] = useState(() => createUniqueKeyId("cr-reply-box"));
  const replyInputRef = useRef<NativeTextInput>(null);
  const cardAnchorId =
    scrollContainerId !== null ? `${scrollContainerId}__cmt:${comment.id}` : undefined;
  const ensureEditInView = useEnsureBoxInView(editBoxId);
  const ensureReplyInView = useEnsureBoxInView(replyBoxId);
  const [editing, setEditing] = useState(false);
  const [editFocused, setEditFocused] = useState(false);
  const [replyFocused, setReplyFocused] = useState(false);
  const [showEarlierReplies, setShowEarlierReplies] = useState(false);
  const [busyFollowUp, setBusyFollowUp] = useState(false);
  const [text, setText] = useState(comment.body);
  const isResolved = comment.resolved === true;
  const hasDraft = draftText.trim().length > 0;
  const showResolved = isResolved && !hasUnreadUpdate;
  const [collapsed, setCollapsed] = useState(isResolved && !hasUnreadUpdate && !hasDraft);
  const prevResolvedRef = useRef(isResolved);

  useVisibleDwell(
    cardAnchorId,
    scrollContainerId,
    hasUnreadUpdate,
    onMarkRead,
    900,
    cardNode,
    scrollContainerNode,
  );

  useEffect(() => {
    if (hasUnreadUpdate) {
      setCollapsed(false);
    }
  }, [hasUnreadUpdate]);

  useEffect(() => {
    const wasResolved = prevResolvedRef.current;

    prevResolvedRef.current = isResolved;

    if (wasResolved === isResolved) {
      return;
    }

    if (isResolved) {
      if (!hasUnreadUpdate && !hasDraft) {
        setCollapsed(true);
      }
    } else {
      setCollapsed(false);
    }
  }, [isResolved, hasUnreadUpdate, hasDraft]);

  const historyReplies = useMemo(
    () => (comment.replies ?? []).filter((rep) => !(rep.author === "user" && rep.status === "draft")),
    [comment.replies],
  );
  const { earlier: earlierReplies, visible: visibleReplies } = useMemo(
    () => splitThreadReplies(historyReplies),
    [historyReplies],
  );
  const collapsedPreview = useMemo(() => {
    const firstLine = comment.body
      .split("\n")
      .map((line) => line.replace(/^#+\s*/u, "").trim())
      .find((line) => line.length > 0);

    return firstLine ?? "";
  }, [comment.body]);

  async function submitFollowUp(): Promise<void> {
    if (!hasDraft || busyFollowUp || sending || onSendFollowUpReply === undefined) {
      return;
    }

    ensureReplyInView.cancel();
    replyInputRef.current?.blur();
    setReplyFocused(false);
    setBusyFollowUp(true);

    try {
      await onSendFollowUpReply();
    } finally {
      setBusyFollowUp(false);
    }
  }

  const styles = useMemo(
    () =>
      StyleSheet.create({
        card: {
          gap: collapsed ? 0 : 8,
          paddingHorizontal: 10,
          paddingVertical: collapsed ? 7 : 10,
          borderRadius: 8,
          borderWidth: 1,
          borderLeftWidth: 3,
          borderColor: hasUnreadUpdate
            ? theme.colors.statusSuccess
            : hasDraft
              ? (tintOf(processColor(theme.colors.statusWarning), 0.55) ?? theme.colors.border)
              : theme.colors.border,
          borderLeftColor: hasUnreadUpdate
            ? theme.colors.statusSuccess
            : showResolved
              ? theme.colors.statusSuccess
              : comment.status === "draft"
                ? theme.colors.statusWarning
                : theme.colors.statusWarning,
          backgroundColor: hasUnreadUpdate
            ? (tintOf(processColor(theme.colors.statusSuccess), 0.06) ?? theme.colors.surface1)
            : theme.colors.surface1,
          opacity: showResolved && collapsed ? 0.78 : 1,
        },
        head: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
        },
        headMain: {
          flex: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "center",
          flexWrap: collapsed ? "nowrap" : "wrap",
          gap: 6,
        },
        tag: {
          fontSize: fonts.small,
          fontWeight: "600",
          color: showResolved
            ? theme.colors.statusSuccess
            : comment.status === "draft"
              ? theme.colors.statusWarning
              : theme.colors.foregroundMuted,
        },
        range: { fontSize: fonts.small, color: theme.colors.foregroundMuted },
        updatedBadge: {
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 10,
          backgroundColor:
            tintOf(processColor(theme.colors.statusSuccess), 0.18) ?? theme.colors.surface0,
        },
        updatedBadgeText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.statusSuccess,
        },
        awaitingBadge: {
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 10,
          backgroundColor:
            tintOf(processColor(theme.colors.statusWarning), 0.2) ?? theme.colors.surface0,
        },
        awaitingBadgeText: {
          fontSize: fonts.small,
          fontWeight: "700",
          color: theme.colors.statusWarning,
        },
        collapsedPreview: {
          flex: 1,
          minWidth: 0,
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        actions: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
        resolveCheckBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 5,
          paddingVertical: 2,
          borderRadius: 4,
        },
        checkboxBox: {
          width: 14,
          height: 14,
          borderRadius: 3,
          borderWidth: 1.5,
          borderColor: theme.colors.foregroundMuted,
          backgroundColor: theme.colors.surface0,
          alignItems: "center",
          justifyContent: "center",
        },
        checkboxBoxChecked: {
          borderColor: theme.colors.statusSuccess,
          backgroundColor: theme.colors.statusSuccess,
        },
        actionText: { fontSize: fonts.small, color: theme.colors.foregroundMuted },
        sendText: { fontSize: fonts.small, fontWeight: "600", color: theme.colors.accent },
        repliesWrap: { gap: 6 },
        earlierToggle: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        earlierToggleText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
        input: {
          minHeight: 54,
          padding: 6,
          borderWidth: 1,
          borderRadius: 4,
          borderColor: theme.colors.accent,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface0,
          fontSize: fonts.commentText,
        },
        replyInput: {
          minHeight: 36,
          paddingHorizontal: 8,
          paddingVertical: 6,
          borderWidth: 1,
          borderRadius: 6,
          borderColor: replyFocused
            ? theme.colors.accent
            : hasDraft
              ? (tintOf(processColor(theme.colors.statusWarning), 0.6) ?? theme.colors.border)
              : theme.colors.border,
          backgroundColor: theme.colors.surface0,
          color: theme.colors.foreground,
          fontSize: fonts.commentText,
        },
        composerFooter: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
        },
        statusHint: {
          fontSize: fonts.small,
          color: hasDraft ? theme.colors.statusWarning : theme.colors.foregroundMuted,
        },
        btnRow: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 8 },
        saveBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 4,
          backgroundColor: theme.colors.accent,
        },
        saveText: { fontSize: fonts.small, fontWeight: "600", color: theme.colors.surface0 },
        disabled: { opacity: 0.45 },
      }),
    [theme, fonts, comment.status, collapsed, hasUnreadUpdate, showResolved, hasDraft, replyFocused],
  );

  return (
    <View ref={setCardNode} nativeID={cardAnchorId} style={styles.card}>
      <View style={styles.head}>
        <Pressable
          accessibilityRole="button"
          style={styles.headMain}
          onPress={() => {
            onMarkRead?.();

            if (collapsed) {
              setCollapsed(false);
            }
          }}
        >
          <Text style={styles.tag}>
            {comment.status === "draft"
              ? "行内意见 · 将随全局一起发"
              : showResolved
                ? "行内意见 · 已解决"
                : "行内意见 · 已发回原对话"}
          </Text>
          <Text style={styles.range}>
            {formatLineRange(comment.startLine, comment.endLine, comment.side)}
          </Text>
          {hasUnreadUpdate ? (
            <View style={styles.updatedBadge}>
              <Text style={styles.updatedBadgeText}>
                {hasNewAgentReply ? "AI 有新回复" : "AI 已更新"}
              </Text>
            </View>
          ) : null}
          {awaitingReply ? (
            <View style={styles.awaitingBadge}>
              <Text style={styles.awaitingBadgeText}>待回复</Text>
            </View>
          ) : null}
          {collapsed && collapsedPreview.length > 0 ? (
            <Text style={styles.collapsedPreview} numberOfLines={1}>
              {collapsedPreview}
            </Text>
          ) : null}
        </Pressable>
        {!editing ? (
          <View style={styles.actions}>
            {comment.status === "draft" ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={sending}
                  onPress={() => {
                    void onSendImmediate();
                  }}
                >
                  <Text style={styles.sendText}>立即发送</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={sending}
                  onPress={() => {
                    setText(comment.body);
                    setEditing(true);
                  }}
                >
                  <Text style={styles.actionText}>编辑</Text>
                </Pressable>
              </>
            ) : (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: showResolved }}
                style={styles.resolveCheckBtn}
                onPress={() => {
                  const nextResolved = !showResolved;

                  onMarkRead?.();
                  setCollapsed(nextResolved);
                  onToggleResolved(nextResolved);
                }}
              >
                <View style={[styles.checkboxBox, showResolved && styles.checkboxBoxChecked]}>
                  {showResolved ? (
                    <Icon name="Check" size={10} color={theme.colors.surface0} />
                  ) : null}
                </View>
                <Text
                  style={[
                    styles.actionText,
                    showResolved
                      ? { color: theme.colors.statusSuccess, fontWeight: "600" }
                      : null,
                  ]}
                >
                  已解决
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              disabled={sending}
              onPress={() => {
                void onDelete();
              }}
            >
              <Text style={styles.actionText}>删除</Text>
            </Pressable>
            {comment.status === "sent" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={collapsed ? "展开行内意见" : "折叠行内意见"}
                onPress={() => {
                  onMarkRead?.();
                  setCollapsed((now) => !now);
                }}
              >
                <Icon
                  name={collapsed ? "ChevronRight" : "ChevronDown"}
                  size={14}
                  color={theme.colors.foregroundMuted}
                />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {collapsed ? null : editing ? (
        <View nativeID={editBoxId} style={{ gap: 6 }}>
          <KeySubmitView
            onKeyDown={(event) => {
              if (!shouldSendOnKey(event, enterBehavior)) {
                return false;
              }

              const trimmed = text.trim();

              if (!event.repeat && trimmed.length > 0) {
                void onEdit(trimmed).then(() => {
                  setEditing(false);
                });
              }

              return true;
            }}
          >
            <TextInput
              multiline
              autoFocus
              value={text}
              onChangeText={setText}
              onFocus={() => {
                setEditFocused(true);
                ensureEditInView.ensure();
              }}
              onContentSizeChange={() => {
                if (editFocused) {
                  ensureEditInView.ensure();
                }
              }}
              onBlur={() => {
                setEditFocused(false);
                ensureEditInView.cancel();
              }}
              style={styles.input}
              placeholder={
                enterBehavior === "send"
                  ? "编辑意见，Enter 保存，Shift+Enter 换行…"
                  : "编辑意见，Enter 换行，Ctrl/⌘+Enter 保存…"
              }
              placeholderTextColor={theme.colors.foregroundMuted}
            />
          </KeySubmitView>
          <View style={styles.btnRow}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setEditing(false);
              }}
            >
              <Text style={styles.actionText}>取消</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={styles.saveBtn}
              disabled={text.trim().length === 0}
              onPress={() => {
                const trimmed = text.trim();

                if (trimmed.length > 0) {
                  void onEdit(trimmed).then(() => {
                    setEditing(false);
                  });
                }
              }}
            >
              <Text style={styles.saveText}>保存</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <>
          <Markdown>{comment.body}</Markdown>

          {historyReplies.length > 0 ? (
            <View style={styles.repliesWrap}>
              {earlierReplies.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.earlierToggle}
                  onPress={() => {
                    setShowEarlierReplies((open) => !open);
                  }}
                >
                  <Icon
                    name={showEarlierReplies ? "ChevronDown" : "ChevronRight"}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={styles.earlierToggleText}>
                    {showEarlierReplies
                      ? `收起更早的 ${String(earlierReplies.length)} 条历史对话`
                      : `展开更早的 ${String(earlierReplies.length)} 条历史对话`}
                  </Text>
                </Pressable>
              ) : null}
              {showEarlierReplies
                ? earlierReplies.map((rep) => (
                    <HistoryReplyRow
                      key={rep.id}
                      reply={rep}
                      sending={sending}
                      onDelete={() =>
                        onDeleteReply !== undefined ? onDeleteReply(rep.id) : Promise.resolve()
                      }
                      theme={theme}
                    />
                  ))
                : null}
              {visibleReplies.map((rep) => (
                <HistoryReplyRow
                  key={rep.id}
                  reply={rep}
                  sending={sending}
                  onDelete={() =>
                    onDeleteReply !== undefined ? onDeleteReply(rep.id) : Promise.resolve()
                  }
                  theme={theme}
                />
              ))}
            </View>
          ) : null}

          {comment.status === "sent" &&
          onChangeDraftText !== undefined &&
          onSendFollowUpReply !== undefined ? (
            <View nativeID={replyBoxId} style={{ gap: 6, paddingTop: 4 }}>
              <KeySubmitView
                onKeyDown={(event) => {
                  if (!shouldSendOnKey(event, enterBehavior)) {
                    return false;
                  }

                  if (!event.repeat && hasDraft && !busyFollowUp && !sending) {
                    void submitFollowUp();
                  }

                  return true;
                }}
              >
                <TextInput
                  ref={replyInputRef}
                  multiline
                  value={draftText}
                  onChangeText={onChangeDraftText}
                  onFocus={() => {
                    setReplyFocused(true);
                    onMarkRead?.();
                    ensureReplyInView.ensure();
                  }}
                  onContentSizeChange={() => {
                    if (replyFocused) {
                      ensureReplyInView.ensure();
                    }
                  }}
                  onBlur={() => {
                    setReplyFocused(false);
                    ensureReplyInView.cancel();
                  }}
                  style={styles.replyInput}
                  placeholder={
                    enterBehavior === "send"
                      ? "继续追问，Enter 立即发送，Shift+Enter 换行…"
                      : "继续追问，Enter 换行，Ctrl/⌘+Enter 立即发送…"
                  }
                  placeholderTextColor={theme.colors.foregroundMuted}
                />
              </KeySubmitView>
              <View style={styles.composerFooter}>
                <Text style={styles.statusHint}>
                  {hasDraft ? (savingDraft ? "准备发送…" : "已填写 · 将随全局一起发送") : ""}
                </Text>
                <View style={styles.btnRow}>
                  {hasDraft ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={busyFollowUp || sending}
                      onPress={() => {
                        onChangeDraftText("");
                      }}
                    >
                      <Text style={styles.actionText}>清空</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    disabled={busyFollowUp || sending || !hasDraft}
                    style={[
                      styles.saveBtn,
                      (busyFollowUp || sending || !hasDraft) && styles.disabled,
                    ]}
                    onPress={() => {
                      void submitFollowUp();
                    }}
                  >
                    <Icon name="Send" size={12} color={theme.colors.surface0} />
                    <Text style={styles.saveText}>立即发送</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}

export function InlineLineCommentComposer({
  path,
  side,
  line,
  sending,
  onSaveDraft,
  onSendImmediate,
  onCancel,
  theme,
}: {
  path: string;
  side: "new" | "old";
  line: number;
  sending: boolean;
  onSaveDraft: (body: string) => Promise<void>;
  onSendImmediate: (body: string) => Promise<void>;
  onCancel: () => void;
  theme: PluginTheme;
}): ReactElement {
  const fonts = useContext(FontSizesContext);
  const enterBehavior = useContext(EnterBehaviorContext);
  const [inlineBoxId] = useState(() => createUniqueKeyId("cr-inline-box"));
  const ensureInlineInView = useEnsureBoxInView(inlineBoxId);
  const [inlineFocused, setInlineFocused] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ensureInlineInView.ensure();
  }, [ensureInlineInView]);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        box: {
          gap: 6,
          padding: 10,
          marginVertical: 4,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.accent,
          backgroundColor: theme.colors.surface1,
        },
        label: { fontSize: fonts.small, fontWeight: "600", color: theme.colors.foregroundMuted },
        input: {
          minHeight: 54,
          padding: 8,
          borderWidth: 1,
          borderRadius: 6,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          color: theme.colors.foreground,
          fontSize: fonts.commentText,
        },
        btns: {
          flexDirection: "row",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
        },
        cancelText: {
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
          paddingHorizontal: 6,
        },
        secondaryBtn: {
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        secondaryText: { fontSize: fonts.small, fontWeight: "600", color: theme.colors.foreground },
        primaryBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 5,
          backgroundColor: theme.colors.accent,
        },
        primaryText: { fontSize: fonts.small, fontWeight: "600", color: theme.colors.surface0 },
        disabled: { opacity: 0.5 },
      }),
    [theme, fonts],
  );

  return (
    <View nativeID={inlineBoxId} style={styles.box}>
      <Text style={styles.label}>
        在 {path} ({formatLineRange(line, line, side)}) 添加行内意见
      </Text>
      <KeySubmitView
        onKeyDown={(event) => {
          if (!shouldSendOnKey(event, enterBehavior)) {
            return false;
          }

          const trimmed = body.trim();

          if (!event.repeat && trimmed.length > 0 && !busy && !sending) {
            setBusy(true);
            void onSendImmediate(trimmed).finally(() => {
              setBusy(false);
            });
          }

          return true;
        }}
      >
        <TextInput
          multiline
          autoFocus
          value={body}
          onChangeText={setBody}
          onFocus={() => {
            setInlineFocused(true);
            ensureInlineInView.ensure();
          }}
          onContentSizeChange={() => {
            if (inlineFocused) {
              ensureInlineInView.ensure();
            }
          }}
          onBlur={() => {
            setInlineFocused(false);
            ensureInlineInView.cancel();
          }}
          style={styles.input}
          placeholder={
            enterBehavior === "send"
              ? "写下修改意见，Enter 立即发送，Shift+Enter 换行…"
              : "写下修改意见，Enter 换行，Ctrl/⌘+Enter 立即发送…"
          }
          placeholderTextColor={theme.colors.foregroundMuted}
        />
      </KeySubmitView>
      <View style={styles.btns}>
        <Pressable accessibilityRole="button" onPress={onCancel}>
          <Text style={styles.cancelText}>取消</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy || body.trim().length === 0}
          style={[styles.secondaryBtn, (busy || body.trim().length === 0) && styles.disabled]}
          onPress={() => {
            const trimmed = body.trim();

            if (trimmed.length === 0) {
              return;
            }

            setBusy(true);
            void onSaveDraft(trimmed).finally(() => {
              setBusy(false);
            });
          }}
        >
          <Text style={styles.secondaryText}>保留（随全局发）</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy || sending || body.trim().length === 0}
          style={[
            styles.primaryBtn,
            (busy || sending || body.trim().length === 0) && styles.disabled,
          ]}
          onPress={() => {
            const trimmed = body.trim();

            if (trimmed.length === 0) {
              return;
            }

            setBusy(true);
            void onSendImmediate(trimmed).finally(() => {
              setBusy(false);
            });
          }}
        >
          <Icon name="Send" size={12} color={theme.colors.surface0} />
          <Text style={styles.primaryText}>立即发送</Text>
        </Pressable>
      </View>
    </View>
  );
}
