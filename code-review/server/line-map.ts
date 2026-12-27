import type { LineMap } from "../shared/diff";
import { shownDiffOf } from "./file-changes";
import type { Changes } from "./file-changes";
import { kindOf, parseDiff } from "./patch";

// The kinds of diff git prints between two versions that are each text, or no file: with hunks,
// renamed or with its mode changed on its own, or without changes. Not a binary file's, a symlink's,
// or a file's with merge conflicts, which git prints against each side of the merge.
const numbering: ReadonlySet<ReturnType<typeof kindOf>> = new Set([
  "text",
  "unchanged",
  "renamed",
  "mode",
]);

// Whether the diff of a file's changes, as shown, numbers the lines of each of the versions it goes
// between in the other: only where it's of a kind that does, and of neither a submodule nor a
// repository inside the worktree, whose diff git prints with lines of the commit it's at.
export function numbersLines(changes: Changes): boolean {
  return changes.repository === undefined && numbering.has(kindOf(shownDiffOf(changes)));
}

// How the diff of a file's changes, as shown, numbers the lines of each of the versions it goes
// between in the other, by the kind of each line of its hunks, or undefined where it doesn't.
export function lineMapOf(changes: Changes): LineMap | undefined {
  if (!numbersLines(changes)) {
    return undefined;
  }

  return parseDiff(shownDiffOf(changes)).hunks.map(({ oldStart, newStart, lines }) => ({
    oldStart,
    newStart,
    lines: lines.map(({ kind }) => ({ kind })),
  }));
}
