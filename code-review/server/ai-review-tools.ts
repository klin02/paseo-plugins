import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginServerContext,
  type PluginSettings,
} from "@getpaseo/plugin/server";
import { z } from "zod";

import {
  annotationCategorySchema,
  diffSourceSchema,
  reviewSectionSchema,
} from "../shared/ai-review";
import {
  buildVerificationDelegationPrompt,
  verificationDelegationOf,
  type VerificationDelegationConfig,
  type viewSettings,
} from "../shared/settings";
import { clearAiReview, publishAiReview, updateAiReview } from "./ai-review-store";

const annotationInputSchema = z.object({
  id: z.string().min(1).optional().describe("Optional stable ID so later updates preserve replies"),
  sectionId: z.string().min(1).describe("Must match one of sections[].id"),
  path: z.string().min(1).describe("File path relative to that section's directory"),
  side: z.enum(["new", "old"]).optional().describe("Defaults to 'new'"),
  startLine: z
    .int()
    .positive()
    .optional()
    .describe("1-based start line in the diff; omit for a file-level overview card"),
  endLine: z.int().positive().optional().describe("1-based end line; defaults to startLine"),
  title: z.string().optional().describe("Short heading for this explanation card"),
  body: z.string().min(1).describe("Markdown explanation of why and how this code changed"),
  category: annotationCategorySchema
    .optional()
    .describe("explanation | design | risk | question | todo"),
  order: z.int().positive().optional().describe("Optional walkthrough step order (1, 2, 3...)"),
  resolved: z.boolean().optional(),
});

const publishTool = defineAgentTool({
  name: "code_review_publish",
  title: "Publish local Code Review",
  description:
    "Publish or replace an explained code review in Paseo's local Code Review panel. " +
    "Group each modified subdirectory/repository into its own section (with source: working, staged, unstaged, commit, range, or patch) " +
    "and attach Markdown explanations anchored to file paths and line ranges. Strictly local; never posts to GitHub.",
  input: z.object({
    reviewId: z.string().min(1).optional().describe("Optional review ID to update in place"),
    title: z.string().min(1).describe("Concise title for this review"),
    summary: z
      .string()
      .describe(
        "Concise, high-level structured Markdown overview of the entire change using short bullet points—typically covering **问题/背景** (what problem or goal is solved), **做法** (overall approach and touched modules), and **效果/验证** (expected effect, impact, or test status). Keep it scannable; put code-level details in `annotations`.",
      ),
    sections: z
      .array(reviewSectionSchema)
      .min(1)
      .describe(
        "Subdirectories or change scopes to inspect separately. Use relative directory paths from the workspace root (e.g. 'XiangShan', 'difftest', '.'). " +
          "When changes correspond to a PR, set `prUrl` (e.g. 'https://github.com/owner/repo/pull/123') so the user can open it in the browser with one click. " +
          "When changes live in a git worktree or local branch, also set `git: { worktree?, branch?, baseBranch? }` (e.g. `{ worktree: 'worktrees/my-wt/XiangShan', branch: 'feat/x', baseBranch: 'origin/master' }`) so Code Review can list and inspect each commit on your feature branch directly inside that section (without scanning unrelated worktrees or untracked files).",
      ),
    annotations: z
      .array(annotationInputSchema)
      .describe("Explanations shown directly beside the diff hunks or at file level"),
    replace: z
      .boolean()
      .optional()
      .describe("Default true (replace sections/annotations while preserving existing replies by ID); false merges"),
  }),
  async execute(input, { agent }) {
    if (agent.workspaceId === null) {
      return {
        isError: true,
        text: "Cannot publish code review: this agent is not attached to a Paseo workspace.",
      };
    }

    const doc = await publishAiReview({
      workspaceId: agent.workspaceId,
      sourceAgentId: agent.id,
      sourceAgentTitle: agent.title,
      reviewId: input.reviewId,
      title: input.title,
      summary: input.summary,
      sections: input.sections,
      annotations: input.annotations,
      replace: input.replace,
    });

    const sectionList = doc.sections.map((s) => `${s.label} (${s.directory})`).join(", ");

    return {
      text:
        `Published local Code Review "${doc.title}" (reviewId: ${doc.id}) with ` +
        `${String(doc.sections.length)} section(s) [${sectionList}] and ` +
        `${String(doc.annotations.length)} explanation(s). The user can now inspect each subdirectory and reply in the Code Review panel. ` +
        `Start your brief main-chat reply with "[Code Review] " (1-2 lines) so it folds cleanly in the main chat.`,
      structuredContent: {
        reviewId: doc.id,
        sectionIds: doc.sections.map((s) => s.id),
        annotationIds: doc.annotations.map((a) => ({ id: a.id, path: a.path, title: a.title })),
      },
    };
  },
});

const updateTool = defineAgentTool({
  name: "code_review_update",
  title: "Update local Code Review",
  description:
    "Incrementally update the active local Code Review: upsert sections/explanations, reply to user feedback inside existing explanation cards (aiReplies), standalone line comments (commentReplies), or the global thread (globalReply), and mark resolved items.",
  input: z.object({
    reviewId: z.string().min(1).optional().describe("Optional review ID; defaults to this agent's active review"),
    title: z.string().min(1).optional(),
    summary: z
      .string()
      .optional()
      .describe(
        "Optional updated high-level structured Markdown overview (concise bullets: 问题/背景, 做法, 效果/验证)",
      ),
    upsertSections: z.array(reviewSectionSchema).optional(),
    upsertAnnotations: z.array(annotationInputSchema).optional(),
    removeAnnotationIds: z.array(z.string().min(1)).optional(),
    aiReplies: z
      .array(
        z.object({
          annotationId: z.string().min(1),
          body: z.string().min(1),
          resolve: z.boolean().optional(),
        }),
      )
      .optional()
      .describe("Add AI follow-up answers inside existing explanation threads"),
    commentReplies: z
      .array(
        z.object({
          commentId: z.string().min(1),
          body: z.string().min(1),
          resolve: z.boolean().optional().describe("Set true once the standalone line comment is resolved"),
        }),
      )
      .optional()
      .describe("Add AI answers to user standalone line comments (commentId: cmt_...) and mark them resolved when addressed"),
    globalReply: z
      .string()
      .min(1)
      .optional()
      .describe("Add an AI follow-up answer to the review's global discussion thread"),
  }),
  async execute(input, { agent }) {
    if (agent.workspaceId === null) {
      return {
        isError: true,
        text: "Cannot update code review: this agent is not attached to a Paseo workspace.",
      };
    }

    const doc = await updateAiReview({
      workspaceId: agent.workspaceId,
      sourceAgentId: agent.id,
      sourceAgentTitle: agent.title,
      reviewId: input.reviewId,
      title: input.title,
      summary: input.summary,
      upsertSections: input.upsertSections,
      upsertAnnotations: input.upsertAnnotations,
      removeAnnotationIds: input.removeAnnotationIds,
      aiReplies: input.aiReplies,
      commentReplies: input.commentReplies,
      globalReply: input.globalReply,
    });

    return {
      text:
        `Updated local Code Review "${doc.title}" (${doc.id}): ${String(doc.sections.length)} section(s), ${String(doc.annotations.length)} explanation(s). ` +
        `Start your brief main-chat reply with "[Code Review] " (1-2 lines) so it folds cleanly in the main chat.`,
      structuredContent: { reviewId: doc.id },
    };
  },
});

const clearTool = defineAgentTool({
  name: "code_review_clear",
  title: "Clear local Code Review",
  description: "Remove a local Code Review from the workspace's Code Review panel.",
  input: z.object({
    reviewId: z.string().min(1).optional().describe("Optional review ID; defaults to this agent's active review"),
  }),
  async execute(input, { agent }) {
    if (agent.workspaceId === null) {
      return { isError: true, text: "This agent has no Paseo workspace." };
    }

    const { removedId } = await clearAiReview(agent.workspaceId, input.reviewId, agent.id);

    return {
      text:
        removedId === null
          ? "No matching local Code Review to remove."
          : `Removed local Code Review ${removedId}.`,
    };
  },
});

const allTools: readonly AgentToolDefinition[] = [publishTool, updateTool, clearTool];

const baseReviewInstruction =
  "Local Code Review panel is available via `code_review_publish` and `code_review_update`. " +
  "When the user asks you to explain, present, or review code modifications (especially across multiple subdirectories or git worktrees), " +
  "call `code_review_publish` with: (1) a concise, high-level bulleted `summary` structured by **问题/背景** (problem/goal), **做法** (key approach), and **效果/验证** (outcome/verification); " +
  "(2) one `section` per modified subdirectory, setting `directory`, optional `prUrl` if there is a PR URL for that repo, and `source` — prefer live git `source: { kind: 'range', from: '<baseBranch>', to: 'WORKTREE' }` when reviewing a checked-out local dev worktree (or `to: '<localBranch>'` for another local branch, or `working` for uncommitted edits; use `patch` only when no local git repo/worktree is accessible) so diffs and commits auto-sync whenever files or commits change; " +
  "and whenever working in a git worktree or local branch, ALWAYS populate `git: { worktree, branch, baseBranch }` with the actual local worktree path (relative to workspace root or absolute), the local development branch name (not literal 'HEAD'), and the PR base branch (e.g. 'origin/master') so the Code Review panel immediately displays `baseBranch..branch`, the PR diff scale (`files/+added/-removed`), and every commit on that branch with zero directory scanning; " +
  "and (3) concise line-anchored `annotations` explaining the why/how. " +
  "When the user sends feedback from the Code Review panel (including multiple merged items or reminders of earlier unanswered feedback), address all pending points together and call `code_review_update` once (using `aiReplies` for every relevant `annotationId`, `commentReplies` with `resolve: true` once solved for standalone line comments `commentId`, `globalReply`, and/or updated `summary`/annotations). " +
  "Always start your main-chat reply for a Code Review publish/update turn with `[Code Review] ` followed by 1-2 brief lines stating the conclusion/result and reminding the user to inspect details in the Code Review panel, so Paseo folds the reply cleanly in the main chat without repeating full explanations.";

export function buildReviewSystemInstruction(delegation: VerificationDelegationConfig): string {
  const delegationLine = buildVerificationDelegationPrompt(delegation);

  return delegationLine === null
    ? baseReviewInstruction
    : `${baseReviewInstruction}\n\n${delegationLine}`;
}

export function registerAiReviewAgentTools(
  server: PluginServerContext,
  settings?: PluginSettings<typeof viewSettings.schema>,
): void {
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose !== "interactive" || request.workspaceId === null) {
      return;
    }

    const disabled = new Set(request.capabilities.disabledTools);
    const enabledTools = request.capabilities.tools
      ? allTools.filter((tool) => !disabled.has(tool.name))
      : [];

    if (enabledTools.length === 0 && !request.capabilities.appendSystemPrompt) {
      return;
    }

    let delegation = verificationDelegationOf({});

    if (settings !== undefined) {
      const readState = await settings.read().catch(() => null);

      if (readState?.status === "ready") {
        delegation = verificationDelegationOf(readState.values);
      }
    }

    const instruction = buildReviewSystemInstruction(delegation);

    return {
      ...request,
      ...(enabledTools.length > 0 ? { tools: [...request.tools, ...enabledTools] } : {}),
      ...(request.capabilities.appendSystemPrompt && enabledTools.length > 0
        ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), instruction] }
        : {}),
    };
  });
}

// Re-export schema for tests.
export { diffSourceSchema };
