import type { RpcOutput } from "@getpaseo/plugin";

import type { diffRpc } from "../shared/diff";
import { isRead, placedIn } from "../shared/placing";
import type { Versions } from "../shared/placing";
import {
  branchDiff,
  inWorktreeBy,
  isOnMergeBase,
  locatedInBranch,
  onMergeBase,
} from "./branch-review";
import type { Branch, BranchDiff, InWorktree } from "./branch-review";
import type { NumberedFile, ReviewComment } from "./comments";
import { everyLine } from "./lines";
import { locate, sentOf } from "./located";
import type { Located, ReviewAttachment, SentComment } from "./located";
import { reviewedFile } from "./numbering";
import type { CommentedFile } from "./numbering";
import { fileVersions } from "./placing";

type Diff = RpcOutput<typeof diffRpc>;

// A file's diff as read now, how the review numbers its lines, by what it was read with, and where
// it has the worktree have each of HEAD's lines.
interface ReviewedDiff {
  diff: CommentedFile["diff"];
  read: ReadDiff;
  file: NumberedFile;
  inWorktree: InWorktree;
}

// Why a comment pending isn't sent: its line is in none of its file's diffs, as they are now, or one
// of them can't be read, or was read of other lines of the index than the other each time.
export type Unsent = "gone" | "unread";

// A diff of a file comments are on, as read now: its hunks, what the review numbers their lines by,
// unless it was read of other lines of the index than the other, and where it's read with them,
// every line of the version it goes to, and what kind of diff it is.
type ReadDiff = Pick<Diff, "hunks" | "review" | "kind"> & Partial<Pick<Diff, "contents">>;

// The diff of a file comments are on, as read now, or undefined where it can't be read.
type DiffOf = (file: CommentedFile) => ReadDiff | undefined;

// Which diff has a pending comment's line: one of its file's uncommitted ones, or a committed one,
// for a line of the merge base, which it goes from, at the commit.
export type ShownIn = { diff: CommentedFile["diff"] } | { diff: "committed"; from: string };

// Where a pending comment's line is, which diff has it, and what the review sends of it, and of what:
// of the uncommitted changes, where one of their diffs has the line, or of the branch against the
// base, by its name, where the branch's has it.
interface Sent {
  located: Located;
  shownIn: ShownIn;
  base: string | null;
  sent: SentComment;
}

// Where a pending comment's line is, and what's sent of it, if one of its file's diffs has it, or why
// it isn't sent.
type Placement = Sent | { located: undefined; base: null; unsent: Unsent };

// The file's diff as read now, and how the review numbers its lines, unless it can't be read, or was
// read without what numbers them.
function reviewedIn(
  diffOf: DiffOf,
  diff: CommentedFile["diff"],
  path: string,
): ReviewedDiff | undefined {
  const read = diffOf({ diff, path });

  if (read === undefined) {
    return undefined;
  }

  const file = reviewedFile({ diff, path }, read);

  return file === undefined
    ? undefined
    : { diff, read, file, inWorktree: inWorktreeBy(everyLine(read), file.numbering) };
}

// A file's diffs as read now: the unstaged one and the staged one, and how the review numbers their
// lines, but for one that can't be read, or was read without what numbers them, and the file's
// versions, as they and the branch have them, and the branch's diff of it, if it goes to the HEAD
// they go from.
interface FileRead {
  uncommitted: ReviewedDiff[];
  versions: Versions;
  committed: BranchDiff | undefined;
}

function fileRead(diffOf: DiffOf, branch: Branch | null | undefined, path: string): FileRead {
  const versions = fileVersions(diffOf, branch, path);

  return {
    uncommitted: (["unstaged", "staged"] as const).flatMap(
      (diff) => reviewedIn(diffOf, diff, path) ?? [],
    ),
    versions,
    committed: branchDiff(branch, path, versions),
  };
}

// What's said of a comment that isn't sent.
function unsentFor(unsent: Unsent): Placement {
  return { located: undefined, base: null, unsent };
}

// What's said of a comment sent of the branch against the base, by its name, where the branch's diff
// has its line, and none where that doesn't.
function sentOfBranch(
  located: Located | undefined,
  shownIn: ShownIn,
  base: string,
): Placement | undefined {
  return located && { located, shownIn, base, sent: sentOf(located) };
}

// Where the comment, on the lines its lines are in its file's versions now, one of them the merge
// base's, is in the branch's diff of the file, which the review sends it of.
function committedPlacement(
  target: ReviewComment,
  { uncommitted, committed }: FileRead,
): Placement {
  if (committed === undefined) {
    return unsentFor("gone");
  }

  const { from, base } = committed;
  const inWorktree = uncommitted.flatMap((diff) => [...diff.inWorktree]);
  const located = onMergeBase(committed, target, inWorktree);

  return sentOfBranch(located, { diff: "committed", from }, base) ?? unsentFor("gone");
}

// Where the comment, on the lines its lines are in its file's versions now, is in the file's
// uncommitted diffs, the unstaged one or else the staged one, but one that changes the line before
// one that has it unchanged, and one that changes the file, as git status lists it on its side,
// before one without changes, which has the line only for the review to read, and what the review
// sends of it: as a line the branch added, where it did, and those diffs leave the comment's lines as
// HEAD has them.
function uncommittedPlacement(
  target: ReviewComment,
  { uncommitted, committed }: FileRead,
): Placement {
  const found = uncommitted.flatMap(({ diff, read, file, inWorktree }) => {
    const located = locate(read, file, target);

    return located === undefined ? [] : [{ diff, read, located, inWorktree }];
  });

  const placed =
    found.find(({ located }) => located.line.kind !== "context") ??
    found.find(({ read }) => read.kind !== "unchanged") ??
    found[0];

  if (placed === undefined) {
    return unsentFor("gone");
  }

  const { diff, located, inWorktree } = placed;
  const shownIn = { diff };

  const ofBranch =
    committed === undefined
      ? undefined
      : sentOfBranch(locatedInBranch(committed, located, inWorktree), shownIn, committed.base);

  return ofBranch ?? { located, shownIn, base: null, sent: sentOf(located) };
}

// Where the comment's line is in the diffs of its file, its lines placed on those their lines are in
// the file's versions now, and what the review sends of it.
function placementOf(comment: ReviewComment, file: FileRead): Placement {
  if (!isRead(comment, file.versions)) {
    return unsentFor("unread");
  }

  const target = placedIn(comment, file.versions);

  if (target === undefined) {
    return unsentFor("gone");
  }

  return isOnMergeBase(target)
    ? committedPlacement(target, file)
    : uncommittedPlacement(target, file);
}

// A comment pending, and where its line is in its file's diffs.
export interface PlacedComment {
  comment: ReviewComment;
  placement: Placement;
}

// A file comments pending are on, with those sent of the uncommitted changes, or that aren't sent, or
// those sent of the branch against the base, by its name.
export interface PlacedFile {
  path: string;
  base: string | null;
  comments: PlacedComment[];
}

// Where a comment comes among those on its file, by where its line is: by the diff it's sent of, the
// unstaged one before the staged one, its hunk there, or the run of unchanged lines, and its place
// in that, or after all of those where no diff has it, or they can't be read.
type Order = readonly [number, number, number];

const diffOrder = { unstaged: 0, staged: 1, committed: 0 };

function orderOf(placement: Placement): Order {
  if (placement.located === undefined) {
    return [2, 0, 0];
  }

  const { located, shownIn, base } = placement;

  return [base === null ? diffOrder[shownIn.diff] : 0, located.section, located.at];
}

function byOrder([diff, hunk, at]: Order, [otherDiff, otherHunk, otherAt]: Order): number {
  if (diff !== otherDiff) {
    return diff - otherDiff;
  }

  return hunk === otherHunk ? at - otherAt : hunk - otherHunk;
}

// Each by path.
function byPath(path: string, other: string): number {
  // Stryker disable next-line EqualityOperator: no two files listed have the same path.
  return path < other ? -1 : 1;
}

// The comments pending, by the file each is on, with where each one's line is in the file's diffs,
// as read now, its lines placed on those their lines are in its file's versions now: each file by
// path, and each file's comments in the order of their lines in its unstaged diff and then its staged
// one, comments on one line in the order they were made, and after them those on lines neither diff
// has, or whose diffs can't be read, in the order they were made. And after all of those, each
// file's in the order of their lines in the branch's diff of it, as it's read now, if it is, the
// comments on lines the branch added that the uncommitted changes leave as they are, and on lines of
// the merge base.
export function placedByFile(
  comments: readonly ReviewComment[],
  diffOf: DiffOf,
  branch?: Branch | null,
): PlacedFile[] {
  const base = branch?.base ?? null;
  const paths = [...new Set(comments.map(({ path }) => path))].toSorted(byPath);

  const files = paths.map((path) => {
    const read = fileRead(diffOf, branch, path);

    const placed = comments.flatMap((comment) =>
      comment.path === path ? [{ comment, placement: placementOf(comment, read) }] : [],
    );

    return {
      path,
      placed: placed.toSorted(({ placement }, { placement: other }) =>
        byOrder(orderOf(placement), orderOf(other)),
      ),
    };
  });

  return [...new Set([null, base])].flatMap((of) =>
    files.flatMap(({ path, placed }) => {
      const those = placed.filter(({ placement }) => placement.base === of);

      return those.length === 0 ? [] : [{ path, base: of, comments: those }];
    }),
  );
}

// What a review sends: an attachment of the comments it sends of the uncommitted changes, if any, and
// then one of those it sends of the branch against its base, if any, those comments, and why each of
// the others isn't sent.
export interface Reviewed {
  attachments: ReviewAttachment[];
  sent: ReviewComment[];
  unsent: Unsent[];
}

// What reviewing the worktree in the directory sends of the comments, as Paseo's own diff sends a
// review of its uncommitted changes, or of its branch against its base, by the diffs of the files
// they're on, as they are now, and the branch, each comment's lines placed on those their lines are in
// its file's versions now: the comments on lines the diffs have, with the lines around them, in the
// order the review lists them, and why each of the others isn't sent.
export function reviewOf(
  directory: string,
  comments: readonly ReviewComment[],
  diffOf: DiffOf,
  branch?: Branch | null,
): Reviewed {
  const placed = placedByFile(comments, diffOf, branch).flatMap((file) => file.comments);

  const reviewed = placed.flatMap(({ comment, placement }) =>
    "sent" in placement ? [{ comment, ...placement }] : [],
  );

  return {
    attachments: [...new Set(reviewed.map(({ base }) => base))].map((base) => ({
      type: "review",
      mimeType: "application/paseo-review",
      cwd: directory,
      mode: base === null ? "uncommitted" : "base",
      baseRef: base,
      comments: reviewed.flatMap((each) => (each.base === base ? [each.sent] : [])),
    })),
    sent: reviewed.map(({ comment }) => comment),
    unsent: placed.flatMap(({ placement }) => ("unsent" in placement ? [placement.unsent] : [])),
  };
}

// Both diffs of each of the files at the paths, once each.
export function bothDiffs(paths: readonly string[]): CommentedFile[] {
  return [...new Set(paths)].flatMap((path): CommentedFile[] => [
    { diff: "unstaged", path },
    { diff: "staged", path },
  ]);
}

// The diffs a review of the comments reads: both of each file they're on, once each, as either may
// have a comment's line, and each numbers the other's lines.
export function reviewedDiffs(comments: readonly ReviewComment[]): CommentedFile[] {
  return bothDiffs(comments.map(({ path }) => path));
}
