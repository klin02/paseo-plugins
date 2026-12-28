import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type {
  RpcInput,
  RpcOutput,
  SubscriptionEvent,
  SubscriptionInput,
} from "@getpaseo/plugin";
import type { PluginSubscriptionContext } from "@getpaseo/plugin/server";
import { z } from "zod";

import {
  aiReviewDocumentSchema,
  type AiReviewDocument,
  type AiReviewReplyAction,
  type AnnotationCategory,
  type LineComment,
  type ReviewAnnotation,
  type ReviewSection,
  type ThreadReply,
  type aiReviewDeleteRpc,
  type aiReviewListRpc,
  type aiReviewMarkSentRpc,
  type aiReviewReplyRpc,
  type aiReviewWatchRpc,
} from "../shared/ai-review";

const maxReviewsPerWorkspace = 20;

const storedReviewSchema = aiReviewDocumentSchema.extend({
  generalReplies: aiReviewDocumentSchema.shape.generalReplies.default([]),
});

const workspaceFileSchema = z.object({
  reviews: z.array(storedReviewSchema),
});

export interface AnnotationInput {
  id?: string | undefined;
  sectionId: string;
  path: string;
  side?: "new" | "old" | undefined;
  startLine?: number | undefined;
  endLine?: number | undefined;
  title?: string | undefined;
  body: string;
  category?: AnnotationCategory | undefined;
  order?: number | undefined;
  resolved?: boolean | undefined;
}

export interface PublishReviewInput {
  workspaceId: string;
  sourceAgentId: string | null;
  sourceAgentTitle: string | null;
  reviewId?: string | undefined;
  title: string;
  summary: string;
  sections: ReviewSection[];
  annotations: AnnotationInput[];
  replace?: boolean | undefined;
}

export interface UpdateReviewInput {
  workspaceId: string;
  sourceAgentId: string | null;
  sourceAgentTitle: string | null;
  reviewId?: string | undefined;
  title?: string | undefined;
  summary?: string | undefined;
  upsertSections?: ReviewSection[] | undefined;
  upsertAnnotations?: AnnotationInput[] | undefined;
  removeAnnotationIds?: string[] | undefined;
  aiReplies?:
    | {
        annotationId: string;
        body: string;
        resolve?: boolean | undefined;
      }[]
    | undefined;
  commentReplies?:
    | {
        commentId: string;
        body: string;
        resolve?: boolean | undefined;
      }[]
    | undefined;
  globalReply?: string | undefined;
}

type WatchEvent = { version: number; reviews: AiReviewDocument[] };
type WatchListener = (event: WatchEvent) => void;

const storeDir = join(homedir(), ".paseo", "ai-code-review");
const workspaceLocks = new Map<string, Promise<unknown>>();
const listenersByWorkspace = new Map<string, Set<WatchListener>>();
let eventVersion = 0;

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function normalizeGitTarget(git: NonNullable<ReviewSection["git"]>): ReviewSection["git"] {
  const worktree = git.worktree?.trim();
  const branch = git.branch?.trim();
  const baseBranch = git.baseBranch?.trim();
  const normalized = {
    ...(worktree !== undefined && worktree.length > 0 ? { worktree } : {}),
    ...(branch !== undefined && branch.length > 0 ? { branch } : {}),
    ...(baseBranch !== undefined && baseBranch.length > 0 ? { baseBranch } : {}),
  };

  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeSection(section: ReviewSection): ReviewSection {
  const normalizedGit = section.git !== undefined ? normalizeGitTarget(section.git) : undefined;
  const prUrl = section.prUrl?.trim();

  return {
    id: section.id.trim(),
    label: section.label.trim(),
    directory: section.directory.trim() || ".",
    source: section.source,
    ...(normalizedGit !== undefined ? { git: normalizedGit } : {}),
    ...(prUrl !== undefined && prUrl.length > 0 ? { prUrl } : {}),
    ...(section.files !== undefined
      ? { files: section.files.map((item) => normalizePath(item.trim())).filter(Boolean) }
      : {}),
    ...(section.summary !== undefined ? { summary: section.summary } : {}),
  };
}

function safeWorkspaceFilename(workspaceId: string): string {
  const cleaned = workspaceId.replaceAll(/[^a-zA-Z0-9._-]/gu, "_");

  return `${cleaned.length > 0 ? cleaned : "workspace"}.json`;
}

function filePathFor(workspaceId: string): string {
  return join(storeDir, safeWorkspaceFilename(workspaceId));
}

async function withWorkspaceLock<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const previous = workspaceLocks.get(workspaceId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);

  workspaceLocks.set(workspaceId, next);

  try {
    return await next;
  } finally {
    if (workspaceLocks.get(workspaceId) === next) {
      workspaceLocks.delete(workspaceId);
    }
  }
}

async function readWorkspaceReviews(workspaceId: string): Promise<AiReviewDocument[]> {
  try {
    const raw = await readFile(filePathFor(workspaceId), "utf8");
    const parsed = workspaceFileSchema.safeParse(JSON.parse(raw));

    return parsed.success ? parsed.data.reviews : [];
  } catch {
    return [];
  }
}

async function writeWorkspaceReviews(
  workspaceId: string,
  reviews: AiReviewDocument[],
): Promise<void> {
  await mkdir(storeDir, { recursive: true });
  const target = filePathFor(workspaceId);
  const temp = `${target}.${randomUUID()}.tmp`;
  const trimmed = reviews.slice(0, maxReviewsPerWorkspace);

  await writeFile(temp, `${JSON.stringify({ reviews: trimmed }, null, 2)}\n`, "utf8");
  await rename(temp, target);

  eventVersion += 1;
  const payload: WatchEvent = { version: eventVersion, reviews: trimmed };
  const listeners = listenersByWorkspace.get(workspaceId);

  if (listeners !== undefined) {
    for (const listener of listeners) {
      listener(payload);
    }
  }
}

function buildAnnotation(
  input: AnnotationInput,
  now: number,
  existing?: ReviewAnnotation,
): ReviewAnnotation {
  const startLine = input.startLine;
  const endLine =
    startLine === undefined
      ? undefined
      : Math.max(startLine, input.endLine ?? startLine);

  return {
    id: input.id?.trim() || existing?.id || `ann_${randomUUID().slice(0, 8)}`,
    sectionId: input.sectionId.trim(),
    path: normalizePath(input.path.trim()),
    side: input.side ?? existing?.side ?? "new",
    ...(startLine !== undefined ? { startLine } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(input.title !== undefined && input.title.trim().length > 0
      ? { title: input.title.trim() }
      : {}),
    body: input.body,
    category: input.category ?? existing?.category ?? "explanation",
    ...(input.order !== undefined
      ? { order: input.order }
      : existing?.order !== undefined
        ? { order: existing.order }
        : {}),
    resolved: input.resolved ?? existing?.resolved ?? false,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    replies: existing?.replies ?? [],
  };
}

function findTargetReviewIndex(
  reviews: readonly AiReviewDocument[],
  reviewId: string | undefined,
  sourceAgentId: string | null,
): number {
  if (reviewId !== undefined) {
    return reviews.findIndex((item) => item.id === reviewId);
  }

  if (sourceAgentId !== null) {
    const byAgent = reviews.findIndex((item) => item.sourceAgentId === sourceAgentId);

    if (byAgent !== -1) {
      return byAgent;
    }
  }

  return -1;
}

export async function publishAiReview(input: PublishReviewInput): Promise<AiReviewDocument> {
  return withWorkspaceLock(input.workspaceId, async () => {
    const now = Date.now();
    const reviews = await readWorkspaceReviews(input.workspaceId);
    const existingIndex = findTargetReviewIndex(reviews, input.reviewId, input.sourceAgentId);
    const existing = existingIndex === -1 ? undefined : reviews[existingIndex];
    const replace = input.replace ?? true;

    const existingAnnotationsById = new Map(
      (existing?.annotations ?? []).map((ann) => [ann.id, ann] as const),
    );

    const normalizedSections = input.sections.map(normalizeSection);
    let sections: ReviewSection[];

    if (replace || existing === undefined) {
      sections = normalizedSections;
    } else {
      const merged = new Map(existing.sections.map((sec) => [sec.id, sec] as const));

      for (const sec of normalizedSections) {
        merged.set(sec.id, sec);
      }

      sections = [...merged.values()];
    }

    const builtIncoming = input.annotations.map((ann) =>
      buildAnnotation(
        ann,
        now,
        ann.id !== undefined ? existingAnnotationsById.get(ann.id) : undefined,
      ),
    );

    let annotations: ReviewAnnotation[];

    if (replace || existing === undefined) {
      annotations = builtIncoming;
    } else {
      const merged = new Map(existing.annotations.map((ann) => [ann.id, ann] as const));

      for (const ann of builtIncoming) {
        merged.set(ann.id, ann);
      }

      annotations = [...merged.values()];
    }

    const doc: AiReviewDocument = {
      id: input.reviewId?.trim() || existing?.id || `rev_${randomUUID().slice(0, 8)}`,
      workspaceId: input.workspaceId,
      sourceAgentId: input.sourceAgentId ?? existing?.sourceAgentId ?? null,
      sourceAgentTitle: input.sourceAgentTitle ?? existing?.sourceAgentTitle ?? null,
      title: input.title.trim(),
      summary: input.summary,
      sections,
      annotations,
      lineComments: existing?.lineComments ?? [],
      generalReplies: existing?.generalReplies ?? [],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const rest = reviews.filter((item) => item.id !== doc.id);
    const updated = [doc, ...rest];

    await writeWorkspaceReviews(input.workspaceId, updated);

    return doc;
  });
}

export async function updateAiReview(input: UpdateReviewInput): Promise<AiReviewDocument> {
  return withWorkspaceLock(input.workspaceId, async () => {
    const now = Date.now();
    const reviews = await readWorkspaceReviews(input.workspaceId);
    const existingIndex =
      findTargetReviewIndex(reviews, input.reviewId, input.sourceAgentId) !== -1
        ? findTargetReviewIndex(reviews, input.reviewId, input.sourceAgentId)
        : reviews.length > 0
          ? 0
          : -1;

    const existing = existingIndex === -1 ? undefined : reviews[existingIndex];

    if (existing === undefined) {
      throw new Error("No active review found for this workspace. Call code_review_publish first.");
    }

    const sectionMap = new Map(existing.sections.map((sec) => [sec.id, sec] as const));

    for (const sec of input.upsertSections ?? []) {
      const normalized = normalizeSection(sec);

      sectionMap.set(normalized.id, normalized);
    }

    const annotationMap = new Map(existing.annotations.map((ann) => [ann.id, ann] as const));

    for (const removeId of input.removeAnnotationIds ?? []) {
      annotationMap.delete(removeId);
    }

    for (const annInput of input.upsertAnnotations ?? []) {
      const prev = annInput.id !== undefined ? annotationMap.get(annInput.id) : undefined;
      const built = buildAnnotation(annInput, now, prev);

      annotationMap.set(built.id, built);
    }

    const lineCommentMap = new Map(existing.lineComments.map((cmt) => [cmt.id, cmt] as const));

    const appendAgentReplyToAnnotation = (
      target: ReviewAnnotation,
      body: string,
      resolve: boolean | undefined,
    ) => {
      const nextReply: ThreadReply = {
        id: `rep_${randomUUID().slice(0, 8)}`,
        author: "agent",
        body,
        createdAt: now,
        status: "sent",
      };

      // If an already-resolved item gets a new AI reply, reopen it so gray styling and checkmark
      // are cancelled until the user confirms again; for unresolved items honor `resolve`.
      const nextResolved = target.resolved ? false : (resolve ?? false);

      annotationMap.set(target.id, {
        ...target,
        resolved: nextResolved,
        updatedAt: now,
        replies: [...target.replies, nextReply],
      });
    };

    const appendAgentReplyToComment = (
      target: LineComment,
      body: string,
      resolve: boolean | undefined,
    ) => {
      const nextReply: ThreadReply = {
        id: `rep_${randomUUID().slice(0, 8)}`,
        author: "agent",
        body,
        createdAt: now,
        status: "sent",
      };
      const wasResolved = target.resolved === true;
      const nextResolved = wasResolved ? false : (resolve ?? false);

      lineCommentMap.set(target.id, {
        ...target,
        status: "sent",
        resolved: nextResolved,
        updatedAt: now,
        replies: [...(target.replies ?? []), nextReply],
      });
    };

    for (const reply of input.aiReplies ?? []) {
      const targetAnn = annotationMap.get(reply.annotationId);

      if (targetAnn !== undefined) {
        appendAgentReplyToAnnotation(targetAnn, reply.body, reply.resolve);
        continue;
      }

      const targetCmt = lineCommentMap.get(reply.annotationId);

      if (targetCmt !== undefined) {
        appendAgentReplyToComment(targetCmt, reply.body, reply.resolve);
      }
    }

    for (const reply of input.commentReplies ?? []) {
      const targetCmt = lineCommentMap.get(reply.commentId);

      if (targetCmt !== undefined) {
        appendAgentReplyToComment(targetCmt, reply.body, reply.resolve);
        continue;
      }

      const targetAnn = annotationMap.get(reply.commentId);

      if (targetAnn !== undefined) {
        appendAgentReplyToAnnotation(targetAnn, reply.body, reply.resolve);
      }
    }

    const nextGeneralReplies =
      input.globalReply !== undefined && input.globalReply.trim().length > 0
        ? [
            ...existing.generalReplies,
            {
              id: `rep_${randomUUID().slice(0, 8)}`,
              author: "agent" as const,
              body: input.globalReply.trim(),
              createdAt: now,
              status: "sent" as const,
            },
          ]
        : existing.generalReplies;

    const doc: AiReviewDocument = {
      ...existing,
      sourceAgentId: input.sourceAgentId ?? existing.sourceAgentId,
      sourceAgentTitle: input.sourceAgentTitle ?? existing.sourceAgentTitle,
      title: input.title?.trim() || existing.title,
      summary: input.summary ?? existing.summary,
      sections: [...sectionMap.values()],
      annotations: [...annotationMap.values()],
      lineComments: [...lineCommentMap.values()],
      generalReplies: nextGeneralReplies,
      updatedAt: now,
    };

    const rest = reviews.filter((item) => item.id !== doc.id);

    await writeWorkspaceReviews(input.workspaceId, [doc, ...rest]);

    return doc;
  });
}

export async function clearAiReview(
  workspaceId: string,
  reviewId?: string,
  sourceAgentId?: string | null,
): Promise<{ removedId: string | null }> {
  return withWorkspaceLock(workspaceId, async () => {
    const reviews = await readWorkspaceReviews(workspaceId);
    const index = findTargetReviewIndex(reviews, reviewId, sourceAgentId ?? null);
    const target = index === -1 ? undefined : reviews[index];

    if (target === undefined) {
      return { removedId: null };
    }

    await writeWorkspaceReviews(
      workspaceId,
      reviews.filter((item) => item.id !== target.id),
    );

    return { removedId: target.id };
  });
}

export async function listAiReviews({
  workspaceId,
}: RpcInput<typeof aiReviewListRpc>): Promise<RpcOutput<typeof aiReviewListRpc>> {
  const reviews = await readWorkspaceReviews(workspaceId);

  return { reviews };
}

export async function watchAiReviews(
  { workspaceId }: SubscriptionInput<typeof aiReviewWatchRpc>,
  { push, signal }: PluginSubscriptionContext<SubscriptionEvent<typeof aiReviewWatchRpc>>,
): Promise<() => void> {
  const send = (event: WatchEvent): void => {
    if (!signal.aborted) {
      void push(event).catch(() => {});
    }
  };

  let set = listenersByWorkspace.get(workspaceId);

  if (set === undefined) {
    set = new Set();
    listenersByWorkspace.set(workspaceId, set);
  }

  const listener: WatchListener = (event) => {
    send(event);
  };

  set.add(listener);

  const cleanup = (): void => {
    const current = listenersByWorkspace.get(workspaceId);

    if (current !== undefined) {
      current.delete(listener);

      if (current.size === 0) {
        listenersByWorkspace.delete(workspaceId);
      }
    }
  };

  signal.addEventListener("abort", cleanup, { once: true });

  const initial = await readWorkspaceReviews(workspaceId);

  send({ version: eventVersion, reviews: initial });

  return cleanup;
}

function applyReplyAction(
  review: AiReviewDocument,
  action: AiReviewReplyAction,
  now: number,
): { review: AiReviewDocument; createdId?: string } {
  switch (action.kind) {
    case "set-annotation-draft": {
      const trimmed = action.body.trim();
      let draftId: string | undefined;

      const nextAnnotations = review.annotations.map((ann) => {
        if (ann.id !== action.annotationId) {
          return ann;
        }

        const existingDraft = ann.replies.find(
          (rep) => rep.author === "user" && rep.status === "draft",
        );

        if (trimmed.length === 0) {
          if (existingDraft === undefined) {
            return ann;
          }

          return {
            ...ann,
            updatedAt: now,
            replies: ann.replies.filter(
              (rep) => !(rep.author === "user" && rep.status === "draft"),
            ),
          };
        }

        if (existingDraft !== undefined) {
          draftId = existingDraft.id;

          return {
            ...ann,
            updatedAt: now,
            replies: ann.replies.map((rep) =>
              rep.id === existingDraft.id ? { ...rep, body: trimmed } : rep,
            ),
          };
        }

        draftId = `rep_${randomUUID().slice(0, 8)}`;

        return {
          ...ann,
          updatedAt: now,
          replies: [
            ...ann.replies,
            {
              id: draftId,
              author: "user" as const,
              body: trimmed,
              createdAt: now,
              status: "draft" as const,
            },
          ],
        };
      });

      return {
        ...(draftId !== undefined ? { createdId: draftId } : {}),
        review: {
          ...review,
          updatedAt: now,
          annotations: nextAnnotations,
        },
      };
    }

    case "add-annotation-reply": {
      const replyId = `rep_${randomUUID().slice(0, 8)}`;
      const nextReply: ThreadReply = {
        id: replyId,
        author: "user",
        body: action.body,
        createdAt: now,
        status: "draft",
      };

      return {
        createdId: replyId,
        review: {
          ...review,
          updatedAt: now,
          annotations: review.annotations.map((ann) =>
            ann.id === action.annotationId
              ? { ...ann, updatedAt: now, replies: [...ann.replies, nextReply] }
              : ann,
          ),
        },
      };
    }

    case "edit-annotation-reply": {
      return {
        review: {
          ...review,
          updatedAt: now,
          annotations: review.annotations.map((ann) =>
            ann.id === action.annotationId
              ? {
                  ...ann,
                  updatedAt: now,
                  replies: ann.replies.map((rep) =>
                    rep.id === action.replyId && rep.status === "draft"
                      ? { ...rep, body: action.body }
                      : rep,
                  ),
                }
              : ann,
          ),
        },
      };
    }

    case "delete-annotation-reply": {
      return {
        review: {
          ...review,
          updatedAt: now,
          annotations: review.annotations.map((ann) =>
            ann.id === action.annotationId
              ? {
                  ...ann,
                  updatedAt: now,
                  replies: ann.replies.filter((rep) => rep.id !== action.replyId),
                }
              : ann,
          ),
        },
      };
    }

    case "toggle-resolved": {
      return {
        review: {
          ...review,
          updatedAt: now,
          annotations: review.annotations.map((ann) =>
            ann.id === action.annotationId
              ? { ...ann, resolved: action.resolved, updatedAt: now }
              : ann,
          ),
        },
      };
    }

    case "add-line-comment": {
      const commentId = `cmt_${randomUUID().slice(0, 8)}`;
      const nextComment: LineComment = {
        id: commentId,
        sectionId: action.sectionId,
        path: normalizePath(action.path),
        side: action.side,
        startLine: action.startLine,
        endLine: Math.max(action.startLine, action.endLine),
        body: action.body,
        createdAt: now,
        status: "draft",
      };

      return {
        createdId: commentId,
        review: {
          ...review,
          updatedAt: now,
          lineComments: [...review.lineComments, nextComment],
        },
      };
    }

    case "edit-line-comment": {
      return {
        review: {
          ...review,
          updatedAt: now,
          lineComments: review.lineComments.map((item) =>
            item.id === action.commentId && item.status === "draft"
              ? { ...item, body: action.body }
              : item,
          ),
        },
      };
    }

    case "delete-line-comment": {
      return {
        review: {
          ...review,
          updatedAt: now,
          lineComments: review.lineComments.filter((item) => item.id !== action.commentId),
        },
      };
    }

    case "toggle-line-comment-resolved": {
      return {
        review: {
          ...review,
          updatedAt: now,
          lineComments: review.lineComments.map((item) =>
            item.id === action.commentId
              ? { ...item, resolved: action.resolved, updatedAt: now }
              : item,
          ),
        },
      };
    }

    case "set-line-comment-draft": {
      const trimmed = action.body.trim();
      let draftId: string | undefined;

      const nextComments = review.lineComments.map((cmt) => {
        if (cmt.id !== action.commentId) {
          return cmt;
        }

        const replies = cmt.replies ?? [];
        const existingDraft = replies.find(
          (rep) => rep.author === "user" && rep.status === "draft",
        );

        if (trimmed.length === 0) {
          if (existingDraft === undefined) {
            return cmt;
          }

          return {
            ...cmt,
            updatedAt: now,
            replies: replies.filter(
              (rep) => !(rep.author === "user" && rep.status === "draft"),
            ),
          };
        }

        if (existingDraft !== undefined) {
          draftId = existingDraft.id;

          return {
            ...cmt,
            updatedAt: now,
            replies: replies.map((rep) =>
              rep.id === existingDraft.id ? { ...rep, body: trimmed } : rep,
            ),
          };
        }

        draftId = `rep_${randomUUID().slice(0, 8)}`;

        return {
          ...cmt,
          updatedAt: now,
          replies: [
            ...replies,
            {
              id: draftId,
              author: "user" as const,
              body: trimmed,
              createdAt: now,
              status: "draft" as const,
            },
          ],
        };
      });

      return {
        ...(draftId !== undefined ? { createdId: draftId } : {}),
        review: {
          ...review,
          updatedAt: now,
          lineComments: nextComments,
        },
      };
    }

    case "delete-line-comment-reply": {
      return {
        review: {
          ...review,
          updatedAt: now,
          lineComments: review.lineComments.map((cmt) =>
            cmt.id === action.commentId
              ? {
                  ...cmt,
                  updatedAt: now,
                  replies: (cmt.replies ?? []).filter((rep) => rep.id !== action.replyId),
                }
              : cmt,
          ),
        },
      };
    }
  }
}

export async function handleAiReviewReply({
  workspaceId,
  reviewId,
  action,
}: RpcInput<typeof aiReviewReplyRpc>): Promise<RpcOutput<typeof aiReviewReplyRpc>> {
  return withWorkspaceLock(workspaceId, async () => {
    const reviews = await readWorkspaceReviews(workspaceId);
    const existing = reviews.find((item) => item.id === reviewId);

    if (existing === undefined) {
      throw new Error(`Review ${reviewId} not found.`);
    }

    const result = applyReplyAction(existing, action, Date.now());
    const updated = reviews.map((item) => (item.id === reviewId ? result.review : item));

    await writeWorkspaceReviews(workspaceId, updated);

    return result;
  });
}

export async function handleAiReviewMarkSent({
  workspaceId,
  reviewId,
  replyIds,
  commentIds,
  generalMessage,
}: RpcInput<typeof aiReviewMarkSentRpc>): Promise<RpcOutput<typeof aiReviewMarkSentRpc>> {
  return withWorkspaceLock(workspaceId, async () => {
    const reviews = await readWorkspaceReviews(workspaceId);
    const existing = reviews.find((item) => item.id === reviewId);

    if (existing === undefined) {
      throw new Error(`Review ${reviewId} not found.`);
    }

    const sentReplies = new Set(replyIds);
    const sentComments = new Set(commentIds);
    const now = Date.now();
    const trimmedGeneral = generalMessage?.trim();

    const nextGeneralReplies: ThreadReply[] =
      trimmedGeneral !== undefined && trimmedGeneral.length > 0
        ? [
            ...existing.generalReplies,
            {
              id: `rep_${randomUUID().slice(0, 8)}`,
              author: "user",
              body: trimmedGeneral,
              createdAt: now,
              status: "sent",
            },
          ]
        : existing.generalReplies;

    const updatedReview: AiReviewDocument = {
      ...existing,
      updatedAt: now,
      annotations: existing.annotations.map((ann) => {
        const hasNewlySent = ann.replies.some((rep) => sentReplies.has(rep.id));

        return {
          ...ann,
          ...(hasNewlySent ? { resolved: false, updatedAt: now } : {}),
          replies: ann.replies.map((rep) =>
            sentReplies.has(rep.id) ? { ...rep, status: "sent" } : rep,
          ),
        };
      }),
      lineComments: existing.lineComments.map((cmt) => {
        const commentSent = sentComments.has(cmt.id);
        const existingReplies = cmt.replies ?? [];
        const replySent = existingReplies.some((rep) => sentReplies.has(rep.id));

        if (!commentSent && !replySent) {
          return cmt;
        }

        return {
          ...cmt,
          status: "sent",
          resolved: false,
          updatedAt: now,
          ...(existingReplies.length > 0
            ? {
                replies: existingReplies.map((rep) =>
                  sentReplies.has(rep.id) ? { ...rep, status: "sent" } : rep,
                ),
              }
            : {}),
        };
      }),
      generalReplies: nextGeneralReplies,
    };

    await writeWorkspaceReviews(
      workspaceId,
      reviews.map((item) => (item.id === reviewId ? updatedReview : item)),
    );

    return { review: updatedReview };
  });
}

export async function handleAiReviewDelete({
  workspaceId,
  reviewId,
}: RpcInput<typeof aiReviewDeleteRpc>): Promise<RpcOutput<typeof aiReviewDeleteRpc>> {
  const { removedId } = await clearAiReview(workspaceId, reviewId);

  return { deleted: removedId !== null };
}
