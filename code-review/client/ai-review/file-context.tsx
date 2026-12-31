import type { PluginTheme, RpcInput, RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useContext, useState, type ReactElement } from "react";
import { Pressable, Text, View } from "react-native";

import { aiReviewFileLinesRpc } from "../../shared/ai-review";
import { DiffLine } from "../diff-line";
import { useStyles } from "../diff-styles";
import { FontSizesContext } from "../fonts";
import type { ContextGap, NumberedLine } from "../lines";
import { sides } from "../side-by-side";
import { reviewSectionKey } from "./review-queries";

export type FileLinesSource = Omit<RpcInput<typeof aiReviewFileLinesRpc>, "startLine" | "limit">;
type FileLine = Extract<RpcOutput<typeof aiReviewFileLinesRpc>, { status: "read" }>["lines"][number];

const contextPageSize = 20;
const filePageSize = 200;
const noRanges = [] as const;

function FileCodeLines({
  lines,
  path,
  side,
  oldOffset,
  split,
  theme,
}: {
  lines: readonly FileLine[];
  path: string;
  side: "new" | "old";
  oldOffset?: number | undefined;
  split?: boolean | undefined;
  theme: PluginTheme;
}): ReactElement {
  const styles = useStyles(theme);

  return (
    <View>
      {lines.map(({ number, text, runs, newline }) => {
        const line: NumberedLine = {
          text,
          runs,
          newline,
          kind: "context",
          oldNumber:
            side === "old" ? number : oldOffset === undefined ? undefined : number + oldOffset,
          newNumber: side === "new" ? number : undefined,
        };
        const cell = (column: "new" | "old" | undefined) => (
          <DiffLine
            id={`air-context:${path}:${column ?? "inline"}:${String(number)}`}
            line={line}
            side={column}
            selected={false}
            selectable
            changes={noRanges}
            found={noRanges}
            pointer={undefined}
            onComment={undefined}
            styles={styles}
            githubStyle
          />
        );

        return (
          <View key={number}>
            {split === true ? (
              <View style={styles.line}>
                {sides.map((column) => (
                  <View key={column} style={[styles.half, styles[column]]}>
                    {(column === "old" ? line.oldNumber : line.newNumber) === undefined ? (
                      <View style={styles.filler} />
                    ) : (
                      cell(column)
                    )}
                  </View>
                ))}
              </View>
            ) : (
              cell(oldOffset === undefined ? side : undefined)
            )}
          </View>
        );
      })}
    </View>
  );
}

export function FileContextButton({
  label,
  onPress,
  theme,
  icon,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  theme: PluginTheme;
  icon?: "ChevronUp" | "ChevronDown" | "FileText" | "ArrowLeft";
  disabled?: boolean;
}): ReactElement {
  const fonts = useContext(FontSizesContext);

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={(event) => {
        event.stopPropagation?.();
        onPress();
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingVertical: 4,
        opacity: disabled ? 0.55 : 1,
      }}
    >
      {icon !== undefined ? <Icon name={icon} size={12} color={theme.colors.accent} /> : null}
      <Text style={{ color: theme.colors.accent, fontSize: fonts.small, fontWeight: "600" }}>
        {label}
      </Text>
    </Pressable>
  );
}

export function FileContextGap({
  gap,
  source,
  split,
  railWidth,
  theme,
}: {
  gap: ContextGap;
  source: FileLinesSource;
  split: boolean;
  railWidth: number;
  theme: PluginTheme;
}): ReactElement | null {
  const fonts = useContext(FontSizesContext);
  const readLines = useRpc(aiReviewFileLinesRpc);
  const [top, setTop] = useState<FileLine[]>([]);
  const [bottom, setBottom] = useState<FileLine[]>([]);
  const [total, setTotal] = useState<number>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const start = gap.start + top.length;
  const knownEnd = gap.end ?? total;
  const end = knownEnd === undefined ? undefined : knownEnd - bottom.length;
  const limit = end === undefined ? contextPageSize : Math.min(contextPageSize, end - start + 1);
  const hasHiddenLines = limit > 0;
  const hasExpandedLines = top.length + bottom.length > 0;

  async function expand(from: "top" | "bottom") {
    if (loading || !hasHiddenLines) {
      return;
    }

    setLoading(true);
    setError(undefined);

    try {
      const startLine = from === "bottom" && end !== undefined ? end - limit + 1 : start;
      const result = await readLines({ ...source, startLine, limit });

      if (result.status === "unavailable") {
        setError(result.reason);

        return;
      }

      setTotal(result.totalLines);

      if (from === "top") {
        setTop((previous) => [...previous, ...result.lines]);
      } else {
        setBottom((previous) => [...result.lines, ...previous]);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }

  if (!hasHiddenLines && !hasExpandedLines) {
    return null;
  }

  const oldOffset = gap.oldStart === undefined ? undefined : gap.oldStart - gap.start;
  const lineLabel = end === undefined ? "更多行" : `${String(limit)} 行`;

  return (
    <View>
      <View style={{ marginRight: railWidth }}>
        <FileCodeLines
          lines={top}
          path={source.path}
          side="new"
          oldOffset={oldOffset}
          split={split}
          theme={theme}
        />
      </View>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: 14,
          paddingHorizontal: 12,
          backgroundColor: theme.colors.surface1,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        {gap.hasPreviousHunk && hasHiddenLines ? (
          <FileContextButton
            label={`向下展开 ${lineLabel}`}
            icon="ChevronDown"
            disabled={loading}
            onPress={() => {
              void expand("top");
            }}
            theme={theme}
          />
        ) : null}
        {gap.hasNextHunk && hasHiddenLines ? (
          <FileContextButton
            label={`向上展开 ${lineLabel}`}
            icon="ChevronUp"
            disabled={loading}
            onPress={() => {
              void expand("bottom");
            }}
            theme={theme}
          />
        ) : null}
        {hasExpandedLines ? (
          <FileContextButton
            label="收起上下文"
            disabled={loading}
            onPress={() => {
              setTop([]);
              setBottom([]);
              setError(undefined);
            }}
            theme={theme}
          />
        ) : null}
        {loading ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: fonts.small }}>
            加载中…
          </Text>
        ) : null}
        {error !== undefined ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: fonts.small }}>{error}</Text>
        ) : null}
      </View>
      <View style={{ marginRight: railWidth }}>
        <FileCodeLines
          lines={bottom}
          path={source.path}
          side="new"
          oldOffset={oldOffset}
          split={split}
          theme={theme}
        />
      </View>
    </View>
  );
}

export function FullFileView({
  source,
  onClose,
  theme,
}: {
  source: FileLinesSource;
  onClose: () => void;
  theme: PluginTheme;
}): ReactElement {
  const fonts = useContext(FontSizesContext);
  const [page, setPage] = useState(0);
  const read = useRpc(aiReviewFileLinesRpc);
  const start = page * filePageSize + 1;
  const query = useQuery({
    queryKey: [
      "ai-code-review",
      "file-lines",
      source.workspaceDirectory,
      ...reviewSectionKey(source.section, source.gitOverride),
      source.path,
      source.commitHash,
      source.version,
      source.hideWhitespace,
      page,
    ],
    queryFn: () => read({ ...source, startLine: start, limit: filePageSize }),
    gcTime: 30_000,
    staleTime: Infinity,
    retry: false,
  });
  const result = query.data?.status === "read" ? query.data : undefined;
  const end = result === undefined ? 0 : start + result.lines.length - 1;
  const label =
    result === undefined
      ? query.isPending
        ? "正在加载全文…"
        : query.data?.status === "unavailable"
          ? query.data.reason
          : (query.error?.message ?? "无法加载全文")
      : result.totalLines === 0
        ? "空文件"
        : `${result.side === "old" ? "旧版本 · " : ""}第 ${String(start)}–${String(end)} 行 / 共 ${String(result.totalLines)} 行`;

  return (
    <View>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: 14,
          paddingHorizontal: 12,
          borderTopWidth: 1,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <FileContextButton label="返回 Diff" icon="ArrowLeft" onPress={onClose} theme={theme} />
        <Text style={{ flex: 1, minWidth: 100, color: theme.colors.foregroundMuted, fontSize: fonts.small }}>
          {label}
        </Text>
        {page > 0 ? (
          <FileContextButton
            label="上一页"
            onPress={() => {
              setPage((current) => current - 1);
            }}
            theme={theme}
          />
        ) : null}
        {result !== undefined && end < result.totalLines ? (
          <FileContextButton
            label="下一页"
            onPress={() => {
              setPage((current) => current + 1);
            }}
            theme={theme}
          />
        ) : null}
      </View>
      {result !== undefined ? (
        <FileCodeLines lines={result.lines} path={source.path} side={result.side} theme={theme} />
      ) : null}
    </View>
  );
}
