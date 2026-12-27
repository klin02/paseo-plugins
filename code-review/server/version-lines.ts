import { listedAt } from "../shared/comparison";
import { around } from "../shared/placing";
import type { Anchor } from "../shared/review";
import { betweenOf, readOfEach } from "./committed";
import type { Changes } from "./file-changes";
import { numbersLines } from "./line-map";
import { parseDiff } from "./patch";
import type { Line } from "./patch";

// A version's lines, as text, in order.
export type Lines = readonly string[];

function textOf({ content }: Line): string {
  return content.toString("utf8");
}

// The lines the commit has each file at the paths as, by path, null for one it has without lines
// that can be read, as a binary file, and none for one it hasn't. They're read as the diffs that add
// every line, which one command reads of many files.
export async function linesAt(
  directory: string,
  commit: string,
  paths: readonly string[],
): Promise<ReadonlyMap<string, Lines | null>> {
  const added = await readOfEach(
    directory,
    await betweenOf(directory, null, commit),
    // Stryker disable next-line ArrayDeclaration: none of the paths is that of what's listed instead.
    [...new Set(paths)].map((path) => listedAt([], path)),
    undefined,
    ({ diff }) => ({ isThere: diff.length > 0, ...parseDiff(diff) }),
  );

  return new Map(
    added.flatMap(({ path, read }): [string, Lines | null][] => {
      if (read === undefined) {
        return [[path, null]];
      }

      return read.isThere ? [[path, read.kind === "text" ? read.lines.map(textOf) : null]] : [];
    }),
  );
}

// The lines of the version a file's changes go to, from those of the one they go from, which they
// leave as they are where they change none, as a rename does. Undefined where the changes don't say, as
// those of a binary file don't, or of one that was.
export function linesAfter(
  changes: Changes | undefined | null,
  before: Lines | undefined,
): Lines | undefined {
  if (!changes) {
    return before;
  }

  const { lines } = parseDiff(changes.diff);

  if (lines.length > 0) {
    return lines.filter(({ kind }) => kind !== "removed").map(textOf);
  }

  return numbersLines(changes) ? before : undefined;
}

// What tells the line at the number apart from the others of the version, as a comment started on it
// does: its text, and those of the lines next to it. Undefined where the version has no such line, or
// its lines aren't known.
export function anchorAt(lines: Lines | null | undefined, line: number): Anchor | undefined {
  if (!lines) {
    return undefined;
  }

  const text = lines[line - 1];

  return text === undefined
    ? undefined
    : {
        text,
        before: lines.slice(Math.max(0, line - 1 - around), line - 1),
        after: lines.slice(line, line + around),
      };
}
