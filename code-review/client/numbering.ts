import type { RpcOutput } from "@getpaseo/plugin";

import type { diffRpc } from "../shared/diff";
import { versionOf } from "../shared/placing";
import type { LineOnSide, UncommittedVersion, Version } from "../shared/placing";
import { backward, forward, through } from "../shared/versions";
import type { MergeBase, NumberedFile } from "./comments";
import type { NumberedLine } from "./lines";
import type { Side } from "./side-by-side";

export { versionOf } from "../shared/placing";

export type { UncommittedVersion, Version } from "../shared/placing";

type Diff = RpcOutput<typeof diffRpc>;

type Review = NonNullable<Diff["review"]>;

// A file's uncommitted diff, as a group shows it: unstaged, from the index to the worktree, or
// staged, from HEAD to the index.
export interface CommentedFile {
  diff: "unstaged" | "staged";
  path: string;
}

// A file's diff whose lines can be commented on: an uncommitted one, a committed one that goes to one
// of HEAD's commits, of the file the uncommitted changes have at the path, or one of the changes
// since the last review, which goes to the worktree. With the merge base a committed diff goes from,
// where it's the one of the branch the review is of.
export interface CommentableDiff {
  diff: CommentedFile["diff"] | "committed" | "sinceReview";
  path: string;
  base?: MergeBase;
}

// The side a comment is kept on for a line of each version, as the review the agent reads has them:
// of the worktree's uncommitted changes, HEAD on its old side, and the worktree on its new one, and
// of the branch, the merge base on its old side.
const sides = { head: "old", worktree: "new", mergeBase: "old" } as const;

// A line a comment's on, as it's kept: by its side, and its merge base, for a line of that, which
// tell its version, and its number there.
type LineKept = Omit<LineOnSide, "anchor">;

// Whether the two are the same line of a file, of the same version.
export function isSameLine(one: LineKept, other: LineKept): boolean {
  return versionOf(one) === versionOf(other) && one.line === other.line;
}

// Tells a file's diff apart from others.
export function fileKey({ diff, path }: CommentedFile): string {
  return JSON.stringify([diff, path]);
}

// The line's number in the column of its diff, old or new, if it's in it.
export function numberIn(line: NumberedLine, column: Side): number | undefined {
  return column === "old" ? line.oldNumber : line.newNumber;
}

// How the review numbers a diff's lines in one of its versions: the column of the diff, old or new,
// whose lines it numbers there, and what a line's number in that column is in the version, or
// undefined where the version doesn't have the line, and which merge base the version is, if it's
// one.
interface Renumbering {
  column: Side;
  number: (number: number) => number | undefined;
  base?: MergeBase;
}

// How the review numbers a diff's lines, in each of its versions, with the merge base of a diff that
// has its lines, as few do.
export interface Numbering extends Record<UncommittedVersion, Renumbering> {
  mergeBase?: Renumbering & { base: MergeBase };
}

// A diff the review numbers lines by, between HEAD and the index, or the index and the worktree, or
// from the version a committed diff goes to to HEAD, and which way: forward from the version it goes
// from to the one it goes to, or backward.
type Move = readonly [diff: "toHead" | "staged" | "unstaged", step: typeof forward];

// Where a diff has the lines the review numbers in one of its versions: the column that shows that
// version, or the one nearest it, and the diffs, in turn, that number a line of that column's
// version in the review's.
interface ReadFrom {
  column: Side;
  moves: readonly Move[];
}

// Where each kind of diff has the lines the review numbers in HEAD, and in the worktree. A staged
// diff goes from HEAD to the index, which the unstaged diff numbers in the worktree; an unstaged
// one from the index, which the staged diff numbers in HEAD, to the worktree; and a committed one
// to a commit, which the diff from that numbers in HEAD, and the staged diff and then the unstaged
// one in the worktree, and shows none of either in its old column. One since the last review goes
// from the worktree as it was then, which the diff from that numbers in HEAD, to the worktree.
const readFrom: Record<CommentableDiff["diff"], Record<UncommittedVersion, ReadFrom>> = {
  staged: {
    head: { column: "old", moves: [] },
    worktree: { column: "new", moves: [["unstaged", forward]] },
  },
  unstaged: {
    head: { column: "old", moves: [["staged", backward]] },
    worktree: { column: "new", moves: [] },
  },
  committed: {
    head: { column: "new", moves: [["toHead", forward]] },
    worktree: {
      column: "new",
      moves: [
        ["toHead", forward],
        ["staged", forward],
        ["unstaged", forward],
      ],
    },
  },
  sinceReview: {
    head: { column: "old", moves: [["toHead", forward]] },
    worktree: { column: "new", moves: [] },
  },
};

// The diff that has the lines of each of the review's versions, which the review has none of where
// that diff numbers none: the staged one goes from HEAD, and the unstaged one to the worktree.
const reviewedBy = { head: "staged", worktree: "unstaged" } as const;

// How the review numbers the lines of the column readFrom has of a diff in the version: by the
// diffs readFrom has, in turn, and none where one of them numbers none, or the diff that has the
// version's lines does, as the review then has none of them.
function renumbering(
  { column, moves }: ReadFrom,
  review: Review,
  version: UncommittedVersion,
): Renumbering {
  const maps = moves.flatMap(([diff, step]) => {
    const map = review[diff];

    return map === undefined ? [] : [[map, step] as const];
  });

  const known = review[reviewedBy[version]] !== undefined && maps.length === moves.length;

  return { column, number: (number) => (known ? through(maps, number) : undefined) };
}

// How the review numbers the lines of the file's diff, by what it was read with, in each of its
// versions.
function numberingIn(diff: CommentableDiff["diff"], read: Review): Numbering {
  const review = { toHead: [], ...read };

  return {
    head: renumbering(readFrom[diff].head, review, "head"),
    worktree: renumbering(readFrom[diff].worktree, review, "worktree"),
  };
}

// The line's number in the version, as the review numbers it, if the version has it, and the diff the
// version's lines.
export function numbered(
  line: NumberedLine,
  version: Version,
  numbering: Numbering,
): number | undefined {
  const read = numbering[version];

  if (read === undefined) {
    return undefined;
  }

  const number = numberIn(line, read.column);

  return number === undefined ? undefined : read.number(number);
}

// The line in the version, if the version has it, as a comment on it is kept.
export function keptIn(
  line: NumberedLine,
  version: Version,
  numbering: Numbering,
): LineKept | undefined {
  const number = numbered(line, version, numbering);
  const base = numbering[version]?.base;

  if (number === undefined) {
    return undefined;
  }

  const kept = { side: sides[version], line: number };

  return base === undefined ? kept : { ...kept, base };
}

// What a diff was read with, where it was, that tells how its lines can be commented on: the path the
// uncommitted changes have its file at, the one HEAD has it at, where they rename it, and the merge
// base its older lines are numbered in, by its commit, where they are.
interface NumberedWith {
  path: string | undefined;
  headPath: string | undefined;
  toBase: string | undefined;
}

export function numberedWith(review?: Review): NumberedWith {
  return { path: review?.path, headPath: review?.headPath, toBase: review?.toBase?.commit };
}

// What tells how a diff's lines can be commented on: the side an uncommitted diff is of, none for a
// committed one, where it was read with how the review numbers its lines, the path the uncommitted
// changes have its file at, and the one HEAD has it at, where they rename it, whether it's of the
// changes since the last review, the commit a committed one goes from, if any, or the one whose lines
// one since the last review was read with the numbers of its older lines in, and the merge base of the
// branch the review is of, if it has one.
interface Shown {
  side: CommentedFile["diff"] | undefined;
  review: Pick<Review, "path" | "headPath"> | undefined;
  sinceReview: boolean;
  from?: string | null | undefined;
  toBase?: string | undefined;
  base?: MergeBase | undefined;
}

// The file a diff's lines are commented on as, of the file a group lists at the path: an
// uncommitted diff's, at that path, as is one's since the last review, and a committed one's, where
// it was read with how the review numbers its lines, at the path the uncommitted changes have the
// file at. With the merge base, where a committed one goes from that, or one since the last review
// was read with the numbers of its older lines there, but where the uncommitted changes rename the
// file, as the branch then changes none at that path that a comment on a line of it could be sent of.
// Undefined for a committed diff read without how its lines are numbered, whose lines can't be
// commented on.
export function commentableDiff(
  path: string,
  { side, review, sinceReview, from, toBase, base }: Shown,
): CommentableDiff | undefined {
  if (side !== undefined) {
    return { diff: side, path };
  }

  if (review === undefined) {
    return sinceReview ? { diff: "sinceReview", path } : undefined;
  }

  const on: CommentableDiff = sinceReview
    ? { diff: "sinceReview", path }
    : { diff: "committed", path: review.path };

  return base === undefined ||
    base.commit !== (sinceReview ? toBase : from) ||
    review.headPath !== undefined
    ? on
    : { ...on, base };
}

// How the review numbers the lines of a diff since the last review read without how it does: those of
// the worktree, which it goes to, as the diff does, and none in HEAD, as the lines HEAD has aren't
// known.
const sinceReviewNumbering: Numbering = {
  // Stryker disable next-line StringLiteral: no line is numbered in HEAD, whichever column has it.
  head: { column: "new", number: (): undefined => {} },
  worktree: { column: "new", number: (number) => number },
};

// The file of the diff, with how the review numbers the diff's lines, by what it was read with, if
// it was, as a diff since the last review needn't be, and those of its old column in the merge base:
// as they are, where it goes from that, or else by the diff from the version it goes from to that.
export function reviewedFile(
  { diff, path, base }: CommentableDiff,
  { review }: Pick<Diff, "review">,
): NumberedFile | undefined {
  if (review === undefined) {
    return diff === "sinceReview" ? { path, numbering: sinceReviewNumbering } : undefined;
  }

  const toBase = review.toBase?.lines ?? [];

  const numbering = numberingIn(diff, review);

  return base === undefined
    ? { path, numbering }
    : {
        path,
        numbering: {
          ...numbering,
          mergeBase: { column: "old", number: (number) => forward(toBase, number), base },
        },
      };
}
