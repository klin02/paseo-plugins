import { addedOnSide } from "./file-changes";
import type { Changes, Side } from "./file-changes";
import { git } from "./git";
import type { UnhighlightedDiff } from "./highlight";
import { numbersLines } from "./line-map";
import { parseDiff } from "./patch";
import { emptyTree } from "./repository";

// The version of a file a diff goes to: the index's or the worktree's, as an uncommitted diff on
// the side goes to, the worktree's where the file's untracked there, or a commit's or a tree's, with
// the object directories that have what the repository hasn't of it, if any.
type DiffedTo =
  | { side: Side; untracked: boolean }
  | { commit: string; alternates?: readonly string[] | undefined };

// The diff of the file at the path from no file at all to the version, which adds its every line: a
// commit's or a tree's as `git diff` reads it from the empty tree, and the index's or the
// worktree's as addedOnSide reads it.
async function addedTo(directory: string, path: string, to: DiffedTo): Promise<Buffer> {
  const added =
    "commit" in to
      ? await git(directory, "diff", [await emptyTree(directory), to.commit], [path], {
          alternates: to.alternates,
        })
      : await addedOnSide(directory, path, to.side, to.untracked);

  return added;
}

// What a diff of a file was read of: the file's path, and the version the diff goes to.
interface Read {
  path: string;
  to: DiffedTo;
}

// The diff, with every line of the version it goes to, as text.
async function everyLine(
  directory: string,
  { path, to }: Read,
  diff: UnhighlightedDiff,
): Promise<UnhighlightedDiff> {
  const added = await addedTo(directory, path, to);
  const lines = parseDiff(added).lines.map(({ content }) => content.toString("utf8"));

  return { ...diff, contents: { ...diff.contents, new: lines } };
}

// The diff of a file's changes, with every line of the version it goes to where its hunks show none
// of them, though it numbers them, as a rename on its own does, or one without changes, as of a file
// without uncommitted changes, or of a side a file has none on. They're sent where every line is
// asked for, as a text diff's are, so that a comment on one of them, as on a line of a committed
// diff, can be placed, shown, listed and sent.
export async function withEveryLine(
  directory: string,
  read: Read,
  changes: Changes,
  diff: UnhighlightedDiff,
): Promise<UnhighlightedDiff> {
  if (
    !numbersLines(changes) ||
    // Stryker disable next-line ConditionalExpression: a diff with hunks has every line of the version it goes to already, which reading them would only read again.
    diff.hunks.length > 0
  ) {
    return diff;
  }

  const shown = await everyLine(directory, read, diff);

  return shown;
}
