import type {
  PluginClientContext,
  PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { useAgent } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View, processColor } from "react-native";
import { z } from "zod";

import { tintOf } from "../tints";
import {
  parseReviewAssistantMessage,
  parseReviewFeedbackMessage,
  summarizeReviewToolCall,
} from "./review-helpers";

const feedbackSchema = z.object({
  title: z.string(),
  summary: z.string(),
  preview: z.string(),
  fullText: z.string(),
});

const assistantReplySchema = z.object({
  summary: z.string(),
  fullText: z.string(),
  phase: z.enum(["streaming", "complete"]),
});

const toolCallSchema = z.object({
  tool: z.enum(["publish", "update", "clear"]),
  label: z.string(),
  summary: z.string(),
  status: z.enum(["running", "completed", "failed", "canceled"]),
  detail: z.string(),
});

type FeedbackData = z.output<typeof feedbackSchema>;
type AssistantReplyData = z.output<typeof assistantReplySchema>;
type ToolCallData = z.output<typeof toolCallSchema>;

function makeFeedbackRenderer(onOpenPanel: (workspaceId: string) => void) {
  return function ReviewFeedbackTimelineRow({
    agentId,
    item,
    theme,
  }: PluginTimelineItemProps<FeedbackData>): ReactElement {
    const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
    const [expanded, setExpanded] = useState(false);
    const small = theme.fontSize?.sm ?? 12;

    const styles = useMemo(
      () =>
        StyleSheet.create({
          card: {
            borderRadius: 8,
            borderWidth: 1,
            borderColor: tintOf(processColor(theme.colors.accent), 0.32) ?? theme.colors.border,
            backgroundColor:
              tintOf(processColor(theme.colors.accent), 0.06) ?? theme.colors.surface1,
            overflow: "hidden",
          },
          header: {
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 7,
          },
          headerMain: {
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          },
          tag: {
            fontSize: small,
            fontWeight: "600",
            color: theme.colors.accent,
            flexShrink: 0,
          },
          summary: {
            flex: 1,
            minWidth: 0,
            fontSize: small,
            color: theme.colors.foreground,
          },
          openBtn: {
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 7,
            paddingVertical: 3,
            borderRadius: 5,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            flexShrink: 0,
          },
          openBtnText: {
            fontSize: small,
            fontWeight: "600",
            color: theme.colors.foreground,
          },
          body: {
            paddingHorizontal: 12,
            paddingBottom: 10,
            paddingTop: 4,
            borderTopWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          },
        }),
      [theme, small],
    );

    const headline =
      item.data.preview.length > 0
        ? `${item.data.summary} · ${item.data.preview}`
        : item.data.title.length > 0
          ? `${item.data.title} · ${item.data.summary}`
          : item.data.summary;

    return (
      <View style={styles.card}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            style={styles.headerMain}
            onPress={() => {
              setExpanded((open) => !open);
            }}
          >
            <Icon
              name={expanded ? "ChevronDown" : "ChevronRight"}
              size={13}
              color={theme.colors.foregroundMuted}
            />
            <Icon name="MessageSquare" size={13} color={theme.colors.accent} />
            <Text style={styles.tag}>Code Review 反馈</Text>
            <Text style={styles.summary} numberOfLines={1}>
              {headline}
            </Text>
          </Pressable>
          {workspaceId !== null && workspaceId.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              style={styles.openBtn}
              onPress={() => {
                onOpenPanel(workspaceId);
              }}
            >
              <Text style={styles.openBtnText}>打开面板</Text>
            </Pressable>
          ) : null}
        </View>
        {expanded ? (
          <View style={styles.body}>
            <Markdown>{item.data.fullText}</Markdown>
          </View>
        ) : null}
      </View>
    );
  };
}

function makeAssistantReplyRenderer(onOpenPanel: (workspaceId: string) => void) {
  return function ReviewAssistantReplyTimelineRow({
    agentId,
    item,
    theme,
  }: PluginTimelineItemProps<AssistantReplyData>): ReactElement {
    const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
    const [expanded, setExpanded] = useState(false);
    const small = theme.fontSize?.sm ?? 12;
    const isStreaming = item.data.phase === "streaming";

    const styles = useMemo(
      () =>
        StyleSheet.create({
          card: {
            borderRadius: 8,
            borderWidth: 1,
            borderColor:
              tintOf(processColor(theme.colors.statusSuccess), 0.35) ?? theme.colors.border,
            backgroundColor:
              tintOf(processColor(theme.colors.statusSuccess), 0.06) ?? theme.colors.surface1,
            overflow: "hidden",
          },
          header: {
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 7,
          },
          headerMain: {
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          },
          tag: {
            fontSize: small,
            fontWeight: "600",
            color: isStreaming ? theme.colors.accent : theme.colors.statusSuccess,
            flexShrink: 0,
          },
          summary: {
            flex: 1,
            minWidth: 0,
            fontSize: small,
            color: theme.colors.foreground,
          },
          openBtn: {
            paddingHorizontal: 7,
            paddingVertical: 3,
            borderRadius: 5,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            flexShrink: 0,
          },
          openBtnText: {
            fontSize: small,
            fontWeight: "600",
            color: theme.colors.accent,
          },
          body: {
            paddingHorizontal: 12,
            paddingBottom: 10,
            paddingTop: 4,
            borderTopWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          },
        }),
      [theme, small, isStreaming],
    );

    return (
      <View style={styles.card}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            style={styles.headerMain}
            onPress={() => {
              setExpanded((open) => !open);
            }}
          >
            <Icon
              name={expanded ? "ChevronDown" : "ChevronRight"}
              size={13}
              color={theme.colors.foregroundMuted}
            />
            <Icon
              name={isStreaming ? "GitCompareArrows" : "Check"}
              size={13}
              color={isStreaming ? theme.colors.accent : theme.colors.statusSuccess}
            />
            <Text style={styles.tag}>{isStreaming ? "Code Review 回复中" : "Code Review 回复"}</Text>
            <Text style={styles.summary} numberOfLines={1}>
              {item.data.summary}
            </Text>
          </Pressable>
          {workspaceId !== null && workspaceId.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              style={styles.openBtn}
              onPress={() => {
                onOpenPanel(workspaceId);
              }}
            >
              <Text style={styles.openBtnText}>打开面板</Text>
            </Pressable>
          ) : null}
        </View>
        {expanded ? (
          <View style={styles.body}>
            <Markdown>{item.data.fullText}</Markdown>
          </View>
        ) : null}
      </View>
    );
  };
}

function makeToolCallRenderer(onOpenPanel: (workspaceId: string) => void) {
  return function ReviewToolCallTimelineRow({
    agentId,
    item,
    theme,
  }: PluginTimelineItemProps<ToolCallData>): ReactElement {
    const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
    const [expanded, setExpanded] = useState(false);
    const small = theme.fontSize?.sm ?? 12;

    const statusColor =
      item.data.status === "failed"
        ? theme.colors.statusDanger
        : item.data.status === "completed"
          ? theme.colors.statusSuccess
          : theme.colors.accent;
    const statusIcon =
      item.data.status === "failed"
        ? "AlertCircle"
        : item.data.status === "completed"
          ? "Check"
          : "GitCompareArrows";

    const styles = useMemo(
      () =>
        StyleSheet.create({
          card: {
            borderRadius: 7,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            overflow: "hidden",
          },
          header: {
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 6,
          },
          headerMain: {
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          },
          label: {
            fontSize: small,
            fontWeight: "600",
            color: theme.colors.foreground,
            flexShrink: 0,
          },
          summary: {
            flex: 1,
            minWidth: 0,
            fontSize: small,
            color: theme.colors.foregroundMuted,
          },
          openBtn: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: 5,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            flexShrink: 0,
          },
          openBtnText: {
            fontSize: small,
            color: theme.colors.accent,
            fontWeight: "600",
          },
          body: {
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderTopWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          },
          detailText: {
            fontSize: small,
            color: theme.colors.foregroundMuted,
          },
        }),
      [theme, small],
    );

    return (
      <View style={styles.card}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            style={styles.headerMain}
            onPress={() => {
              if (item.data.detail.length > 0) {
                setExpanded((open) => !open);
              }
            }}
          >
            {item.data.detail.length > 0 ? (
              <Icon
                name={expanded ? "ChevronDown" : "ChevronRight"}
                size={13}
                color={theme.colors.foregroundMuted}
              />
            ) : null}
            <Icon name={statusIcon} size={13} color={statusColor} />
            <Text style={styles.label}>{item.data.label}</Text>
            {item.data.summary.length > 0 ? (
              <Text style={styles.summary} numberOfLines={1}>
                {item.data.summary}
              </Text>
            ) : null}
          </Pressable>
          {workspaceId !== null && workspaceId.length > 0 && item.data.tool !== "clear" ? (
            <Pressable
              accessibilityRole="button"
              style={styles.openBtn}
              onPress={() => {
                onOpenPanel(workspaceId);
              }}
            >
              <Text style={styles.openBtnText}>查看面板</Text>
            </Pressable>
          ) : null}
        </View>
        {expanded && item.data.detail.length > 0 ? (
          <View style={styles.body}>
            <Text style={styles.detailText}>{item.data.detail}</Text>
          </View>
        ) : null}
      </View>
    );
  };
}

export function registerReviewTimeline(
  client: PluginClientContext,
  onOpenPanel: (workspaceId: string) => void,
): (() => void)[] {
  if (
    typeof client.addTimelineTransformer !== "function" ||
    typeof client.addTimelineRenderer !== "function"
  ) {
    return [];
  }

  const cleanups: (() => void)[] = [];

  cleanups.push(
    client.addTimelineRenderer({
      kind: "code-review-feedback",
      version: 1,
      schema: feedbackSchema,
      Component: makeFeedbackRenderer(onOpenPanel),
    }),
  );

  cleanups.push(
    client.addTimelineTransformer({
      id: "code-review-feedback-fold",
      query: { itemType: "user_message" },
      transform({ item }) {
        const parsed = parseReviewFeedbackMessage(item.text);

        if (parsed === null) {
          return undefined;
        }

        return {
          items: [
            {
              type: "plugin",
              kind: "code-review-feedback",
              version: 1,
              data: {
                title: parsed.title,
                summary: parsed.summary,
                preview: parsed.preview,
                fullText: parsed.fullText,
              },
            },
          ],
        };
      },
    }),
  );

  cleanups.push(
    client.addTimelineRenderer({
      kind: "code-review-reply",
      version: 1,
      schema: assistantReplySchema,
      Component: makeAssistantReplyRenderer(onOpenPanel),
    }),
  );

  cleanups.push(
    client.addTimelineTransformer({
      id: "code-review-reply-fold",
      query: { itemType: "assistant_message" },
      transform({ item, phase }) {
        const parsed = parseReviewAssistantMessage(item.text, phase);

        if (parsed === null) {
          return undefined;
        }

        return {
          items: [
            {
              type: "plugin",
              kind: "code-review-reply",
              version: 1,
              data: {
                summary: parsed.summary,
                fullText: parsed.fullText,
                phase: parsed.phase,
              },
            },
          ],
        };
      },
    }),
  );

  cleanups.push(
    client.addTimelineRenderer({
      kind: "code-review-tool",
      version: 1,
      schema: toolCallSchema,
      Component: makeToolCallRenderer(onOpenPanel),
    }),
  );

  cleanups.push(
    client.addTimelineTransformer({
      id: "code-review-tool-fold",
      query: { itemType: "tool_call" },
      transform({ item }) {
        const summarized = summarizeReviewToolCall({
          name: item.name,
          mcpTool: item.mcp?.tool,
          status: item.status,
          detail: item.detail,
        });

        if (summarized === null) {
          return undefined;
        }

        return {
          items: [
            {
              type: "plugin",
              kind: "code-review-tool",
              version: 1,
              data: {
                tool: summarized.tool,
                label: summarized.label,
                summary: summarized.summary,
                status: summarized.status,
                detail: summarized.detail,
              },
            },
          ],
        };
      },
    }),
  );

  return cleanups;
}
