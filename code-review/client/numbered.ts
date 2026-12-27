import type { RpcOutput } from "@getpaseo/plugin";

import type { CommittedFile, committedDiffsRpc, committedNumberingRpc } from "../shared/comparison";
import type { diffRpc } from "../shared/diff";
import type { Committed } from "./committed-files";

type Diff = RpcOutput<typeof diffRpc>;

type Diffs = RpcOutput<typeof committedDiffsRpc>;

// How the review numbers the lines of committed files' diffs, by path, as read apart from them.
export type Numbered = RpcOutput<typeof committedNumberingRpc>["numbered"];

// The version of the committed files the review numbers the lines of, as its numbering is asked for:
// a commit's, or that of the worktree reviewed, which is the older one of their diffs, with the merge
// base, where they're to be numbered in that too. And the files, as listed.
export interface NumberedVersion {
  asked: { to: string; base?: string };
  older: boolean;
  files: readonly CommittedFile[];
}

// The version of the committed files whose lines the review numbers, while their diffs can be
// commented on: the commit they go to, or for the changes since the last review, the worktree reviewed
// they go from, as some of its lines HEAD may still have, or the merge base of the branch the review is
// of, `base`, if there's one. The lines of the worktree they go to need no numbering.
export function numberedVersion(
  committed: Committed | undefined,
  base?: string,
): NumberedVersion | undefined {
  if (committed?.between === undefined) {
    return undefined;
  }

  const { between, commentable, reviewed, files } = committed;

  if (commentable) {
    return { asked: { to: between.to }, older: false, files };
  }

  if (reviewed === undefined || between.from === null) {
    return undefined;
  }

  const to = between.from;

  return { asked: base === undefined ? { to } : { to, base }, older: true, files };
}

function numberedAt(path: string, numbered: Numbered): Numbered[number][1] | undefined {
  return numbered.find(([numberedPath]) => numberedPath === path)?.[1];
}

// How the review numbers the lines of the diffs of the files changed since the last review, as listed,
// by path, from how it numbers those of the files they go from, by the paths those had: none of one
// the uncommitted changes don't have at the path it's listed at, whose comments would be on another.
export function numberedSince(files: readonly CommittedFile[], numbered: Numbered): Numbered {
  return files.flatMap(({ path, renamedFrom }): Numbered => {
    const review = numberedAt(renamedFrom ?? path, numbered);

    return review?.path === path ? [[path, review]] : [];
  });
}

// The committed diff of the file at the path with how the review numbers its lines, where it
// numbers them, so that those HEAD has can be commented on.
export function numberedDiff<Read extends Diff>(
  diff: Read,
  path: string,
  numbered: Numbered,
): Read {
  const review = numberedAt(path, numbered);

  return review === undefined ? diff : { ...diff, review };
}

// The committed diffs read together, each with how the review numbers its lines, where it numbers
// them, but for those that couldn't be read.
export function numberedDiffs(read: Diffs, numbered: Numbered): Diffs {
  return {
    files: read.files.map((file) =>
      "error" in file ? file : numberedDiff(file, file.path, numbered),
    ),
  };
}
