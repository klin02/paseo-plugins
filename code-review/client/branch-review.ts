import type { RpcOutput } from "@getpaseo/plugin";

import type { branchReviewRpc } from "../shared/branch-review";
import { squeezed } from "../shared/placing";
import type { Versions } from "../shared/placing";
import { linesOf } from "./anchors";
import type { CommentTarget, MergeBase, ReviewComment } from "./comments";
import { numberLines } from "./lines";
import type { NumberedLine } from "./lines";
import { locate } from "./located";
import type { Located } from "./located";
import { numbered } from "./numbering";
import type { Numbering } from "./numbering";
import type { Side } from "./side-by-side";

// How the branch checked out changes the files comments are on, since it left its base.
export type Branch = NonNullable<RpcOutput<typeof branchReviewRpc>["branch"]>;

// Where the branch left the base the review has it against, null where it has none, and undefined
// while that's not read, or can't be.
export function reviewBaseOf(branch: Branch | null | undefined): MergeBase | null | undefined {
  return branch ? branch.mergeBase : branch;
}

// The lines of the file at the path where the branch left its base, null where it has no base, and
// undefined while that's not read, or can't be.
export function mergeBaseLines(
  branch: Branch | null | undefined,
  path: string,
): Versions["mergeBase"] {
  if (!branch) {
    return branch;
  }

  const file = branch.files.find((each) => each.path === path);

  return file === undefined ? undefined : { base: branch.mergeBase, lines: linesOf(file).old };
}

// The branch's diff of a file, with every line of the version in HEAD, and what it's of the branch
// against: the base, by its name, and the commit the branch left it at.
export interface BranchDiff extends Pick<Branch["files"][number], "hunks" | "contents"> {
  base: string;
  from: string;
}

// The branch's diff of the file at the path, if it goes to the version of the file in HEAD that the
// file's uncommitted diffs go from: it doesn't where HEAD has moved between the two being read, or
// the uncommitted changes have another of HEAD's files at the path.
export function branchDiff(
  branch: Branch | null | undefined,
  path: string,
  { head }: Versions,
): BranchDiff | undefined {
  const file = branch?.files.find((each) => each.path === path);

  if (!branch || file === undefined) {
    return undefined;
  }

  const { hunks, contents } = file;

  const goes = hunks
    .flatMap(numberLines)
    .every(
      ({ newNumber, text }) => newNumber === undefined || squeezed(text) === head?.[newNumber - 1],
    );

  return goes ? { base: branch.base, from: branch.mergeBase.commit, hunks, contents } : undefined;
}

// How a review of the branch against its base numbers the lines of the branch's diff: as it does. It
// goes from the commit the branch left its base at, where the review of the uncommitted changes has
// HEAD, to HEAD, where that has the worktree.
const asDiffed: Numbering = {
  head: { column: "old", number: (number) => number },
  // Stryker disable next-line StringLiteral: any column but the old one is read as the new one.
  worktree: { column: "new", number: (number) => number },
};

// A line's number in HEAD, on the old side, and in the worktree, on the new one, or not a number in
// one that doesn't have it.
type Numbers = Readonly<Record<Side, number>>;

// The number in the worktree of each line of HEAD's that has one, by its number in HEAD.
export type InWorktree = ReadonlyMap<number | undefined, number | undefined>;

// Where the worktree has each of HEAD's lines, by the lines of a diff of the uncommitted changes,
// each of the file's, as the diff numbers them.
export function inWorktreeBy(lines: readonly NumberedLine[], numbering: Numbering): InWorktree {
  return new Map(
    lines.map((line) => [numbered(line, "head", numbering), numbered(line, "worktree", numbering)]),
  );
}

// How many lines in a row, up to the one with the numbers, that one included, the uncommitted changes
// leave as HEAD has them.
function leftUpTo(last: Numbers, inWorktree: InWorktree): number {
  let count = 0;

  while (inWorktree.get(last.old - count) === last.new - count) {
    count += 1;
  }

  return count;
}

// The comment on its lines as HEAD numbers them, if the uncommitted changes leave all of them, from
// the first to the last, as HEAD has them, by where the last is in a diff of those changes.
function inHead(
  { target, line, numbering }: Located,
  inWorktree: InWorktree,
): ReviewComment | undefined {
  const { start, ...on } = target;

  const last = {
    old: Number(numbered(line, "head", numbering)),
    new: Number(numbered(line, "worktree", numbering)),
  };

  const before = start === undefined ? 0 : last[start.side] - start.line;

  if (before < leftUpTo(last, inWorktree)) {
    const comment = { ...on, side: "new", line: last.old } as const;

    return start === undefined
      ? comment
      : { ...comment, start: { ...start, side: "new", line: last.old - before } };
  }

  return undefined;
}

// Where the comment's line is in the branch's diff of its file, of a comment on lines as that numbers
// them.
function locatedIn(diff: BranchDiff, comment: ReviewComment): Located | undefined {
  return locate(diff, { path: comment.path, numbering: asDiffed }, comment);
}

// Where the comment's line is in the branch's diff of its file, if the branch added the line, and the
// uncommitted changes leave the comment's lines as it did, by where the line is in one of their
// diffs, and where that has the worktree have HEAD's lines.
export function locatedInBranch(
  diff: BranchDiff,
  located: Located,
  inWorktree: InWorktree,
): Located | undefined {
  const comment = inHead(located, inWorktree);
  const committed = comment === undefined ? undefined : locatedIn(diff, comment);

  return committed?.line.kind === "added" ? committed : undefined;
}

// Whether a line of the comment's, its last, or the first of several, is one of the merge base's.
export function isOnMergeBase({ base, start }: CommentTarget): boolean {
  return base !== undefined || start?.base !== undefined;
}

// Lines of HEAD's and of the worktree's, by their numbers in both, or in the one that has them.
type Kept = readonly (readonly [head: number | undefined, worktree: number | undefined])[];

type LineOn = Pick<CommentTarget, "side" | "line" | "base">;

// The line a comment's on as the branch's diff numbers it: the merge base's on its old side, and
// HEAD's, or the worktree's that HEAD has, on its new one. Undefined for one HEAD doesn't have.
function asInBranch(
  { side, line, base }: LineOn,
  kept: Kept,
): Pick<LineOn, "side" | "line"> | undefined {
  if (base !== undefined) {
    return { side: "old", line };
  }

  const number = side === "old" ? line : kept.find(([, worktree]) => worktree === line)?.[0];

  return number === undefined ? undefined : { side: "new", line: number };
}

// Where the comment, on the lines its lines are in its file's versions now, one of them the merge
// base's, is in the branch's diff of its file, whatever that does to its line, by where the
// worktree has HEAD's lines, if HEAD has those of its lines that are the worktree's.
export function onMergeBase(
  diff: BranchDiff,
  comment: ReviewComment,
  kept: Kept,
): Located | undefined {
  const { path, start, id, body } = comment;
  const last = asInBranch(comment, kept);

  if (last === undefined) {
    return undefined;
  }

  if (start === undefined) {
    return locatedIn(diff, { path, ...last, id, body });
  }

  const first = asInBranch(start, kept);

  return first === undefined
    ? undefined
    : locatedIn(diff, { path, ...last, start: first, id, body });
}
