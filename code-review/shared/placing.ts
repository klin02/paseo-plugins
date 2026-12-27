import type { Anchor, CommentTarget, MergeBase } from "./review";

// A line of a version, as the review numbers it, on the side a comment on it is kept on, and for one
// of a merge base, with which that is.
export type LineOnSide = Omit<CommentTarget, "path" | "start">;

// A version of a file that its uncommitted changes go from, or to.
export type UncommittedVersion = "head" | "worktree";

// A version of a file the review numbers lines in, which a comment's line is in: HEAD's, the
// worktree's, or the one where the branch left its base. Not a column of a diff, old or new, which
// shows HEAD and the worktree only in an uncommitted diff.
export type Version = UncommittedVersion | "mergeBase";

// The version of the uncommitted changes a side's lines are in.
const uncommitted = { old: "head", new: "worktree" } as const;

// The version the line a comment's kept on is in.
export function versionOf({ side, base }: Omit<LineOnSide, "line">): Version {
  return base === undefined ? uncommitted[side] : "mergeBase";
}

// The lines of a version the review numbers lines in, by their numbers there, as comments are placed
// on them, without whitespace, as Hide whitespace has a line whose only change is to whitespace
// unchanged, null for a version the review has no lines of, as a binary file, and undefined while
// they aren't read.
type VersionLines = readonly string[] | null | undefined;

// The lines of a file where the branch left its base, and which merge base that is.
interface MergeBaseLines {
  base: MergeBase;
  lines: VersionLines;
}

// The lines of each of the versions of a file: of HEAD and the worktree, and of the merge base, null
// where the branch has none, and undefined while it isn't read.
export interface Versions {
  head: VersionLines;
  worktree: VersionLines;
  mergeBase?: MergeBaseLines | null | undefined;
}

// How many lines before a comment's line, and after it, tell it apart from others with its text: as
// many as git shows around a change.
export const around = 3;

// The text without the whitespace git's --ignore-all-space ignores, which Hide whitespace diffs with:
// spaces, tabs, and `\r` and `\n`, but not other spaces, as a non-breaking one, whose change it shows.
export function squeezed(text: string): string {
  return text.replaceAll(/[\t\n\r ]/gu, "");
}

// How many of the lines next to a line of the version at the index are the anchor's.
function aroundIn(anchor: Anchor, lines: readonly string[], index: number): number {
  const before = anchor.before.filter(
    (text, at) => lines[index - anchor.before.length + at] === squeezed(text),
  );

  const after = anchor.after.filter((text, at) => lines[index + 1 + at] === squeezed(text));

  return before.length + after.length;
}

// A line of a version with the anchor's text: its number, how many of the lines next to it are the
// anchor's, and how far it is from the line the anchor was on.
interface Candidate {
  line: number;
  around: number;
  distance: number;
}

function isBetter(candidate: Candidate, best: Candidate | undefined): boolean {
  return (
    best === undefined ||
    candidate.around > best.around ||
    (candidate.around === best.around && candidate.distance < best.distance)
  );
}

// Whether the anchor has none of the lines next to its line, as of a line alone in the part of the
// diff its comment was started in, which nothing but its number then tells apart from others with
// its text.
function isAlone({ before, after }: Anchor): boolean {
  return before.length === 0 && after.length === 0;
}

// The number of the line of the version that the anchor is of: the one line with its text, or of
// several, the one with most of the lines next to it as the anchor has them, and of those, the
// nearest the number it had, the first of two as near. Undefined where none has its text, or
// several do, and none has any of the lines next to it as the anchor has them, unless it has none.
function placedLine(anchor: Anchor, number: number, lines: readonly string[]): number | undefined {
  const text = squeezed(anchor.text);
  let best: Candidate | undefined;
  let found = 0;

  for (const [index, each] of lines.entries()) {
    if (each === text) {
      const candidate = {
        line: index + 1,
        around: aroundIn(anchor, lines, index),
        distance: Math.abs(index + 1 - number),
      };

      found += 1;
      best = isBetter(candidate, best) ? candidate : best;
    }
  }

  return best !== undefined && (best.around > 0 || found === 1 || isAlone(anchor))
    ? best.line
    : undefined;
}

// The lines of the version the line is in. One of a merge base is in the one the branch has now, as
// where it's rebased, or merges its base, while its base is the same one, or while it leaves another
// base at the same commit, and else in none.
function linesIn({ side, base }: LineOnSide, { mergeBase, ...versions }: Versions): VersionLines {
  if (base === undefined) {
    return versions[uncommitted[side]];
  }

  if (!mergeBase) {
    return mergeBase;
  }

  return mergeBase.base.ref === base.ref || mergeBase.base.commit === base.commit
    ? mergeBase.lines
    : null;
}

// The number of the line in its version, as the review has it now: by its anchor, or where it has
// none, as one kept from before comments had them, its own. None where the review has no lines of
// the version, as of a binary file, or they aren't read.
function placedOn(on: LineOnSide, versions: Versions): number | undefined {
  const lines = linesIn(on, versions);

  if (!lines) {
    return undefined;
  }

  return on.anchor === undefined ? on.line : placedLine(on.anchor, on.line, lines);
}

// Whether the versions the target's lines are in are read, which tells where they are now.
export function isRead(target: CommentTarget, versions: Versions | undefined): boolean {
  return (
    versions !== undefined &&
    [target, target.start ?? target].every((on) => linesIn(on, versions) !== undefined)
  );
}

// Whether the first of a comment's lines, on the line `first` now, comes before its last, on the
// line `last` now, or after it, as it did where they were, in the version both are in. Lines of
// different versions come in no order.
function inOrder(start: LineOnSide, target: LineOnSide, first: number, last: number): boolean {
  return (
    versionOf(start) !== versionOf(target) ||
    Math.sign(first - last) === Math.sign(start.line - target.line)
  );
}

// The target on the lines its lines are in the versions of its file, the same target where they're
// where they were, or undefined where the versions they're in aren't read, or one of its lines isn't
// in them, the last, or the first of several, as once it's changed or removed, or the first of
// several is no longer before its last, as once the last is removed, and the one line with its text
// is before the first.
export function placedIn<Target extends CommentTarget>(
  target: Target,
  versions: Versions | undefined,
): Target | undefined {
  if (versions === undefined) {
    return undefined;
  }

  const line = placedOn(target, versions);

  if (line === undefined) {
    return undefined;
  }

  const { start } = target;

  if (start === undefined) {
    return line === target.line ? target : { ...target, line };
  }

  const first = placedOn(start, versions);

  if (first === undefined || !inOrder(start, target, first, line)) {
    return undefined;
  }

  return line === target.line && first === start.line
    ? target
    : { ...target, line, start: { ...start, line: first } };
}
