import type { RpcOutput } from "@getpaseo/plugin";
import { createContext } from "react";

import type { CommittedFile } from "../shared/comparison";
import type { LastReviewed } from "../shared/kept-review";
import type { ReviewedWorktree } from "../shared/review";
import type { reviewedRpc } from "../shared/snapshots";
import type { SinceReview } from "./committed-files";
import type { Read } from "./compared-model";
import type { Comparison } from "./comparison";

// The changes since the last review, as read: null where there's no worktree reviewed to read them
// from.
export type SinceReviewRead = Read<SinceReview | null>;

// The tree of the worktree reviewed, if one is known to be.
export function treeReviewed(reviewed?: LastReviewed): string | undefined {
  // Stryker disable next-line ConditionalExpression,StringLiteral: "none" has no tree all the same.
  return reviewed === "none" ? undefined : reviewed?.tree;
}

const nothingReviewed: SinceReviewRead = { isPending: false, data: null, error: null };

// The changes since the last review, of the worktree reviewed, once it's known, and the trees they
// go between as their query has them, null where the worktree reviewed is no longer kept.
export function sinceReviewRead(
  reviewed: LastReviewed | undefined,
  since: RpcOutput<typeof reviewedRpc>["since"] | undefined,
  error: Error | null,
): SinceReviewRead {
  if (reviewed === "none" || since === null) {
    return nothingReviewed;
  }

  return reviewed === undefined || since === undefined
    ? { isPending: error === null, data: undefined, error }
    : { isPending: false, data: { reviewed, ...since }, error: null };
}

// The changes since the last review, as read, of what a tab compares, once that's read: none with a
// head other than the worktree, which is what was reviewed.
export function sinceReviewIn(
  comparison: Comparison | undefined,
  since: SinceReviewRead,
): SinceReviewRead {
  return (comparison?.head ?? null) === null ? since : nothingReviewed;
}

// Commits' row of the changes since the last review: how many files they change, or none where it
// has no row, as there's no worktree reviewed to read them from.
interface SinceReviewRow {
  count: number | undefined;
}

// The changes since the last review, as read, and Commits' row of them, once it's known.
export interface SinceReviewState {
  read: SinceReviewRead;
  row: SinceReviewRow | undefined;
}

export function sinceReviewRow(
  since: SinceReview | null | undefined,
  files: readonly CommittedFile[] | undefined,
): SinceReviewRow | undefined {
  if (since === null) {
    return { count: undefined };
  }

  return since === undefined || files === undefined ? undefined : { count: files.length };
}

// The worktree reviewed that the committed files the view shows changed since, if they're those,
// whose diffs go to the worktree as it is, whether or not what they change is committed.
export const SinceReviewContext = createContext<ReviewedWorktree | undefined>(undefined);
