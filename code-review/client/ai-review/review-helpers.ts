import type { RpcOutput } from "@getpaseo/plugin";

import type {
  AiReviewDocument,
  AnnotationCategory,
  DiffSource,
  LineComment,
  ReviewAnnotation,
  ReviewSection,
  ThreadReply,
} from "../../shared/ai-review";
import type { diffRpc } from "../../shared/diff";
import type { EnterBehavior } from "../../shared/settings";

type Diff = RpcOutput<typeof diffRpc>;
type Hunk = Diff["hunks"][number];

export interface DraftItem {
  kind: "annotation-reply" | "line-comment";
  id: string;
  sectionId: string;
  sectionLabel: string;
  sectionDirectory: string;
  path: string;
  side: "new" | "old";
  startLine?: number | undefined;
  endLine?: number | undefined;
  annotationId?: string | undefined;
  annotationTitle?: string | undefined;
  annotationExcerpt?: string | undefined;
  body: string;
  createdAt: number;
}

export interface HunkSpan {
  index: number;
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
}

export interface FileAnnotationLayout {
  fileLevel: ReviewAnnotation[];
  byHunk: Map<number, { annotations: ReviewAnnotation[]; lineComments: LineComment[] }>;
  byLine: Map<string, { annotations: ReviewAnnotation[]; lineComments: LineComment[] }>;
  unmatchedAnnotations: ReviewAnnotation[];
  unmatchedComments: LineComment[];
}

export function lineAnchorKey(side: "new" | "old", line: number): string {
  return `${side}:${String(line)}`;
}

export function formatLineRange(
  startLine?: number | undefined,
  endLine?: number | undefined,
  side?: "new" | "old" | undefined,
): string {
  const prefix = side === "old" ? "旧 " : "";

  if (startLine === undefined) {
    return "整文件";
  }

  if (endLine === undefined || endLine <= startLine) {
    return `${prefix}L${String(startLine)}`;
  }

  return `${prefix}L${String(startLine)}–L${String(endLine)}`;
}

export function categoryMeta(category: AnnotationCategory): {
  label: string;
  tone: "accent" | "success" | "warning" | "danger" | "muted";
} {
  switch (category) {
    case "explanation":
      return { label: "解释", tone: "accent" };
    case "design":
      return { label: "设计思路", tone: "success" };
    case "risk":
      return { label: "风险提示", tone: "danger" };
    case "question":
      return { label: "待确认", tone: "warning" };
    case "todo":
      return { label: "待办", tone: "muted" };
  }
}

export function sourceBadgeLabel(source: DiffSource): string {
  switch (source.kind) {
    case "working":
      return "工作区改动";
    case "staged":
      return "暂存区";
    case "unstaged":
      return "未暂存";
    case "commit":
      return `commit ${source.commit.slice(0, 8)}`;
    case "range":
      return `${source.from}..${source.to ?? "HEAD"}`;
    case "patch":
      return "Patch 片段";
  }
}

export function hunkSpansOf(hunks: readonly Hunk[]): HunkSpan[] {
  return hunks.map((hunk, index) => {
    let oldCount = 0;
    let newCount = 0;

    for (const line of hunk.lines) {
      if (line.kind !== "added") {
        oldCount += 1;
      }

      if (line.kind !== "removed") {
        newCount += 1;
      }
    }

    return {
      index,
      oldStart: hunk.oldStart,
      oldEnd: oldCount > 0 ? hunk.oldStart + oldCount - 1 : hunk.oldStart,
      newStart: hunk.newStart,
      newEnd: newCount > 0 ? hunk.newStart + newCount - 1 : hunk.newStart,
    };
  });
}

function findMatchingHunkIndex(
  spans: readonly HunkSpan[],
  side: "new" | "old",
  startLine: number,
  endLine: number,
): number {
  for (const span of spans) {
    const s = side === "old" ? span.oldStart : span.newStart;
    const e = side === "old" ? span.oldEnd : span.newEnd;

    if (startLine <= e && endLine >= s) {
      return span.index;
    }
  }

  return -1;
}

function clampAnchorLine(span: HunkSpan, side: "new" | "old", endLine: number): number {
  const s = side === "old" ? span.oldStart : span.newStart;
  const e = side === "old" ? span.oldEnd : span.newEnd;

  return Math.max(s, Math.min(e, endLine));
}

export function matchAnnotationsToHunks(
  annotations: readonly ReviewAnnotation[],
  lineComments: readonly LineComment[],
  hunks: readonly Hunk[],
): FileAnnotationLayout {
  const spans = hunkSpansOf(hunks);
  const fileLevel: ReviewAnnotation[] = [];
  const byHunk = new Map<number, { annotations: ReviewAnnotation[]; lineComments: LineComment[] }>();
  const byLine = new Map<string, { annotations: ReviewAnnotation[]; lineComments: LineComment[] }>();
  const unmatchedAnnotations: ReviewAnnotation[] = [];
  const unmatchedComments: LineComment[] = [];

  const ensureHunk = (idx: number) => {
    let bucket = byHunk.get(idx);

    if (bucket === undefined) {
      bucket = { annotations: [], lineComments: [] };
      byHunk.set(idx, bucket);
    }

    return bucket;
  };

  const ensureLine = (key: string) => {
    let bucket = byLine.get(key);

    if (bucket === undefined) {
      bucket = { annotations: [], lineComments: [] };
      byLine.set(key, bucket);
    }

    return bucket;
  };

  const sortedAnns = [...annotations].toSorted((a, b) => {
    const aOrder = a.order ?? Number.MAX_SAFE_INTEGER;
    const bOrder = b.order ?? Number.MAX_SAFE_INTEGER;

    if (aOrder !== bOrder) {
      return aOrder - bOrder;
    }

    return (a.startLine ?? 0) - (b.startLine ?? 0) || a.createdAt - b.createdAt;
  });

  for (const ann of sortedAnns) {
    if (ann.startLine === undefined) {
      fileLevel.push(ann);
      continue;
    }

    const end = ann.endLine ?? ann.startLine;
    const hunkIdx = findMatchingHunkIndex(spans, ann.side, ann.startLine, end);
    const span = hunkIdx === -1 ? undefined : spans[hunkIdx];

    if (span === undefined) {
      unmatchedAnnotations.push(ann);
      continue;
    }

    ensureHunk(hunkIdx).annotations.push(ann);
    const anchor = clampAnchorLine(span, ann.side, end);

    ensureLine(lineAnchorKey(ann.side, anchor)).annotations.push(ann);
  }

  for (const cmt of lineComments) {
    const hunkIdx = findMatchingHunkIndex(spans, cmt.side, cmt.startLine, cmt.endLine);
    const span = hunkIdx === -1 ? undefined : spans[hunkIdx];

    if (span === undefined) {
      unmatchedComments.push(cmt);
      continue;
    }

    ensureHunk(hunkIdx).lineComments.push(cmt);
    const anchor = clampAnchorLine(span, cmt.side, cmt.endLine);

    ensureLine(lineAnchorKey(cmt.side, anchor)).lineComments.push(cmt);
  }

  return {
    fileLevel,
    byHunk,
    byLine,
    unmatchedAnnotations,
    unmatchedComments,
  };
}

export function isLineInAnnotation(
  ann: ReviewAnnotation,
  side: "new" | "old",
  lineNumber: number | undefined,
): boolean {
  if (lineNumber === undefined || ann.startLine === undefined || ann.side !== side) {
    return false;
  }

  const end = ann.endLine ?? ann.startLine;

  return lineNumber >= ann.startLine && lineNumber <= end;
}

export function sortedWalkthroughAnnotations(review: AiReviewDocument): ReviewAnnotation[] {
  const sectionOrder = new Map(review.sections.map((sec, idx) => [sec.id, idx] as const));

  return [...review.annotations].toSorted((a, b) => {
    const ao = a.order ?? Number.MAX_SAFE_INTEGER;
    const bo = b.order ?? Number.MAX_SAFE_INTEGER;

    if (ao !== bo) {
      return ao - bo;
    }

    const as = sectionOrder.get(a.sectionId) ?? Number.MAX_SAFE_INTEGER;
    const bs = sectionOrder.get(b.sectionId) ?? Number.MAX_SAFE_INTEGER;

    if (as !== bs) {
      return as - bs;
    }

    if (a.path !== b.path) {
      return a.path < b.path ? -1 : 1;
    }

    return (a.startLine ?? 0) - (b.startLine ?? 0);
  });
}

function firstLineExcerpt(body: string, maxLen = 120): string {
  const line = body
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);

  if (line === undefined) {
    return "";
  }

  return line.length > maxLen ? `${line.slice(0, maxLen)}…` : line;
}

export function draftItemsOf(review: AiReviewDocument): DraftItem[] {
  const sectionsById = new Map(review.sections.map((sec) => [sec.id, sec] as const));
  const items: DraftItem[] = [];

  for (const ann of review.annotations) {
    const section = sectionsById.get(ann.sectionId);

    for (const rep of ann.replies) {
      if (rep.author === "user" && rep.status === "draft") {
        items.push({
          kind: "annotation-reply",
          id: rep.id,
          sectionId: ann.sectionId,
          sectionLabel: section?.label ?? ann.sectionId,
          sectionDirectory: section?.directory ?? ".",
          path: ann.path,
          side: ann.side,
          startLine: ann.startLine,
          endLine: ann.endLine,
          annotationId: ann.id,
          annotationTitle: ann.title,
          annotationExcerpt: firstLineExcerpt(ann.body),
          body: rep.body,
          createdAt: rep.createdAt,
        });
      }
    }
  }

  for (const cmt of review.lineComments) {
    if (cmt.status === "draft") {
      const section = sectionsById.get(cmt.sectionId);

      items.push({
        kind: "line-comment",
        id: cmt.id,
        sectionId: cmt.sectionId,
        sectionLabel: section?.label ?? cmt.sectionId,
        sectionDirectory: section?.directory ?? ".",
        path: cmt.path,
        side: cmt.side,
        startLine: cmt.startLine,
        endLine: cmt.endLine,
        body: cmt.body,
        createdAt: cmt.createdAt,
      });
    }
  }

  return items.toSorted((a, b) => a.createdAt - b.createdAt);
}

export function formatReviewFeedbackPrompt(
  review: AiReviewDocument,
  items: readonly DraftItem[],
  generalNote?: string,
): string {
  const trimmedNote = generalNote?.trim();
  const hasGlobal = trimmedNote !== undefined && trimmedNote.length > 0;
  const summaryParts: string[] = [];

  if (hasGlobal) {
    summaryParts.push("全局意见");
  }

  if (items.length > 0) {
    summaryParts.push(`${String(items.length)} 条局部意见`);
  }

  const metaText = summaryParts.length > 0 ? `${summaryParts.join(" + ")}，` : "";
  const lines: string[] = [
    `[Code Review] 「${review.title}」（${metaText}reviewId: \`${review.id}\`）`,
  ];

  if (hasGlobal) {
    lines.push("", "### 全局意见", trimmedNote);
  }

  const bySection = new Map<string, DraftItem[]>();

  for (const item of items) {
    const list = bySection.get(item.sectionId) ?? [];

    list.push(item);
    bySection.set(item.sectionId, list);
  }

  const sectionOrder = new Map(review.sections.map((s, idx) => [s.id, idx] as const));
  const orderedSections = [...bySection.entries()].toSorted(
    ([a], [b]) =>
      (sectionOrder.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (sectionOrder.get(b) ?? Number.MAX_SAFE_INTEGER),
  );

  for (const [, sectionItems] of orderedSections) {
    const first = sectionItems[0];

    if (first === undefined) {
      continue;
    }

    lines.push("", `### ${first.sectionLabel} (\`${first.sectionDirectory}\`)`);

    for (const [idx, item] of sectionItems.entries()) {
      const loc = formatLineRange(item.startLine, item.endLine, item.side);

      if (item.kind === "annotation-reply") {
        const refTitle =
          item.annotationTitle !== undefined && item.annotationTitle.length > 0
            ? `「${item.annotationTitle}」`
            : `解释 \`${item.annotationId ?? ""}\``;

        lines.push(
          `${String(idx + 1)}. **\`${item.path}\` (${loc})** — 回复 ${refTitle} (annotationId: \`${item.annotationId ?? ""}\`)`,
        );

        if (item.annotationExcerpt !== undefined && item.annotationExcerpt.length > 0) {
          lines.push(`   > 原解释：${item.annotationExcerpt}`);
        }

        lines.push(`   意见：${item.body}`);
      } else {
        lines.push(`${String(idx + 1)}. **\`${item.path}\` (${loc})** — 行内意见`);
        lines.push(`   意见：${item.body}`);
      }
    }
  }

  lines.push(
    "",
    "请在修改代码或答复后，调用 `code_review_update`（用 `aiReplies` 回复对应 `annotationId`、用 `globalReply` 回复全局意见，并视情况更新 `summary` 或解释）。主对话里请以 `[Code Review] ` 开头回复 1~2 句简短结论并提醒到 Code Review 面板查看详情（便于主会话自动折叠，不要把详细解释重复贴一遍）。",
  );

  return lines.join("\n");
}

export interface SectionGuideItem {
  key: string;
  kind: "annotation" | "line-comment";
  id: string;
  path: string;
  side: "new" | "old";
  startLine?: number | undefined;
  endLine?: number | undefined;
  title: string;
  category?: AnnotationCategory | undefined;
  order?: number | undefined;
  resolved: boolean;
  hasDraft: boolean;
  replyCount: number;
}

export function sectionGuideItemsOf(
  annotations: readonly ReviewAnnotation[],
  lineComments: readonly LineComment[],
): SectionGuideItem[] {
  const annItems: SectionGuideItem[] = [...annotations]
    .toSorted((a, b) => {
      const ao = a.order ?? Number.MAX_SAFE_INTEGER;
      const bo = b.order ?? Number.MAX_SAFE_INTEGER;

      if (ao !== bo) {
        return ao - bo;
      }

      if (a.path !== b.path) {
        return a.path < b.path ? -1 : 1;
      }

      return (a.startLine ?? 0) - (b.startLine ?? 0) || a.createdAt - b.createdAt;
    })
    .map((ann) => ({
      key: `ann:${ann.id}`,
      kind: "annotation",
      id: ann.id,
      path: ann.path,
      side: ann.side,
      startLine: ann.startLine,
      endLine: ann.endLine,
      title:
        ann.title !== undefined && ann.title.trim().length > 0
          ? ann.title.trim()
          : firstLineExcerpt(ann.body, 60) || ann.path,
      category: ann.category,
      order: ann.order,
      resolved: ann.resolved,
      hasDraft: ann.replies.some((rep) => rep.author === "user" && rep.status === "draft"),
      replyCount: ann.replies.length,
    }));

  const commentItems: SectionGuideItem[] = [...lineComments]
    .toSorted((a, b) => {
      if (a.path !== b.path) {
        return a.path < b.path ? -1 : 1;
      }

      return a.startLine - b.startLine || a.createdAt - b.createdAt;
    })
    .map((cmt) => ({
      key: `cmt:${cmt.id}`,
      kind: "line-comment",
      id: cmt.id,
      path: cmt.path,
      side: cmt.side,
      startLine: cmt.startLine,
      endLine: cmt.endLine,
      title: firstLineExcerpt(cmt.body, 60) || "行内意见",
      resolved: false,
      hasDraft: cmt.status === "draft",
      replyCount: 0,
    }));

  return [...annItems, ...commentItems];
}

export interface ReviewUpdateDiff {
  updatedAnnotationIds: string[];
  newAgentReplyAnnotationIds: string[];
  updatedGlobal: boolean;
}

export function detectReviewUpdates(
  prev: AiReviewDocument,
  next: AiReviewDocument,
): ReviewUpdateDiff {
  if (prev.id !== next.id) {
    return { updatedAnnotationIds: [], newAgentReplyAnnotationIds: [], updatedGlobal: false };
  }

  const prevById = new Map(prev.annotations.map((ann) => [ann.id, ann] as const));
  const updatedAnnotationIds: string[] = [];
  const newAgentReplyAnnotationIds: string[] = [];

  for (const ann of next.annotations) {
    const old = prevById.get(ann.id);

    if (old === undefined) {
      updatedAnnotationIds.push(ann.id);
      continue;
    }

    const oldAgentReplyIds = new Set(
      old.replies.filter((rep) => rep.author === "agent").map((rep) => rep.id),
    );
    const hasNewAgentReply = ann.replies.some(
      (rep) => rep.author === "agent" && !oldAgentReplyIds.has(rep.id),
    );
    const contentChanged =
      old.body !== ann.body ||
      old.title !== ann.title ||
      old.startLine !== ann.startLine ||
      old.endLine !== ann.endLine;

    if (hasNewAgentReply) {
      newAgentReplyAnnotationIds.push(ann.id);
      updatedAnnotationIds.push(ann.id);
    } else if (contentChanged) {
      updatedAnnotationIds.push(ann.id);
    }
  }

  const prevGlobalAgentIds = new Set(
    prev.generalReplies.filter((rep) => rep.author === "agent").map((rep) => rep.id),
  );
  const hasNewGlobalAgentReply = next.generalReplies.some(
    (rep) => rep.author === "agent" && !prevGlobalAgentIds.has(rep.id),
  );
  const updatedGlobal = hasNewGlobalAgentReply || prev.summary !== next.summary;

  return { updatedAnnotationIds, newAgentReplyAnnotationIds, updatedGlobal };
}

export function splitThreadReplies(replies: readonly ThreadReply[]): {
  earlier: ThreadReply[];
  visible: ThreadReply[];
} {
  if (replies.length <= 1) {
    return { earlier: [], visible: [...replies] };
  }

  let lastAgentIdx = -1;

  for (let i = replies.length - 1; i >= 0; i -= 1) {
    if (replies[i]?.author === "agent") {
      lastAgentIdx = i;
      break;
    }
  }

  if (lastAgentIdx !== -1) {
    return {
      earlier: replies.slice(0, lastAgentIdx),
      visible: replies.slice(lastAgentIdx),
    };
  }

  return {
    earlier: replies.slice(0, -1),
    visible: replies.slice(-1),
  };
}

export interface ReviewKeyPress {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
}

export function shouldSendOnKey(event: ReviewKeyPress, enterBehavior: EnterBehavior): boolean {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) {
    return false;
  }

  if (enterBehavior === "send") {
    return !event.shiftKey;
  }

  return (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
}

export interface ParsedReviewFeedback {
  title: string;
  summary: string;
  preview: string;
  fullText: string;
}

export function parseReviewFeedbackMessage(text: string): ParsedReviewFeedback | null {
  const trimmed = text.trim();
  const isNewFormat = trimmed.startsWith("[Code Review] ");
  const isLegacyFormat =
    trimmed.startsWith("针对你在 Code Review 面板中发布的") ||
    trimmed.startsWith("针对你在 AI Code Review 面板中发布的");

  if (!isNewFormat && !isLegacyFormat) {
    return null;
  }

  const firstLine = trimmed.split("\n")[0] ?? "";
  const titleMatch = /「([^」]+)」/u.exec(firstLine);
  const title = titleMatch?.[1]?.trim() ?? "Code Review";
  const hasGlobal = trimmed.includes("\n### 全局意见\n");
  const commentLines = trimmed
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("意见："));

  const parts: string[] = [];

  if (hasGlobal) {
    parts.push("全局意见");
  }

  if (commentLines.length > 0) {
    parts.push(`${String(commentLines.length)} 条意见`);
  }

  const summary = parts.length > 0 ? parts.join(" + ") : "反馈意见";
  let preview = "";

  if (commentLines[0] !== undefined) {
    preview = commentLines[0].slice("意见：".length).trim();
  } else if (hasGlobal) {
    const afterGlobal = trimmed.split("\n### 全局意见\n")[1] ?? "";

    preview = afterGlobal.split("\n")[0]?.trim() ?? "";
  }

  if (preview.length > 72) {
    preview = `${preview.slice(0, 72)}…`;
  }

  return {
    title,
    summary,
    preview,
    fullText: trimmed,
  };
}

export interface ParsedReviewAssistantReply {
  summary: string;
  fullText: string;
  phase: "streaming" | "complete";
}

const assistantPrefixPattern = /^(?:\*\*)?\[Code Review\](?:\*\*)?[\s:：-]*/u;

export function parseReviewAssistantMessage(
  text: string,
  phase: "streaming" | "complete",
): ParsedReviewAssistantReply | null {
  const trimmed = text.trim();

  if (!assistantPrefixPattern.test(trimmed)) {
    return null;
  }

  const body = trimmed.replace(assistantPrefixPattern, "").trim();
  const firstLine =
    body
      .split("\n")
      .map((line) => line.replace(/^#+\s*/u, "").replace(/^[-*]\s+/u, "").trim())
      .find((line) => line.length > 0) ?? "";
  const summary =
    firstLine.length > 96
      ? `${firstLine.slice(0, 96)}…`
      : firstLine.length > 0
        ? firstLine
        : phase === "streaming"
          ? "正在整理回复…"
          : "已同步到 Code Review 面板";

  return {
    summary,
    fullText: body.length > 0 ? body : trimmed,
    phase,
  };
}

export interface ReviewToolCallSummary {
  tool: "publish" | "update" | "clear";
  label: string;
  summary: string;
  status: "running" | "completed" | "failed" | "canceled";
  detail: string;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function matchReviewToolKind(
  name: string,
  mcpTool?: string | undefined,
): "publish" | "update" | "clear" | null {
  const candidates = [mcpTool, name]
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .map((item) => item.toLowerCase().replace(/[^a-z0-9]+/gu, "_").replace(/^_|_$/gu, ""));

  for (const candidate of candidates) {
    if (
      candidate === "code_review_publish" ||
      candidate.endsWith("_code_review_publish") ||
      candidate === "publish_local_code_review"
    ) {
      return "publish";
    }

    if (
      candidate === "code_review_update" ||
      candidate.endsWith("_code_review_update") ||
      candidate === "update_local_code_review"
    ) {
      return "update";
    }

    if (
      candidate === "code_review_clear" ||
      candidate.endsWith("_code_review_clear") ||
      candidate === "clear_local_code_review"
    ) {
      return "clear";
    }
  }

  return null;
}

export function summarizeReviewToolCall(input: {
  name: string;
  mcpTool?: string | undefined;
  status: "running" | "completed" | "failed" | "canceled";
  detail: unknown;
}): ReviewToolCallSummary | null {
  const tool = matchReviewToolKind(input.name, input.mcpTool);

  if (tool === null) {
    return null;
  }

  const verb =
    input.status === "running"
      ? tool === "publish"
        ? "正在发布 Code Review"
        : tool === "update"
          ? "正在同步 Code Review"
          : "正在清空 Code Review"
      : input.status === "failed"
        ? "Code Review 同步失败"
        : tool === "publish"
          ? "已发布 Code Review"
          : tool === "update"
            ? "已同步 Code Review"
            : "已清空 Code Review";

  const detailObj = asRecord(input.detail);
  const args = detailObj?.["type"] === "unknown" ? asRecord(detailObj["input"]) : null;
  const output = detailObj?.["type"] === "unknown" ? detailObj["output"] : undefined;

  const summaryParts: string[] = [];

  if (args !== null) {
    if (typeof args["title"] === "string" && args["title"].trim().length > 0) {
      summaryParts.push(`「${args["title"].trim()}」`);
    }

    if (Array.isArray(args["sections"])) {
      summaryParts.push(`${String(args["sections"].length)} 个目录`);
    }

    if (Array.isArray(args["annotations"])) {
      summaryParts.push(`${String(args["annotations"].length)} 条解释`);
    }

    if (Array.isArray(args["aiReplies"]) && args["aiReplies"].length > 0) {
      summaryParts.push(`${String(args["aiReplies"].length)} 条答复`);
    }

    if (typeof args["globalReply"] === "string" && args["globalReply"].trim().length > 0) {
      summaryParts.push("1 条全局答复");
    }

    if (Array.isArray(args["upsertAnnotations"]) && args["upsertAnnotations"].length > 0) {
      summaryParts.push(`更新 ${String(args["upsertAnnotations"].length)} 条解释`);
    }
  }

  let detail = "";

  if (typeof output === "string") {
    detail = output.trim();
  } else if (output !== undefined && output !== null) {
    try {
      detail = JSON.stringify(output, null, 2);
    } catch {
      detail = "";
    }
  }

  if (detail.length > 600) {
    detail = `${detail.slice(0, 600)}…`;
  }

  return {
    tool,
    label: verb,
    summary: summaryParts.join(" · "),
    status: input.status,
    detail,
  };
}

export function sectionSummaryCounts(
  review: AiReviewDocument,
  section: ReviewSection,
): { annotations: number; unresolved: number; drafts: number } {
  let annotations = 0;
  let unresolved = 0;
  let drafts = 0;

  for (const ann of review.annotations) {
    if (ann.sectionId !== section.id) {
      continue;
    }

    annotations += 1;

    if (!ann.resolved) {
      unresolved += 1;
    }

    for (const rep of ann.replies) {
      if (rep.author === "user" && rep.status === "draft") {
        drafts += 1;
      }
    }
  }

  for (const cmt of review.lineComments) {
    if (cmt.sectionId === section.id && cmt.status === "draft") {
      drafts += 1;
    }
  }

  return { annotations, unresolved, drafts };
}
