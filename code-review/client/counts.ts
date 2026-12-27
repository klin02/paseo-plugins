import type { RpcOutput } from "@getpaseo/plugin";

import type { committedCountsRpc } from "../shared/comparison";
import type { diffRpc } from "../shared/diff";

type Diff = RpcOutput<typeof diffRpc>;

const numbers = new Intl.NumberFormat("en-US");

interface LineCounts {
  added: string;
  removed: string;
}

function lineCounts(added: number, removed: number): LineCounts {
  return { added: `+${numbers.format(added)}`, removed: `−${numbers.format(removed)}` };
}

// The numbers of lines a text diff adds and removes, as GitHub shows them after a file's path, even
// while it's collapsed. None for a diff of another kind, or a new or deleted empty file's, whose
// label says what changed instead.
export function countsOf({
  kind,
  hunks,
  collapsed,
  added,
  removed,
}: Pick<Diff, "kind" | "hunks" | "collapsed" | "added" | "removed">): LineCounts | undefined {
  if (kind !== "text" || (hunks.length === 0 && collapsed === undefined)) {
    return undefined;
  }

  return lineCounts(added, removed);
}

// How much a commit changes, as its bar says it after Changed.
interface Totals {
  // How many files, or that it changes none.
  files: string;
  // How many lines they add and remove, as a file's bar counts them, unless it changes no files.
  lines: LineCounts | undefined;
}

export function totalsOf({ files, added, removed }: RpcOutput<typeof committedCountsRpc>): Totals {
  if (files === 0) {
    return { files: "No files", lines: undefined };
  }

  return {
    files: `${numbers.format(files)} ${files === 1 ? "file" : "files"}`,
    lines: lineCounts(added, removed),
  };
}

// What the badge at the end of a commit's row says, where the commit changes more than one file, as
// Sublime Merge marks a commit that changes several: how many, once they're counted.
export function changedBadge(files = 0): string | undefined {
  return files > 1 ? numbers.format(files) : undefined;
}

// How a file's bar reads: the file's status, its path after the one it was renamed from, if it was,
// and, once its diff is read, how many lines a text diff adds and removes.
export function barLabel(
  status: string,
  path: string,
  diff:
    | Pick<Diff, "kind" | "hunks" | "collapsed" | "added" | "removed" | "renamedFrom">
    | undefined,
): string {
  const counts = diff === undefined ? undefined : countsOf(diff);
  const renamed = diff?.renamedFrom === undefined ? undefined : `${diff.renamedFrom} →`;

  return [status, renamed, path, counts?.added, counts?.removed]
    .filter((part) => part !== undefined)
    .join(" ");
}
