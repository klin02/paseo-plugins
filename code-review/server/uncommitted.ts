import type { RpcOutput } from "@getpaseo/plugin";

import type { diffRpc } from "../shared/diff";
import { batchedChanges, readEach } from "./batches";
import { statusAtHead } from "./changes";
import type { Entry } from "./changes";
import { hashOf } from "./commits";
import { changesIn, others } from "./file-changes";
import type { Changes, Side } from "./file-changes";
import { groupSides, groupsOf, listingsOf } from "./grouping";
import { onSides, reviewIn } from "./review";
import type { BothSides } from "./review";

type Review = NonNullable<RpcOutput<typeof diffRpc>["review"]>;

// Whether the file git status lists in the entries has changes on the side: whether that side's
// groups list it. Its diff there would be empty otherwise, as no change there is, though that takes
// another git command.
function changedOn(listed: readonly Entry[], side: Side): boolean {
  const groups = groupsOf(listed);

  return (["modified", "untracked", "staged"] as const).some(
    (group) => groupSides[group] === side && groups[group].length > 0,
  );
}

// Of the files, each with the entries git status lists it in, those with changes on the side, as
// changedOn has it, whose changes there are read.
function withChangesOn(
  listings: ReadonlyMap<string, readonly Entry[]>,
  side: Side,
): Map<string, readonly Entry[]> {
  return new Map([...listings].filter(([, listed]) => changedOn(listed, side)));
}

// The file's changes on the side, as the entries git status lists it in say, or null where they
// can't be read.
async function readChanges(
  directory: string,
  listed: readonly Entry[],
  path: string,
  side: Side,
  hideWhitespace?: boolean,
): Promise<Changes | null> {
  try {
    const changes = await changesIn(directory, listed, path, side, hideWhitespace);

    return changes;
  } catch {
    return null;
  }
}

// The changes on the side of each of the files, as git status lists them, as a diff of several
// reads them, or else as its own diff reads them, as one with merge conflicts, by path, or null
// where they can't be read.
async function readOnSide(
  directory: string,
  listings: ReadonlyMap<string, readonly Entry[]>,
  side: Side,
  hideWhitespace: boolean | undefined,
): Promise<Map<string, Changes | null>> {
  const batched = await batchedChanges(directory, listings, side, hideWhitespace);

  const read = await readEach([...listings], async ([path, listed]) => {
    const changes =
      batched.get(path) ?? (await readChanges(directory, listed, path, side, hideWhitespace));

    return [path, changes] as const;
  });

  return new Map(read);
}

// The changes on the side of each of the files that has some there, as git status lists them, as
// readOnSide reads them. A file with none there, as withChangesOn has it, has none.
async function changesOnSide(
  directory: string,
  listings: ReadonlyMap<string, readonly Entry[]>,
  side: Side,
  hideWhitespace: boolean | undefined,
): Promise<Map<string, Changes | null>> {
  const changes = await readOnSide(directory, withChangesOn(listings, side), side, hideWhitespace);

  return changes;
}

// What the review numbers the lines of a file's diff on a side by: the path the index has the file at,
// its changes on each side, and the entries git status lists it in at that path, which name the lines
// of the index both go to or from.
export interface Reviewed {
  indexPath: string;
  listed: readonly Entry[];
  changes: BothSides;
}

// The changes on the side of the files listed, as changesOnSide reads them, with those of the ones
// at the paths that the worktree moves, which git status lists at the path each is moved to, as it
// does the move.
async function changesWithMoved(
  directory: string,
  entries: readonly Entry[],
  listings: ReadonlyMap<string, readonly Entry[]>,
  paths: readonly string[],
  side: Side,
  hideWhitespace: boolean | undefined,
): Promise<Map<string, Changes | null>> {
  const originals = new Set(entries.map(({ original }) => original));

  // Stryker disable next-line MethodExpression: only saves reading the changes of files the worktree doesn't move, once more.
  const moved = paths.filter((path) => originals.has(path));

  const [changed, changedMoved] = await Promise.all([
    changesOnSide(directory, listings, side, hideWhitespace),
    readOnSide(directory, listingsOf(entries, moved), side, hideWhitespace),
  ]);

  return new Map([...changed, ...changedMoved]);
}

// Reads the changes on the other side from the side of the files at the paths, as git status lists
// them, and gives what the review numbers each file's diff by, from its own changes on the side. The
// unstaged diff of a file moved without git once it's staged, or once the index renames it, goes from
// the path the index has it at, where its staged changes are. The staged diff of one the worktree
// moves has none of its lines in the worktree, which hasn't the file at that path any more: git status
// lists the move at the path the file's moved to.
export async function readOtherSide(
  directory: string,
  entries: readonly Entry[],
  paths: readonly string[],
  side: Side,
  hideWhitespace: boolean | undefined,
): Promise<(path: string, own: BothSides[Side]) => Reviewed> {
  const originalOf = new Map(entries.map(({ path, original }) => [path, original]));

  const listings = listingsOf(
    entries,
    paths.flatMap((path) => [path, originalOf.get(path) ?? path]),
  );

  const other = others[side];

  const changes = await changesWithMoved(
    directory,
    entries,
    listings,
    paths,
    other,
    hideWhitespace,
  );

  return (path, own) => {
    const indexPath = side === "unstaged" ? (own?.renamedFrom ?? path) : path;

    return {
      indexPath,
      listed: entries.filter((entry) => entry.path === indexPath),
      changes: onSides(side, own, changes.get(indexPath)),
    };
  };
}

// Reads the changes on each side of the files at the paths, whether git status lists them or not,
// and gives what the review numbers the unstaged diff of each by, as readOtherSide does.
export async function readUnstaged(
  directory: string,
  entries: readonly Entry[],
  paths: readonly string[],
  hideWhitespace: boolean | undefined,
): Promise<(path: string) => Reviewed> {
  const listings = listingsOf(entries, paths);
  const side = "unstaged";

  const [own, onBothSides] = await Promise.all([
    changesWithMoved(directory, entries, listings, paths, side, hideWhitespace),
    readOtherSide(directory, entries, paths, side, hideWhitespace),
  ]);

  return (path) => onBothSides(path, own.get(path));
}

// What the uncommitted changes of some files were read as: the entries git status lists files in,
// and those files' changes on each side, as changesOnSide and readOnSide read them.
export interface UncommittedRead extends Record<Side, ReadonlyMap<string, Changes | null>> {
  entries: readonly Entry[];
}

// A file as the uncommitted changes have it: its path, and its changes on each side, as read.
interface AtPath extends BothSides {
  path: string;
}

// A file as the uncommitted changes have it, with the entries git status lists it in.
interface Changed extends AtPath {
  listed: Entry[];
}

// The file git status lists at the path, with its changes on each side, as read: none on a side
// it lists none on.
function changedAt(read: UncommittedRead, path: string): AtPath {
  return { path, staged: read.staged.get(path), unstaged: read.unstaged.get(path) };
}

// Whether the file's changes on each side could be read.
function isRead({ staged, unstaged }: BothSides): boolean {
  return Object.values({ staged, unstaged }).every((changes) => changes !== null);
}

// The path the file at the path is at once its changes on the side move it: that of the file git
// status lists as renamed or copied from it whose diff there renames it from there, and else the
// path itself, as where it's only copied from. git status can list copies of it before the file
// it's renamed to. Undefined where the changes of any of those it lists as renamed or copied from
// it can't be read.
function movedOn(read: UncommittedRead, path: string, side: Side): string | undefined {
  const moved = read.entries
    .filter((entry) => entry.original === path)
    .map((entry) => changedAt(read, entry.path));

  if (!moved.every(isRead)) {
    return undefined;
  }

  return moved.find((changed) => changed[side]?.renamedFrom === path)?.path ?? path;
}

// The file HEAD has at the path, as the uncommitted changes have it: at the path the index has it
// at, as its staged changes move it there, and then at the one the worktree has it at, as its
// unstaged changes move it on from there, as where it's staged and then moved without git, or the
// index renames it and it's moved again. Its staged changes are those of the file at the index's
// path, with the entries git status lists that in, which name the lines of the index they go to,
// and its unstaged changes those of the file at the worktree's path. Undefined where the changes of
// any file git status lists as renamed or copied from either path can't be read.
function changedSince(read: UncommittedRead, path: string): Changed | undefined {
  const inIndex = movedOn(read, path, "staged");

  if (inIndex === undefined) {
    return undefined;
  }

  const inWorktree = movedOn(read, inIndex, "unstaged");

  if (inWorktree === undefined) {
    return undefined;
  }

  return {
    path: inWorktree,
    listed: read.entries.filter((entry) => entry.path === inIndex),
    staged: read.staged.get(inIndex),
    unstaged: read.unstaged.get(inWorktree),
  };
}

// A file's uncommitted changes, and how the review numbers its lines by them.
interface Uncommitted {
  review: Review;
  changes: BothSides;
}

// How the review numbers the lines HEAD has of the file at the path, as reviewIn has it, by its
// uncommitted changes as read, with those, or undefined where they can't be read, or weren't read of
// the lines of the index git status listed it with.
export function uncommittedOf(read: UncommittedRead, path: string): Uncommitted | undefined {
  const changes = changedSince(read, path);

  if (changes === undefined) {
    return undefined;
  }

  const review = reviewIn(changes.path, changes.listed, changes);

  return review && { review, changes };
}

// The uncommitted changes of the files at the paths, of those git status lists as renamed or copied
// from them, and of those it lists as renamed or copied from those in turn, as where the index
// renames a file and the worktree moves it again, with whitespace changes hidden where they're to be
// hidden, read together, as a group's are, for the lines of the commit to be numbered by: on each
// side git status lists them on, and of those with merge conflicts, which it lists on neither, on
// both. None unless the commit is the one HEAD is at once they're read, as the lines of another
// aren't HEAD's: where HEAD moves while they're read, as an agent commits, the staged changes are
// of another commit's lines.
export async function uncommittedSince(
  directory: string,
  commit: string,
  paths: readonly string[],
  hideWhitespace: boolean | undefined,
): Promise<UncommittedRead | undefined> {
  const { entries, unmerged } = await statusAtHead(directory);

  // With undefined among its paths' types, so that an entry's original path is looked up whether
  // or not it has one.
  const wanted = new Set<string | undefined>(paths);

  // Stryker disable next-line MethodExpression: only saves reading the changes of files git status lists as renamed or copied from other paths, which number none of these.
  const renamed = entries.filter(({ original }) => wanted.has(original));
  const moved = new Set<string | undefined>([...paths, ...renamed.map(({ path }) => path)]);

  // Stryker disable next-line MethodExpression: only saves reading the changes of files git status lists at other paths, which number none of these.
  const listed = entries.filter(({ path, original }) =>
    [path, original].some((either) => moved.has(either)),
  );

  const listings = listingsOf(
    entries,
    listed.map(({ path }) => path),
  );

  const conflicted = listingsOf(
    entries,
    // Stryker disable next-line MethodExpression: only saves reading the changes of files with merge conflicts at other paths, which number none of these.
    unmerged.filter((path) => wanted.has(path)),
  );

  const [staged, unstaged, conflictedStaged, conflictedUnstaged] = await Promise.all([
    changesOnSide(directory, listings, "staged", hideWhitespace),
    changesOnSide(directory, listings, "unstaged", hideWhitespace),
    readOnSide(directory, conflicted, "staged", hideWhitespace),
    readOnSide(directory, conflicted, "unstaged", hideWhitespace),
  ]);

  if ((await hashOf(directory, "HEAD")) !== commit) {
    return undefined;
  }

  return {
    entries,
    staged: new Map([...staged, ...conflictedStaged]),
    unstaged: new Map([...unstaged, ...conflictedUnstaged]),
  };
}
