import type { CommittedFile } from "../shared/comparison";
import type { PullSide } from "../shared/github";
import type { Hunk } from "../shared/versions";
import { filesBetween, readOfEach } from "./committed";
import type { Between } from "./file-changes";
import { parseDiff } from "./patch";

// A pull request's diff, as GitHub compares it: from its merge base to its commit, or from one of the
// commits its threads were made on.
interface PullDiff {
  from: string;
  to: string;
}

// What `git diff` takes to diff as GitHub is taken to, by git's defaults, whatever the user's config
// says: the algorithm that picks which lines are changed, where those a change could be on start, and
// how many files are compared for renames, over which a renamed file is one deleted and one added.
function asGitHub({ from, to }: PullDiff): Between {
  return { options: ["--diff-algorithm=default", "--indent-heuristic", "-l1000", from, to] };
}

// The files that differ, a renamed one once, by its new path.
export async function listPullFiles(directory: string, diff: PullDiff): Promise<CommittedFile[]> {
  const files = await filesBetween(directory, asGitHub(diff));

  return files;
}

// The numbers of the lines a row of a file's diff shows, on each side that has one.
export type Row = Record<PullSide, number | undefined>;

// The rows of the file's hunks, in order.
function rowsOf(hunks: readonly Hunk[]): Row[] {
  return hunks.flatMap(({ oldStart, newStart, lines }) => {
    let left = oldStart;
    let right = newStart;

    return lines.map(({ kind }) => {
      const row = {
        LEFT: kind === "added" ? undefined : left,
        RIGHT: kind === "removed" ? undefined : right,
      };

      left += kind === "added" ? 0 : 1;
      right += kind === "removed" ? 0 : 1;

      return row;
    });
  });
}

// The rows the diff shows of each of the files, by path, with three lines around each change, whatever
// whitespace it changes: none of a file whose diff can't be read.
export async function readPullRows(
  directory: string,
  diff: PullDiff,
  files: readonly CommittedFile[],
): Promise<ReadonlyMap<string, readonly Row[]>> {
  const read = await readOfEach(directory, asGitHub(diff), files, undefined, (changes) =>
    rowsOf(parseDiff(changes.diff).hunks),
  );

  return new Map(read.flatMap((file) => (file.read ? [[file.path, file.read]] : [])));
}
