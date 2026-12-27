import type { LineMap } from "../shared/diff";
import { statusAtHead } from "./changes";
import { hashOf } from "./commits";
import { indexChanged, reviewIn } from "./review";
import type { BothSides } from "./review";
import { untilUnchanged } from "./tries";
import { readUnstaged } from "./uncommitted";
import { linesAfter, linesAt } from "./version-lines";
import type { Lines } from "./version-lines";

// How the review numbers a file's lines, by its staged diff and its unstaged one, where each does.
interface Review {
  staged?: LineMap | undefined;
  unstaged?: LineMap | undefined;
}

// The lines HEAD and the worktree have a file as: null where the review has none of the version's, as
// of a binary file, and undefined where the uncommitted changes can't be read, or don't say.
interface LocalLines {
  head?: Lines | null | undefined;
  worktree?: Lines | null | undefined;
}

// The lines HEAD and the worktree have the file as, by how the review numbers its lines, and its
// changes on each side, from the lines HEAD has, if it has any.
export function localLines(
  review: Review | undefined,
  { staged, unstaged }: BothSides,
  inHead: Lines | null | undefined,
): LocalLines {
  if (review === undefined) {
    return {};
  }

  const head = inHead ?? [];

  return {
    head: review.staged === undefined ? null : head,
    worktree: review.unstaged === undefined ? null : linesAfter(unstaged, linesAfter(staged, head)),
  };
}

// A file the uncommitted changes have at a path: that, the path HEAD has it at, how the review numbers
// its lines, and those.
export interface LocalFile {
  path: string;
  headPath: string;
  review: Review | undefined;
  lines: LocalLines;
}

// The commit HEAD is at, and files the uncommitted changes from it have.
export interface LocalFiles {
  head: string;
  files: readonly LocalFile[];
}

// Reads the files the uncommitted changes have at the paths, as the review of those has them: again
// while HEAD or the index changes as they're read, and none of them while HEAD has no commit, or
// where it's still changing.
export async function readLocalFiles(
  directory: string,
  paths: readonly string[],
  hideWhitespace: boolean | undefined,
): Promise<LocalFiles | undefined> {
  const { local } = await untilUnchanged(async () => {
    const { entries, head, unmerged } = await statusAtHead(directory);

    if (head === null) {
      return {};
    }

    const changesOf = await readUnstaged(directory, entries, paths, hideWhitespace);

    const read = paths.map((path) => {
      const { indexPath, listed, changes } = changesOf(path);

      return { path, headPath: changes.staged?.renamedFrom ?? indexPath, listed, changes };
    });

    const inHead = await linesAt(
      directory,
      head,
      read.map(({ headPath }) => headPath),
    );

    const files = read.map(({ path, headPath, listed, changes }) => {
      // The review numbers no lines of a file with merge conflicts.
      const review = unmerged.includes(path) ? {} : reviewIn(path, listed, changes);
      const lines = localLines(review, changes, inHead.get(headPath));

      return { path, headPath, review, lines };
    });

    const moved = (await hashOf(directory, "HEAD")) !== head;

    return {
      local: moved ? undefined : { head, files },
      changed: moved || read.some(({ listed, changes }) => indexChanged(listed, changes)),
    };
  });

  return local;
}
