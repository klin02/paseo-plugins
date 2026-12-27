import type { RpcOutput } from "@getpaseo/plugin";

import type { diffRpc } from "../shared/diff";
import { around, squeezed } from "../shared/placing";
import type { LineOnSide, Versions } from "../shared/placing";
import { backward } from "../shared/versions";
import type { Hunk } from "../shared/versions";
import type { Anchor } from "./comments";
import { everyLine } from "./lines";
import type { IndexedLine, NumberedLine } from "./lines";
import { numbered, numberIn, versionOf } from "./numbering";
import type { Numbering } from "./numbering";
import type { Side } from "./side-by-side";

type Diff = RpcOutput<typeof diffRpc>;

// The texts of the lines next to the line at the index among the lines, in the order they're in,
// before it or after it as `step` goes: those the review numbers one after another from its number
// in its version, `around` at most, up to one that isn't among them. A line the review doesn't
// number there, as one of another version, which inline lines have among them, or one only the index
// has, is passed over.
function nextTo(
  lines: readonly NumberedLine[],
  index: number,
  step: -1 | 1,
  on: LineOnSide,
  numbering: Numbering,
): string[] {
  const version = versionOf(on);
  const found: string[] = [];

  for (let at = index + step; found.length < around; at += step) {
    const line = lines[at];

    if (line === undefined) {
      break;
    }

    const number = numbered(line, version, numbering);

    if (number !== undefined) {
      if (number !== on.line + step * (found.length + 1)) {
        break;
      }

      found.push(line.text);
    }
  }

  return step === 1 ? found : found.toReversed();
}

// The line on its side, with what tells it apart from the others of its version: the text of the
// line at the index among the lines it's shown with, which it is, and of those next to it there, as
// the review numbers them.
export function anchored<On extends LineOnSide>(
  on: On,
  { index, line }: IndexedLine,
  lines: readonly NumberedLine[],
  numbering: Numbering,
): On & { anchor: Anchor } {
  return {
    ...on,
    anchor: {
      text: line.text,
      before: nextTo(lines, index, -1, on, numbering),
      after: nextTo(lines, index, 1, on, numbering),
    },
  };
}

// A diff of a file, as read with every line of its version, and how the review numbers its lines.
type Read = Pick<Diff, "hunks" | "review"> & Partial<Pick<Diff, "contents">>;

// The lines of the versions the diff goes from, in its old column, and to, in its new one, as
// `Versions` has a version's.
export function linesOf(read: Omit<Read, "review">): Record<Side, string[]> {
  const lines: Record<Side, string[]> = { old: [], new: [] };

  for (const line of everyLine(read)) {
    for (const column of ["old", "new"] as const) {
      const number = numberIn(line, column);

      if (number !== undefined) {
        lines[column][number - 1] = squeezed(line.text);
      }
    }
  }

  return lines;
}

// HEAD's lines, as the staged diff goes from them, or where it has no lines, as of a file moved
// without git, which the index has at the path it was moved from, as the unstaged diff goes from
// them, by the numbers HEAD has them at, as where the file was staged before it was moved, without
// those the index hasn't.
function headLines(unstaged: Read, staged: Read, inIndex: readonly Hunk[]): string[] {
  const { old, new: index } = linesOf(staged);

  if (old.length > 0 || index.length > 0) {
    return old;
  }

  const lines: string[] = [];

  for (const [at, text] of linesOf(unstaged).old.entries()) {
    const number = backward(inIndex, at + 1);

    if (number !== undefined) {
      lines[number - 1] = text;
    }
  }

  return lines;
}

// The versions of a file the review numbers lines in, as its staged diff and its unstaged one have
// them, read with every line of their versions: HEAD, which the staged diff goes from, and the
// worktree, which the unstaged diff goes to, each where that diff numbers lines, and else none of its
// lines, as of a binary file. Neither's until both are read with how the review numbers their lines.
export function versionsOf(
  unstaged: Read | undefined,
  staged: Read | undefined,
): Omit<Versions, "mergeBase"> {
  if (unstaged?.review === undefined || staged?.review === undefined) {
    return { head: undefined, worktree: undefined };
  }

  const { staged: inIndex } = unstaged.review;

  return {
    head:
      staged.review.staged === undefined || inIndex === undefined
        ? null
        : headLines(unstaged, staged, inIndex),
    worktree: unstaged.review.unstaged === undefined ? null : linesOf(unstaged).new,
  };
}
