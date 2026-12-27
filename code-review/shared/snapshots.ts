import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

import { hash } from "./comparison";
import { hideWhitespace } from "./diff";
import { marks } from "./review";

// Keeps the worktree as it is, as a review of it is about to be sent, for the changes since to be
// read from.
export const keepWorktreeRpc = defineRpc({
  name: "worktree.keep",
  input: z.object({ directory: z.string() }),
  // The tree it's kept as, by its hash, of every file git doesn't ignore.
  output: z.object({ tree: hash }),
});

// Has the worktree kept as the tree be the one the changes since go from, once the review it was
// kept for has been sent: one that isn't sent takes the place of none reviewed before it.
export const keepReviewedRpc = defineRpc({
  name: "worktree.keep-reviewed",
  input: z.object({ directory: z.string(), tree: hash }),
  // Whether it's kept.
  output: z.object({ kept: z.boolean() }),
});

const paths = z.array(z.string());

export const reviewedRpc = defineRpc({
  name: "worktree.reviewed",
  input: z.object({
    directory: z.string(),
    // The tree the worktree was kept as, as the last review was sent of it, if one was.
    kept: hash.optional(),
    // The files marked as reviewed.
    marks,
  }),
  output: z.object({
    // The trees that what's changed since the last review goes between, which commits.files and
    // commits.diff take with the one kept, as they take two commits: from the one kept, but with
    // each file marked since, and changed after that, as it was marked, to the worktree as it is
    // now. None where the one kept no longer is, or never was in this worktree.
    since: z.object({ from: hash, now: hash }).nullable(),
    // The paths of the files that are as they were marked, in the worktree, in the index, and in the
    // commit HEAD is at.
    marked: z.object({ worktree: paths, index: paths, head: paths }),
  }),
});

export const markRpc = defineRpc({
  name: "worktree.mark",
  input: z.object({
    directory: z.string(),
    // The tree the worktree was kept as, as the last review was sent of it, if one was.
    kept: hash.optional(),
    // What the files' diffs go to: the worktree or the index, as an uncommitted diff on the side
    // does, or a commit or a tree, as a committed one does.
    to: z.union([
      z.object({ side: z.enum(["unstaged", "staged"]), hideWhitespace }),
      z.object({ commit: hash }),
    ]),
    // The files, each with the version of its diff shown, or null for one whose diff isn't, to mark
    // it as it is.
    files: z.array(z.object({ path: z.string(), version: z.string().nullable() })),
  }),
  // The marks of the files as they are now, which the review is then changed with, and the paths of
  // those whose uncommitted diffs have changed since they were read, which aren't marked.
  output: z.object({ marks, stale: paths }),
});
