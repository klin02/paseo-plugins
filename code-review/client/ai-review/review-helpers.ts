import type { RpcOutput } from "@getpaseo/plugin";

import type {
  AiReviewDocument,
  AnnotationCategory,
  DiffSource,
  FileStatus,
  GitRepoTargetInput,
  LineComment,
  ReviewAnnotation,
  ReviewSection,
  SectionCommit,
  SectionFileDiff,
  SectionGitTarget,
  ThreadReply,
} from "../../shared/ai-review";
import type { diffRpc } from "../../shared/diff";
import type { EnterBehavior } from "../../shared/settings";

type Diff = RpcOutput<typeof diffRpc>;
type Hunk = Diff["hunks"][number];

export interface DraftItem {
  kind: "annotation-reply" | "line-comment" | "line-comment-reply";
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
  commentId?: string | undefined;
  commentExcerpt?: string | undefined;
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

export function isCommitShaLike(ref: string | undefined): boolean {
  return ref !== undefined && /^[0-9a-f]{7,40}$/iu.test(ref.trim());
}

export function formatBranchRangeLabel(
  baseRef?: string | undefined,
  headRef?: string | undefined,
  branch?: string | undefined,
): string | null {
  const cleanRef = (val: string | undefined): string | undefined => {
    const trimmed = val?.trim();

    if (
      trimmed === undefined ||
      trimmed.length === 0 ||
      trimmed === "HEAD" ||
      trimmed.startsWith("HEAD@") ||
      isCommitShaLike(trimmed)
    ) {
      return undefined;
    }

    return trimmed;
  };

  const head = cleanRef(headRef) ?? cleanRef(branch);
  const base = cleanRef(baseRef);

  if (base !== undefined && head !== undefined) {
    return `${base}..${head}`;
  }

  if (head !== undefined) {
    return head;
  }

  if (base !== undefined) {
    return `vs ${base}`;
  }

  return null;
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
      return "单次提交";
    case "range": {
      const fromIsSha = isCommitShaLike(source.from);
      const to = source.to;
      const toIsSha = isCommitShaLike(to);

      if (fromIsSha || toIsSha) {
        if (to !== undefined && to !== "WORKTREE" && !toIsSha) {
          return to;
        }

        return "分支改动";
      }

      return `${source.from}..${to === "WORKTREE" ? "工作区" : (to ?? "HEAD")}`;
    }
    case "patch":
      return "Patch 片段";
  }
}

export function sectionSourceCacheKey(source: DiffSource): string {
  switch (source.kind) {
    case "working":
    case "staged":
    case "unstaged":
      return source.kind;
    case "commit":
      return `commit:${source.commit}`;
    case "range":
      return `range:${source.from}..${source.to ?? ""}`;
    case "patch": {
      let hash = 2166136261;

      for (let i = 0; i < source.patch.length; i += 1) {
        hash = Math.imul(hash ^ source.patch.charCodeAt(i), 16777619);
      }

      const contentLen = source.fileContents?.reduce((acc, item) => acc + item.text.length, 0) ?? 0;

      return `patch:${String(source.patch.length)}:${String(hash >>> 0)}:${String(contentLen)}`;
    }
  }
}

export interface CommitGraphRow {
  commit: SectionCommit;
  lane: number;
  above: boolean[];
  below: boolean[];
  parents: number[];
}

// Build lanes newest-first from the actual parent edges. Commits outside the loaded window are
// excluded so a partially loaded history never draws a connection to an unrelated commit.
export function commitGraphRows(commits: readonly SectionCommit[]): CommitGraphRow[] {
  const remaining = new Set(commits.map((commit) => commit.hash));
  const lanes: (string | undefined)[] = [];
  const freeLane = () => {
    const free = lanes.findIndex((lane) => lane === undefined);

    return free === -1 ? lanes.length : free;
  };

  return commits.toReversed().map((commit) => {
    const above = lanes.map(Boolean);
    let lane = lanes.indexOf(commit.hash);

    if (lane === -1) {
      lane = freeLane();
    }

    lanes[lane] = undefined;
    remaining.delete(commit.hash);
    const parents = (commit.parents ?? [])
      .filter((parent) => remaining.has(parent))
      .map((parent) => {
        const existing = lanes.indexOf(parent);

        if (existing !== -1) {
          return existing;
        }

        const index = lanes[lane] === undefined ? lane : freeLane();

        lanes[index] = parent;

        return index;
      });

    while (lanes.length > 0 && lanes.at(-1) === undefined) {
      lanes.pop();
    }

    return { commit, lane, above, below: lanes.map(Boolean), parents };
  });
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
    const section = sectionsById.get(cmt.sectionId);

    if (cmt.status === "draft") {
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
        commentId: cmt.id,
        body: cmt.body,
        createdAt: cmt.createdAt,
      });
    }

    for (const rep of cmt.replies ?? []) {
      if (rep.author === "user" && rep.status === "draft") {
        items.push({
          kind: "line-comment-reply",
          id: rep.id,
          sectionId: cmt.sectionId,
          sectionLabel: section?.label ?? cmt.sectionId,
          sectionDirectory: section?.directory ?? ".",
          path: cmt.path,
          side: cmt.side,
          startLine: cmt.startLine,
          endLine: cmt.endLine,
          commentId: cmt.id,
          commentExcerpt: firstLineExcerpt(cmt.body),
          body: rep.body,
          createdAt: rep.createdAt,
        });
      }
    }
  }

  return items.toSorted((a, b) => a.createdAt - b.createdAt);
}

export interface FormatFeedbackOptions {
  /** Prior queued Code Review messages withdrawn from Paseo's queue to merge into one turn. */
  mergedQueuedTexts?: readonly string[] | undefined;
  /** Whether to remind the AI about earlier delivered-but-unanswered sent feedback (default: true). */
  includeUnansweredReminder?: boolean | undefined;
  /** Optional 1-line delegation hint for long build/test verification tasks. */
  delegationHint?: string | undefined;
}

export interface UnansweredFeedbackSummary {
  annotations: {
    sectionLabel: string;
    path: string;
    loc: string;
    annotationId: string;
    title?: string | undefined;
    excerpt: string;
  }[];
  comments: {
    sectionLabel: string;
    path: string;
    loc: string;
    commentId: string;
    excerpt: string;
  }[];
  globalBodies: string[];
}

export function isReviewQueueMessageFor(text: string, reviewId: string): boolean {
  const trimmed = text.trim();

  return trimmed.startsWith("[Code Review] ") && trimmed.includes(`reviewId: \`${reviewId}\``);
}

interface ExtractedQueuedBody {
  globalNotes: string[];
  sections: { heading: string; entries: string[] }[];
  rawExtras: string[];
}

const footerLinePrefixes = [
  "请在修改代码或答复后，",
  "如本次修改涉及耗时较长的编译、构建、lint 或测试验证，",
] as const;

const unansweredHeadingPrefix = "此前已发送、尚未收到回复的意见";

function extractQueuedFeedbackBody(text: string): ExtractedQueuedBody {
  const normalized = text.replaceAll("\r\n", "\n").trim();
  const rawLines = normalized.split("\n");
  const startIndex = rawLines[0]?.trim().startsWith("[Code Review] ") ? 1 : 0;
  let endIndex = rawLines.length;

  for (let i = startIndex; i < rawLines.length; i += 1) {
    const trimmed = rawLines[i]?.trim() ?? "";

    if (footerLinePrefixes.some((prefix) => trimmed.startsWith(prefix))) {
      endIndex = i;
      break;
    }
  }

  const bodyLines = rawLines.slice(startIndex, endIndex);
  const globalNotes: string[] = [];
  const sections: { heading: string; entries: string[] }[] = [];
  const rawExtras: string[] = [];

  let currentHeading: string | null = null;
  let currentLines: string[] = [];

  const flushSection = () => {
    const joined = currentLines.join("\n").trim();

    if (joined.length === 0) {
      currentLines = [];

      return;
    }

    if (currentHeading === null) {
      rawExtras.push(joined);
    } else if (currentHeading === "全局意见") {
      for (const part of joined.split(/\n---\n/u)) {
        const cleaned = part.trim();

        if (cleaned.length > 0) {
          globalNotes.push(cleaned);
        }
      }
    } else if (!currentHeading.startsWith(unansweredHeadingPrefix)) {
      const entries: string[] = [];
      let activeEntry: string[] = [];

      for (const line of currentLines) {
        const numbered = /^\d+\.\s+(?<rest>.*)$/u.exec(line);

        if (numbered?.groups !== undefined) {
          if (activeEntry.length > 0) {
            entries.push(activeEntry.join("\n").trimEnd());
          }

          activeEntry = [numbered.groups["rest"] ?? ""];
        } else if (activeEntry.length > 0) {
          activeEntry.push(line);
        } else if (line.trim().length > 0) {
          activeEntry = [line];
        }
      }

      if (activeEntry.length > 0) {
        entries.push(activeEntry.join("\n").trimEnd());
      }

      if (entries.length > 0) {
        sections.push({ heading: currentHeading, entries });
      }
    }

    currentLines = [];
  };

  for (const line of bodyLines) {
    const headingMatch = /^###\s+(?<title>.+)$/u.exec(line.trim());

    if (headingMatch?.groups !== undefined) {
      flushSection();
      currentHeading = headingMatch.groups["title"]?.trim() ?? null;
      continue;
    }

    currentLines.push(line);
  }

  flushSection();

  return { globalNotes, sections, rawExtras };
}

export function unansweredSentFeedbackOf(
  review: AiReviewDocument,
  excludeAnnotationIds: ReadonlySet<string> = new Set(),
  excludeGlobalBodies: ReadonlySet<string> = new Set(),
  maxItems = 12,
  excludeCommentIds: ReadonlySet<string> = new Set(),
): UnansweredFeedbackSummary {
  const sectionById = new Map(review.sections.map((s) => [s.id, s] as const));
  const pendingAnns: {
    latestAt: number;
    sectionLabel: string;
    path: string;
    loc: string;
    annotationId: string;
    title?: string | undefined;
    excerpt: string;
  }[] = [];

  for (const ann of review.annotations) {
    if (ann.resolved || excludeAnnotationIds.has(ann.id)) {
      continue;
    }

    const relevant = ann.replies.filter((rep) => rep.author === "agent" || rep.status === "sent");
    let lastAgentIdx = -1;

    for (let i = relevant.length - 1; i >= 0; i -= 1) {
      if (relevant[i]?.author === "agent") {
        lastAgentIdx = i;
        break;
      }
    }

    const trailingUser = relevant
      .slice(lastAgentIdx + 1)
      .filter((rep) => rep.author === "user" && rep.status === "sent");

    if (trailingUser.length === 0) {
      continue;
    }

    const sec = sectionById.get(ann.sectionId);
    const combined = trailingUser.map((rep) => rep.body.trim()).filter(Boolean).join(" / ");

    pendingAnns.push({
      latestAt: trailingUser.at(-1)?.createdAt ?? ann.updatedAt,
      sectionLabel: sec?.label ?? ann.sectionId,
      path: ann.path,
      loc: formatLineRange(ann.startLine, ann.endLine, ann.side),
      annotationId: ann.id,
      title: ann.title,
      excerpt: combined.length > 140 ? `${combined.slice(0, 140)}…` : combined,
    });
  }

  const orderedAnns = pendingAnns
    .toSorted((a, b) => a.latestAt - b.latestAt)
    .slice(-maxItems)
    .map(({ latestAt: _latestAt, ...rest }) => rest);

  const pendingComments: {
    latestAt: number;
    sectionLabel: string;
    path: string;
    loc: string;
    commentId: string;
    excerpt: string;
  }[] = [];

  for (const cmt of review.lineComments) {
    if (excludeCommentIds.has(cmt.id) || !isLineCommentAwaitingReply(cmt)) {
      continue;
    }

    const relevant = (cmt.replies ?? []).filter(
      (rep) => rep.author === "agent" || rep.status === "sent",
    );
    let lastAgentIdx = -1;

    for (let i = relevant.length - 1; i >= 0; i -= 1) {
      if (relevant[i]?.author === "agent") {
        lastAgentIdx = i;
        break;
      }
    }

    const trailingUser = relevant
      .slice(lastAgentIdx + 1)
      .filter((rep) => rep.author === "user" && rep.status === "sent");
    const rawText =
      trailingUser.length > 0
        ? trailingUser.map((rep) => rep.body.trim()).filter(Boolean).join(" / ")
        : cmt.body.trim();
    const sec = sectionById.get(cmt.sectionId);

    pendingComments.push({
      latestAt: trailingUser.at(-1)?.createdAt ?? cmt.updatedAt ?? cmt.createdAt,
      sectionLabel: sec?.label ?? cmt.sectionId,
      path: cmt.path,
      loc: formatLineRange(cmt.startLine, cmt.endLine, cmt.side),
      commentId: cmt.id,
      excerpt: rawText.length > 140 ? `${rawText.slice(0, 140)}…` : rawText,
    });
  }

  const orderedComments = pendingComments
    .toSorted((a, b) => a.latestAt - b.latestAt)
    .slice(-maxItems)
    .map(({ latestAt: _latestAt, ...rest }) => rest);

  let lastGlobalAgentIdx = -1;

  for (let i = review.generalReplies.length - 1; i >= 0; i -= 1) {
    if (review.generalReplies[i]?.author === "agent") {
      lastGlobalAgentIdx = i;
      break;
    }
  }

  const globalBodies = review.generalReplies
    .slice(lastGlobalAgentIdx + 1)
    .filter((rep) => rep.author === "user" && rep.status === "sent")
    .map((rep) => rep.body.trim())
    .filter((body) => body.length > 0 && !excludeGlobalBodies.has(body))
    .slice(-4);

  return {
    annotations: orderedAnns,
    comments: orderedComments,
    globalBodies,
  };
}

function formatSingleDraftEntry(item: DraftItem): string {
  const loc = formatLineRange(item.startLine, item.endLine, item.side);
  const entryLines: string[] = [];

  if (item.kind === "annotation-reply") {
    const refTitle =
      item.annotationTitle !== undefined && item.annotationTitle.length > 0
        ? `「${item.annotationTitle}」`
        : `解释 \`${item.annotationId ?? ""}\``;

    entryLines.push(
      `**\`${item.path}\` (${loc})** — 回复 ${refTitle} (annotationId: \`${item.annotationId ?? ""}\`)`,
    );

    if (item.annotationExcerpt !== undefined && item.annotationExcerpt.length > 0) {
      entryLines.push(`   > 原解释：${item.annotationExcerpt}`);
    }

    entryLines.push(`   意见：${item.body}`);
  } else if (item.kind === "line-comment-reply") {
    entryLines.push(
      `**\`${item.path}\` (${loc})** — 追问行内意见 (commentId: \`${item.commentId ?? ""}\`)`,
    );

    if (item.commentExcerpt !== undefined && item.commentExcerpt.length > 0) {
      entryLines.push(`   > 原行内意见：${item.commentExcerpt}`);
    }

    entryLines.push(`   意见：${item.body}`);
  } else {
    entryLines.push(
      `**\`${item.path}\` (${loc})** — 行内意见 (commentId: \`${item.commentId ?? item.id}\`)`,
    );
    entryLines.push(`   意见：${item.body}`);
  }

  return entryLines.join("\n");
}

export function formatReviewFeedbackPrompt(
  review: AiReviewDocument,
  items: readonly DraftItem[],
  generalNote?: string,
  options?: FormatFeedbackOptions,
): string {
  const globalNotes: string[] = [];
  const globalSet = new Set<string>();
  const sectionEntriesByHeading = new Map<string, string[]>();
  const rawExtras: string[] = [];

  const addGlobal = (note: string | undefined) => {
    const trimmed = note?.trim();

    if (trimmed !== undefined && trimmed.length > 0 && !globalSet.has(trimmed)) {
      globalSet.add(trimmed);
      globalNotes.push(trimmed);
    }
  };

  const addSectionEntry = (heading: string, entry: string) => {
    const list = sectionEntriesByHeading.get(heading) ?? [];

    list.push(entry);
    sectionEntriesByHeading.set(heading, list);
  };

  for (const queuedText of options?.mergedQueuedTexts ?? []) {
    const extracted = extractQueuedFeedbackBody(queuedText);

    for (const note of extracted.globalNotes) {
      addGlobal(note);
    }

    for (const sec of extracted.sections) {
      for (const entry of sec.entries) {
        addSectionEntry(sec.heading, entry);
      }
    }

    for (const extra of extracted.rawExtras) {
      rawExtras.push(extra);
    }
  }

  addGlobal(generalNote);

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

    const heading = `${first.sectionLabel} (\`${first.sectionDirectory}\`)`;

    for (const item of sectionItems) {
      addSectionEntry(heading, formatSingleDraftEntry(item));
    }
  }

  // Order headings by review.sections order first, then any custom headings preserved from queue.
  const headingRank = new Map<string, number>(
    review.sections.map((sec, idx) => [`${sec.label} (\`${sec.directory}\`)`, idx]),
  );
  const orderedHeadings = [...sectionEntriesByHeading.entries()].toSorted(
    ([a], [b]) =>
      (headingRank.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (headingRank.get(b) ?? Number.MAX_SAFE_INTEGER),
  );

  const totalLocalEntries = orderedHeadings.reduce((acc, [, entries]) => acc + entries.length, 0);

  // Track annotations, line comments & global texts already included in the main body so we don't duplicate them in the reminder.
  const coveredAnnIds = new Set<string>();
  const coveredCommentIds = new Set<string>();

  for (const item of items) {
    if (item.annotationId !== undefined) {
      coveredAnnIds.add(item.annotationId);
    }

    if (item.commentId !== undefined) {
      coveredCommentIds.add(item.commentId);
    } else if (item.kind === "line-comment") {
      coveredCommentIds.add(item.id);
    }
  }

  for (const [, entries] of orderedHeadings) {
    for (const entry of entries) {
      for (const match of entry.matchAll(/\(annotationId:\s*`([^`]+)`\)/gu)) {
        const annId = match[1];

        if (annId !== undefined && annId.length > 0) {
          coveredAnnIds.add(annId);
        }
      }

      for (const match of entry.matchAll(/\(commentId:\s*`([^`]+)`\)/gu)) {
        const commentId = match[1];

        if (commentId !== undefined && commentId.length > 0) {
          coveredCommentIds.add(commentId);
        }
      }
    }
  }

  const unanswered =
    options?.includeUnansweredReminder === false
      ? { annotations: [], comments: [], globalBodies: [] }
      : unansweredSentFeedbackOf(review, coveredAnnIds, globalSet, 12, coveredCommentIds);
  const unansweredCount =
    unanswered.annotations.length + unanswered.comments.length + unanswered.globalBodies.length;

  const summaryParts: string[] = [];

  if (globalNotes.length > 0) {
    summaryParts.push(
      globalNotes.length > 1 ? `${String(globalNotes.length)} 条全局意见` : "全局意见",
    );
  }

  if (totalLocalEntries > 0) {
    summaryParts.push(`${String(totalLocalEntries)} 条局部意见`);
  }

  if (unansweredCount > 0) {
    summaryParts.push(`另附 ${String(unansweredCount)} 条此前未回复意见`);
  }

  const metaText = summaryParts.length > 0 ? `${summaryParts.join(" + ")}，` : "";
  const lines: string[] = [
    `[Code Review] 「${review.title}」（${metaText}reviewId: \`${review.id}\`）`,
  ];

  if (globalNotes.length > 0) {
    lines.push("", "### 全局意见", globalNotes.join("\n---\n"));
  }

  for (const [heading, entries] of orderedHeadings) {
    lines.push("", `### ${heading}`);

    for (const [idx, entry] of entries.entries()) {
      lines.push(`${String(idx + 1)}. ${entry}`);
    }
  }

  if (rawExtras.length > 0) {
    lines.push("", ...rawExtras);
  }

  if (unansweredCount > 0) {
    lines.push(
      "",
      `### ${unansweredHeadingPrefix}（请与本次意见一并处理，并在 \`code_review_update\` 中统一答复）`,
    );

    for (const body of unanswered.globalBodies) {
      const compact = body.length > 140 ? `${body.slice(0, 140)}…` : body;

      lines.push(`- **全局意见**：${compact}`);
    }

    for (const item of unanswered.annotations) {
      const refTitle =
        item.title !== undefined && item.title.length > 0 ? `「${item.title}」` : "解释";

      lines.push(
        `- **[${item.sectionLabel}] \`${item.path}\` (${item.loc})** — ${refTitle} (annotationId: \`${item.annotationId}\`)：${item.excerpt}`,
      );
    }

    for (const item of unanswered.comments) {
      lines.push(
        `- **[${item.sectionLabel}] \`${item.path}\` (${item.loc})** — 行内意见 (commentId: \`${item.commentId}\`)：${item.excerpt}`,
      );
    }
  }

  lines.push(
    "",
    "请在修改代码或答复后，一次性调用 `code_review_update`（用 `aiReplies` 回复涉及的 `annotationId`、用 `commentReplies` 回复涉及的行内意见 `commentId` 并在解决后设 `resolve: true`、用 `globalReply` 回复全局意见，并视情况更新 `summary` 或解释）。主对话里请以 `[Code Review] ` 开头回复 1~2 句简短结论并提醒到 Code Review 面板查看详情（便于主会话自动折叠，不要把详细解释重复贴一遍）。",
  );

  const hint = options?.delegationHint?.trim();

  if (hint !== undefined && hint.length > 0) {
    lines.push(hint);
  }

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
    .map((cmt) => {
      const replies = cmt.replies ?? [];

      return {
        key: `cmt:${cmt.id}`,
        kind: "line-comment" as const,
        id: cmt.id,
        path: cmt.path,
        side: cmt.side,
        startLine: cmt.startLine,
        endLine: cmt.endLine,
        title: firstLineExcerpt(cmt.body, 60) || "行内意见",
        resolved: cmt.resolved === true,
        hasDraft:
          cmt.status === "draft" ||
          replies.some((rep) => rep.author === "user" && rep.status === "draft"),
        replyCount: replies.filter((rep) => !(rep.author === "user" && rep.status === "draft"))
          .length,
      };
    });

  return [...annItems, ...commentItems];
}

export interface ReviewUpdateDiff {
  updatedAnnotationIds: string[];
  newAgentReplyAnnotationIds: string[];
  updatedCommentIds: string[];
  newAgentReplyCommentIds: string[];
  updatedGlobal: boolean;
}

export function detectReviewUpdates(
  prev: AiReviewDocument,
  next: AiReviewDocument,
): ReviewUpdateDiff {
  if (prev.id !== next.id) {
    return {
      updatedAnnotationIds: [],
      newAgentReplyAnnotationIds: [],
      updatedCommentIds: [],
      newAgentReplyCommentIds: [],
      updatedGlobal: false,
    };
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

  const prevCmtById = new Map(prev.lineComments.map((cmt) => [cmt.id, cmt] as const));
  const updatedCommentIds: string[] = [];
  const newAgentReplyCommentIds: string[] = [];

  for (const cmt of next.lineComments) {
    const old = prevCmtById.get(cmt.id);

    if (old === undefined) {
      continue;
    }

    const oldAgentReplyIds = new Set(
      (old.replies ?? []).filter((rep) => rep.author === "agent").map((rep) => rep.id),
    );
    const hasNewAgentReply = (cmt.replies ?? []).some(
      (rep) => rep.author === "agent" && !oldAgentReplyIds.has(rep.id),
    );

    if (hasNewAgentReply) {
      newAgentReplyCommentIds.push(cmt.id);
      updatedCommentIds.push(cmt.id);
    }
  }

  const prevGlobalAgentIds = new Set(
    prev.generalReplies.filter((rep) => rep.author === "agent").map((rep) => rep.id),
  );
  const hasNewGlobalAgentReply = next.generalReplies.some(
    (rep) => rep.author === "agent" && !prevGlobalAgentIds.has(rep.id),
  );
  const updatedGlobal = hasNewGlobalAgentReply || prev.summary !== next.summary;

  return {
    updatedAnnotationIds,
    newAgentReplyAnnotationIds,
    updatedCommentIds,
    newAgentReplyCommentIds,
    updatedGlobal,
  };
}

export function isAnnotationAwaitingReply(annotation: ReviewAnnotation): boolean {
  if (annotation.resolved) {
    return false;
  }

  const sentThread = annotation.replies.filter(
    (rep) => rep.author === "agent" || rep.status === "sent",
  );
  const latest = sentThread.at(-1);

  return latest !== undefined && latest.author === "user" && latest.status === "sent";
}

export function isLineCommentAwaitingReply(comment: LineComment): boolean {
  if (comment.resolved === true || comment.status !== "sent") {
    return false;
  }

  const sentThread = (comment.replies ?? []).filter(
    (rep) => rep.author === "agent" || rep.status === "sent",
  );

  if (sentThread.length === 0) {
    return true;
  }

  const latest = sentThread.at(-1);

  return latest !== undefined && latest.author === "user" && latest.status === "sent";
}

export function isGlobalAwaitingReply(review: AiReviewDocument): boolean {
  const sentThread = review.generalReplies.filter(
    (rep) => rep.author === "agent" || rep.status === "sent",
  );
  const latest = sentThread.at(-1);

  return latest !== undefined && latest.author === "user" && latest.status === "sent";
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
    return !event.shiftKey && !event.altKey;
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

    const aiReplyCount = Array.isArray(args["aiReplies"]) ? args["aiReplies"].length : 0;
    const commentReplyCount = Array.isArray(args["commentReplies"])
      ? args["commentReplies"].length
      : 0;
    const totalReplyCount = aiReplyCount + commentReplyCount;

    if (totalReplyCount > 0) {
      summaryParts.push(`${String(totalReplyCount)} 条答复`);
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
  unreadAnnotationIds?: ReadonlySet<string>,
  unreadCommentIds?: ReadonlySet<string>,
): { annotations: number; unresolved: number; drafts: number; resolvedItems: number; totalItems: number } {
  let annotations = 0;
  let unresolved = 0;
  let drafts = 0;
  let resolvedItems = 0;
  let totalItems = 0;

  for (const ann of review.annotations) {
    if (ann.sectionId !== section.id) {
      continue;
    }

    annotations += 1;
    totalItems += 1;

    const isResolved = ann.resolved && !(unreadAnnotationIds?.has(ann.id) ?? false);

    if (isResolved) {
      resolvedItems += 1;
    } else {
      unresolved += 1;
    }

    for (const rep of ann.replies) {
      if (rep.author === "user" && rep.status === "draft") {
        drafts += 1;
      }
    }
  }

  for (const cmt of review.lineComments) {
    if (cmt.sectionId !== section.id) {
      continue;
    }

    totalItems += 1;

    if (cmt.resolved === true && !(unreadCommentIds?.has(cmt.id) ?? false)) {
      resolvedItems += 1;
    }

    if (cmt.status === "draft") {
      drafts += 1;
    }

    for (const rep of cmt.replies ?? []) {
      if (rep.author === "user" && rep.status === "draft") {
        drafts += 1;
      }
    }
  }

  return { annotations, unresolved, drafts, resolvedItems, totalItems };
}

export function reviewResolutionCounts(
  review: AiReviewDocument,
  unreadAnnotationIds?: ReadonlySet<string>,
  unreadCommentIds?: ReadonlySet<string>,
): { resolvedItems: number; totalItems: number } {
  let resolvedItems = 0;
  let totalItems = 0;

  for (const ann of review.annotations) {
    totalItems += 1;

    if (ann.resolved && !(unreadAnnotationIds?.has(ann.id) ?? false)) {
      resolvedItems += 1;
    }
  }

  for (const cmt of review.lineComments) {
    totalItems += 1;

    if (cmt.resolved === true && !(unreadCommentIds?.has(cmt.id) ?? false)) {
      resolvedItems += 1;
    }
  }

  return { resolvedItems, totalItems };
}

const sectionRepoPrPattern = /(?:[a-zA-Z0-9._-]+\/)?(?<repo>[a-zA-Z0-9._-]+)#(?<num>\d+)\b/u;
const sectionUrlPrPattern = /\/(?<repo>[^/]+)\/(?:pull|merge_requests)\/(?<num>\d+)\b/iu;

export function shortSectionTabLabel(section: ReviewSection, prUrl?: string): string {
  const trimmed = section.label.trim();
  const labelPr = sectionRepoPrPattern.exec(trimmed)?.groups;

  if (labelPr?.["repo"] && labelPr["num"]) {
    return `${labelPr["repo"]}#${labelPr["num"]}`;
  }

  const effectiveUrl = prUrl ?? section.prUrl;

  if (effectiveUrl !== undefined) {
    const urlPr = sectionUrlPrPattern.exec(effectiveUrl)?.groups;

    if (urlPr?.["repo"] && urlPr["num"]) {
      return `${urlPr["repo"]}#${urlPr["num"]}`;
    }
  }

  const head = trimmed
    .split(/\s+[—–-]\s+|[:：]\s*/u)[0]
    ?.replace(/\s*\((?:OPEN|CLOSED|MERGED|DRAFT)\)\s*$/iu, "")
    .trim();
  const base = head && head.length > 0 ? head : trimmed;

  return base.length > 24 ? `${base.slice(0, 23)}…` : base;
}

export function gitTargetFromSection(section: ReviewSection): GitRepoTargetInput {
  const worktree = section.git?.worktree?.trim();
  const branch =
    section.git?.branch?.trim() ||
    (section.source.kind === "range" && section.source.to !== undefined && section.source.to !== "WORKTREE"
      ? section.source.to
      : section.source.kind === "commit"
        ? section.source.commit
        : undefined);
  const baseBranch =
    section.git?.baseBranch?.trim() ||
    (section.source.kind === "range"
      ? section.source.from
      : section.source.kind === "commit"
        ? `${section.source.commit}^`
        : undefined);

  return {
    label: section.label,
    directory: section.directory,
    ...(worktree !== undefined && worktree.length > 0 ? { worktree } : {}),
    ...(branch !== undefined && branch.length > 0 ? { branch } : {}),
    ...(baseBranch !== undefined && baseBranch.length > 0 ? { baseBranch } : {}),
    fromAi: true,
  };
}

export function gitTargetsFromReview(review: AiReviewDocument | undefined): GitRepoTargetInput[] {
  if (review === undefined) {
    return [];
  }

  return review.sections.map(gitTargetFromSection);
}

// Parses a manual path/worktree entry:
// - "worktrees/my-wt/XiangShan"
// - "/dev/shm/ship/XiangShan"
// - "XiangShan/utility @ origin/master..feat/vl"
// - "XiangShan/utility @ feat/vl"
export function parseManualGitTargetInput(raw: string): GitRepoTargetInput | null {
  const trimmed = raw.trim();

  if (trimmed.length === 0) {
    return null;
  }

  const atIndex = trimmed.indexOf(" @ ");
  const pathPart = (atIndex === -1 ? trimmed : trimmed.slice(0, atIndex)).trim();
  const refPart = atIndex === -1 ? "" : trimmed.slice(atIndex + 3).trim();

  if (pathPart.length === 0) {
    return null;
  }

  let baseBranch: string | undefined;
  let branch: string | undefined;

  if (refPart.length > 0) {
    const dots = refPart.indexOf("..");

    if (dots !== -1) {
      baseBranch = refPart.slice(0, dots).trim() || undefined;
      branch = refPart.slice(dots + 2).trim() || undefined;
    } else {
      branch = refPart;
    }
  }

  return {
    directory: pathPart,
    worktree: pathPart,
    ...(branch !== undefined ? { branch } : {}),
    ...(baseBranch !== undefined ? { baseBranch } : {}),
  };
}

// Strict ASCII / code-unit path order matching `git diff` and GitHub PR "Files changed".
export function compareGitHubDiffPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type FileTreeNode<T extends { path: string }> =
  | {
      kind: "dir";
      key: string;
      name: string;
      children: FileTreeNode<T>[];
      fileCount: number;
    }
  | {
      kind: "file";
      key: string;
      name: string;
      file: T;
    };

function compareTreeName(a: string, b: string): number {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();

  if (lowerA !== lowerB) {
    return lowerA < lowerB ? -1 : 1;
  }

  return a < b ? -1 : a > b ? 1 : 0;
}

// Builds a GitHub PR-style directory tree: folders before files at every level, alphabetical
// within each group, and single-child folder chains compacted (e.g. `src/main/scala/utility`).
export function buildGitHubFileTree<T extends { path: string }>(
  files: readonly T[],
): FileTreeNode<T>[] {
  interface MutableDir {
    key: string;
    name: string;
    dirs: Map<string, MutableDir>;
    files: { key: string; name: string; file: T }[];
  }

  const root: MutableDir = { key: "", name: "", dirs: new Map(), files: [] };

  for (const file of files) {
    const normalized = file.path.replaceAll("\\", "/").replace(/^\/+/u, "");
    const parts = normalized.split("/").filter((part) => part.length > 0);

    if (parts.length === 0) {
      continue;
    }

    let cursor = root;

    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i] ?? "";
      let child = cursor.dirs.get(seg);

      if (child === undefined) {
        child = {
          key: cursor.key.length > 0 ? `${cursor.key}/${seg}` : seg,
          name: seg,
          dirs: new Map(),
          files: [],
        };
        cursor.dirs.set(seg, child);
      }

      cursor = child;
    }

    const leafName = parts.at(-1) ?? file.path;

    cursor.files.push({ key: file.path, name: leafName, file });
  }

  function finalize(dir: MutableDir): FileTreeNode<T>[] {
    const dirNodes: FileTreeNode<T>[] = [...dir.dirs.values()]
      .toSorted((a, b) => compareTreeName(a.name, b.name))
      .map((sub) => {
        let current = sub;
        let compactedName = sub.name;

        while (current.dirs.size === 1 && current.files.length === 0) {
          const onlyChild = [...current.dirs.values()][0];

          if (onlyChild === undefined) {
            break;
          }

          compactedName = `${compactedName}/${onlyChild.name}`;
          current = onlyChild;
        }

        const children = finalize(current);
        const fileCount = children.reduce(
          (acc, child) => acc + (child.kind === "dir" ? child.fileCount : 1),
          0,
        );

        return {
          kind: "dir" as const,
          key: current.key,
          name: compactedName,
          children,
          fileCount,
        };
      });

    const fileNodes: FileTreeNode<T>[] = dir.files
      .toSorted((a, b) => compareTreeName(a.name, b.name))
      .map(({ key, name, file }) => ({
        kind: "file" as const,
        key,
        name,
        file,
      }));

    return [...dirNodes, ...fileNodes];
  }

  return finalize(root);
}

export type DiffstatBlock = "added" | "removed" | "neutral";

// GitHub-style 5-block diffstat bar showing proportional additions (green) and deletions (red).
export function diffstatBlocksOf(
  added: number,
  removed: number,
  slots = 5,
): readonly DiffstatBlock[] {
  const safeAdded = Math.max(0, Math.floor(added));
  const safeRemoved = Math.max(0, Math.floor(removed));
  const total = safeAdded + safeRemoved;

  if (total === 0) {
    return Array.from({ length: slots }, () => "neutral");
  }

  if (total <= slots) {
    return [
      ...Array.from({ length: safeAdded }, (): DiffstatBlock => "added"),
      ...Array.from({ length: safeRemoved }, (): DiffstatBlock => "removed"),
      ...Array.from({ length: slots - total }, (): DiffstatBlock => "neutral"),
    ];
  }

  if (safeAdded === 0) {
    return Array.from({ length: slots }, () => "removed");
  }

  if (safeRemoved === 0) {
    return Array.from({ length: slots }, () => "added");
  }

  const green = Math.max(1, Math.min(slots - 1, Math.round((safeAdded / total) * slots)));
  const red = slots - green;

  return [
    ...Array.from({ length: green }, (): DiffstatBlock => "added"),
    ...Array.from({ length: red }, (): DiffstatBlock => "removed"),
  ];
}

export function inferFileStatus(file: SectionFileDiff): FileStatus {
  if ("error" in file) {
    return "modified";
  }

  if (file.fileStatus !== undefined) {
    return file.fileStatus;
  }

  if (file.renamedFrom !== undefined || file.kind === "renamed") {
    return "renamed";
  }

  if (file.added > 0 && file.removed === 0 && file.hunks.length > 0 && file.hunks[0]?.oldStart === 0) {
    return "added";
  }

  if (file.removed > 0 && file.added === 0 && file.hunks.length > 0 && file.hunks[0]?.newStart === 0) {
    return "deleted";
  }

  return "modified";
}
