import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

import { diff, hideWhitespace } from "./diff";

const positiveLine = z.int().positive();

export const diffSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("working") }),
  z.object({ kind: z.literal("staged") }),
  z.object({ kind: z.literal("unstaged") }),
  z.object({ kind: z.literal("commit"), commit: z.string().min(1) }),
  z.object({
    kind: z.literal("range"),
    from: z.string().min(1),
    to: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("patch"),
    patch: z.string(),
    fileContents: z.array(z.object({ path: z.string().min(1), text: z.string() })).optional(),
  }),
]);

export type DiffSource = z.infer<typeof diffSourceSchema>;

export const sectionGitTargetSchema = z.object({
  worktree: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  baseBranch: z.string().min(1).optional(),
});

export type SectionGitTarget = z.infer<typeof sectionGitTargetSchema>;

export const reviewSectionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  directory: z.string().min(1),
  source: diffSourceSchema,
  git: sectionGitTargetSchema.optional(),
  prUrl: z.string().min(1).optional(),
  files: z.array(z.string().min(1)).optional(),
  summary: z.string().optional(),
});

export type ReviewSection = z.infer<typeof reviewSectionSchema>;

export const annotationCategorySchema = z.enum([
  "explanation",
  "design",
  "risk",
  "question",
  "todo",
]);

export type AnnotationCategory = z.infer<typeof annotationCategorySchema>;

export const threadReplySchema = z.object({
  id: z.string().min(1),
  author: z.enum(["user", "agent"]),
  body: z.string().min(1),
  createdAt: z.int(),
  status: z.enum(["draft", "sent"]),
});

export type ThreadReply = z.infer<typeof threadReplySchema>;

export const reviewAnnotationSchema = z.object({
  id: z.string().min(1),
  sectionId: z.string().min(1),
  path: z.string().min(1),
  side: z.enum(["new", "old"]),
  startLine: positiveLine.optional(),
  endLine: positiveLine.optional(),
  title: z.string().optional(),
  body: z.string().min(1),
  category: annotationCategorySchema,
  order: z.int().positive().optional(),
  resolved: z.boolean(),
  createdAt: z.int(),
  updatedAt: z.int(),
  replies: z.array(threadReplySchema),
});

export type ReviewAnnotation = z.infer<typeof reviewAnnotationSchema>;

export const lineCommentSchema = z.object({
  id: z.string().min(1),
  sectionId: z.string().min(1),
  path: z.string().min(1),
  side: z.enum(["new", "old"]),
  startLine: positiveLine,
  endLine: positiveLine,
  body: z.string().min(1),
  createdAt: z.int(),
  updatedAt: z.int().optional(),
  status: z.enum(["draft", "sent"]),
  resolved: z.boolean().optional(),
  replies: z.array(threadReplySchema).optional(),
});

export type LineComment = z.infer<typeof lineCommentSchema>;

export const aiReviewDocumentSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  sourceAgentId: z.string().nullable(),
  sourceAgentTitle: z.string().nullable(),
  title: z.string().min(1),
  summary: z.string(),
  sections: z.array(reviewSectionSchema),
  annotations: z.array(reviewAnnotationSchema),
  lineComments: z.array(lineCommentSchema),
  generalReplies: z.array(threadReplySchema),
  createdAt: z.int(),
  updatedAt: z.int(),
});

export type AiReviewDocument = z.infer<typeof aiReviewDocumentSchema>;

export const fileStatusSchema = z.enum(["added", "modified", "deleted", "renamed"]);

export type FileStatus = z.infer<typeof fileStatusSchema>;

export const sectionFileDiffSchema = z.union([
  diff.extend({ path: z.string(), fileStatus: fileStatusSchema.optional() }),
  z.object({ path: z.string(), error: z.string() }),
]);

export type SectionFileDiff = z.infer<typeof sectionFileDiffSchema>;

export const aiReviewListRpc = defineRpc({
  name: "ai-review.list",
  input: z.object({ workspaceId: z.string().min(1) }),
  output: z.object({ reviews: z.array(aiReviewDocumentSchema) }),
});

export const aiReviewWatchRpc = defineSubscription({
  name: "ai-review.watch",
  input: z.object({ workspaceId: z.string().min(1) }),
  event: z.object({
    version: z.int().nonnegative(),
    reviews: z.array(aiReviewDocumentSchema),
  }),
});

export const reviewHunkLocationSchema = z.object({
  side: z.enum(["old", "new"]),
  line: positiveLine,
});

export type ReviewHunkLocation = z.infer<typeof reviewHunkLocationSchema>;

export const aiReviewSectionDiffRpc = defineRpc({
  name: "ai-review.section-diff",
  input: z.object({
    workspaceDirectory: z.string().min(1),
    section: reviewSectionSchema,
    hideWhitespace,
    commitHash: z.string().min(1).optional(),
    gitOverride: sectionGitTargetSchema.optional(),
    expandPaths: z.array(z.string().min(1)).optional(),
  }),
  output: z.object({
    resolvedDirectory: z.string(),
    files: z.array(sectionFileDiffSchema),
    error: z.string().optional(),
  }),
});

const reviewSearchHitSchema = reviewHunkLocationSchema.extend({
  sectionId: z.string(),
  path: z.string(),
  version: z.string(),
  hunkIndex: z.int().nonnegative(),
  column: z.int().nonnegative(),
  before: z.string(),
  match: z.string(),
  after: z.string(),
});

export type ReviewSearchHit = z.infer<typeof reviewSearchHitSchema>;
export const reviewSearchPageSize = 50;
export const reviewSearchMaxQueryLength = 256;

export const aiReviewSearchRpc = defineRpc({
  name: "ai-review.search",
  input: z.object({
    workspaceDirectory: z.string().min(1),
    sections: z.array(
      z.object({
        section: reviewSectionSchema,
        gitOverride: sectionGitTargetSchema.optional(),
      }),
    ),
    query: z.string().trim().min(1).max(reviewSearchMaxQueryLength),
    hideWhitespace,
    offset: z.int().nonnegative().default(0),
  }),
  output: z.object({
    hits: z.array(reviewSearchHitSchema),
    lineCount: z.int().nonnegative(),
    fileCount: z.int().nonnegative(),
    skippedFiles: z.int().nonnegative(),
    unavailableSections: z.array(z.string()),
  }),
});

export const aiReviewFileLinesRpc = defineRpc({
  name: "ai-review.file-lines",
  input: aiReviewSectionDiffRpc.input.omit({ expandPaths: true }).extend({
    path: z.string().min(1),
    version: z.string().optional(),
    startLine: positiveLine,
    limit: z.int().min(1).max(200),
  }),
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("read"),
      side: z.enum(["old", "new"]),
      totalLines: z.int().nonnegative(),
      lines: z.array(
        diff.shape.hunks.element.shape.lines.element.omit({ kind: true }).extend({
          number: positiveLine,
        }),
      ),
    }),
    z.object({
      status: z.literal("unavailable"),
      reason: z.string(),
    }),
  ]),
});

export const sectionCommitSchema = z.object({
  hash: z.string(),
  short: z.string(),
  subject: z.string(),
  author: z.string(),
  authoredAt: z.number().int(),
  parents: z.array(z.string()).optional(),
});

export type SectionCommit = z.infer<typeof sectionCommitSchema>;

export const sectionDiffStatsSchema = z.object({
  files: z.number().int().nonnegative(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
});

export type SectionDiffStats = z.infer<typeof sectionDiffStatsSchema>;

export const aiReviewSectionCommitsRpc = defineRpc({
  name: "ai-review.section-commits",
  input: z.object({
    workspaceDirectory: z.string().min(1),
    section: reviewSectionSchema,
    gitOverride: sectionGitTargetSchema.optional(),
    hideWhitespace,
  }),
  output: z.object({
    resolvedDirectory: z.string(),
    branch: z.string().optional(),
    baseRef: z.string().optional(),
    headRef: z.string().optional(),
    baseStats: sectionDiffStatsSchema.optional(),
    totalCommits: z.number().int().nonnegative().optional(),
    commits: z.array(sectionCommitSchema),
    error: z.string().optional(),
  }),
});

export const aiReviewReplyActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("set-annotation-draft"),
    annotationId: z.string().min(1),
    body: z.string(),
  }),
  z.object({
    kind: z.literal("add-annotation-reply"),
    annotationId: z.string().min(1),
    body: z.string().min(1),
  }),
  z.object({
    kind: z.literal("edit-annotation-reply"),
    annotationId: z.string().min(1),
    replyId: z.string().min(1),
    body: z.string().min(1),
  }),
  z.object({
    kind: z.literal("delete-annotation-reply"),
    annotationId: z.string().min(1),
    replyId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("toggle-resolved"),
    annotationId: z.string().min(1),
    resolved: z.boolean(),
  }),
  z.object({
    kind: z.literal("add-line-comment"),
    sectionId: z.string().min(1),
    path: z.string().min(1),
    side: z.enum(["new", "old"]),
    startLine: positiveLine,
    endLine: positiveLine,
    body: z.string().min(1),
  }),
  z.object({
    kind: z.literal("edit-line-comment"),
    commentId: z.string().min(1),
    body: z.string().min(1),
  }),
  z.object({
    kind: z.literal("delete-line-comment"),
    commentId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("toggle-line-comment-resolved"),
    commentId: z.string().min(1),
    resolved: z.boolean(),
  }),
  z.object({
    kind: z.literal("set-line-comment-draft"),
    commentId: z.string().min(1),
    body: z.string(),
  }),
  z.object({
    kind: z.literal("delete-line-comment-reply"),
    commentId: z.string().min(1),
    replyId: z.string().min(1),
  }),
]);

export type AiReviewReplyAction = z.infer<typeof aiReviewReplyActionSchema>;

export const aiReviewReplyRpc = defineRpc({
  name: "ai-review.reply",
  input: z.object({
    workspaceId: z.string().min(1),
    reviewId: z.string().min(1),
    action: aiReviewReplyActionSchema,
  }),
  output: z.object({
    review: aiReviewDocumentSchema,
    createdId: z.string().optional(),
  }),
});

export const aiReviewMarkSentRpc = defineRpc({
  name: "ai-review.mark-sent",
  input: z.object({
    workspaceId: z.string().min(1),
    reviewId: z.string().min(1),
    replyIds: z.array(z.string().min(1)),
    commentIds: z.array(z.string().min(1)),
    generalMessage: z.string().optional(),
  }),
  output: z.object({ review: aiReviewDocumentSchema }),
});

export const aiReviewDeleteRpc = defineRpc({
  name: "ai-review.delete",
  input: z.object({
    workspaceId: z.string().min(1),
    reviewId: z.string().min(1),
  }),
  output: z.object({ deleted: z.boolean() }),
});

export const gitRepoTargetInputSchema = z.object({
  label: z.string().optional(),
  directory: z.string().min(1),
  worktree: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  baseBranch: z.string().min(1).optional(),
  fromAi: z.boolean().optional(),
});

export type GitRepoTargetInput = z.infer<typeof gitRepoTargetInputSchema>;

export const workspaceGitRepoSchema = z.object({
  id: z.string(),
  label: z.string(),
  relativePath: z.string(),
  directory: z.string(),
  branch: z.string(),
  pickedHead: z.string().optional(),
  pickedBase: z.string().optional(),
  requestedRefLabel: z.string().optional(),
  fromAi: z.boolean().optional(),
  isWorktree: z.boolean().optional(),
});

export type WorkspaceGitRepo = z.infer<typeof workspaceGitRepoSchema>;

export const sectionPrLinkSchema = z.object({
  sectionId: z.string(),
  label: z.string(),
  url: z.string(),
});

export type SectionPrLink = z.infer<typeof sectionPrLinkSchema>;

export const aiReviewSectionLinksRpc = defineRpc({
  name: "ai-review.section-links",
  input: z.object({
    workspaceDirectory: z.string().min(1),
    sections: z.array(reviewSectionSchema),
    summary: z.string().optional(),
  }),
  output: z.object({
    links: z.array(sectionPrLinkSchema),
  }),
});

export const aiReviewGitReposRpc = defineRpc({
  name: "ai-review.git-repos",
  input: z.object({
    workspaceDirectory: z.string().min(1),
    targets: z.array(gitRepoTargetInputSchema).optional(),
    extraDirectories: z.array(z.string()).optional(),
    scanWorkspace: z.boolean().optional(),
  }),
  output: z.object({
    repos: z.array(workspaceGitRepoSchema),
  }),
});
