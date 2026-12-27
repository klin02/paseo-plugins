import type { RpcOutput } from "@getpaseo/plugin";

import type { diffRpc } from "../shared/diff";
import type { RunShown } from "./lines";

type Diff = RpcOutput<typeof diffRpc>;

// A mode change on its own has none: its bar shows it, as Magit shows it.
const labels: Record<Exclude<Diff["kind"], "text">, string | undefined> = {
  unchanged: "No changes",
  renamed: "Renamed",
  symlink: "Symlink",
  binary: "Binary file",
  mode: undefined,
  unmerged: "Merge conflicts",
  whitespace: "Only whitespace changes",
  submodule: "Submodule",
  "submodule files": "Submodule's files changed",
  repository: "Git repository",
};

const collapsedLabels: Record<NonNullable<Diff["collapsed"]>, string> = {
  generated: "Generated file",
  large: "Large diff",
};

// What's shown instead of a diff without lines: one of a kind that has none, a new or deleted empty
// file's, or a collapsed one's. Undefined for a diff with lines, or a mode change on its own.
export function labelOf({
  kind,
  hunks,
  collapsed,
}: Pick<Diff, "kind" | "hunks" | "collapsed">): string | undefined {
  if (collapsed !== undefined) {
    return collapsedLabels[collapsed];
  }

  if (kind === "text") {
    return hunks.length > 0 ? undefined : "Empty file";
  }

  return labels[kind];
}

// The kinds of diff with a label whose changes show none of the file's lines, though its versions
// have them: a rename on its own, and with whitespace changes hidden, changes only to whitespace. A
// read that asks for every line has them, so that a comment on one shows under it, as it does under
// one of a mode change on its own, which has no label.
const linelessKinds: ReadonlySet<Diff["kind"]> = new Set(["renamed", "whitespace"]);

// Whether a diff shows its lines, as a run of them with a line commented on shows, whatever its
// label says: one without a label, and one of a kind whose changes show none of the lines its
// versions have, unless it's collapsed.
export function showsLines({
  kind,
  hunks,
  collapsed,
}: Pick<Diff, "kind" | "hunks" | "collapsed">): boolean {
  return (
    labelOf({ kind, hunks, collapsed }) === undefined ||
    (collapsed === undefined && linelessKinds.has(kind))
  );
}

// What a hunk's bar says of the unchanged lines before the hunk: how many the diff leaves out, or
// while they show, that it hides them.
function unchangedLabel(count: number, shown: boolean): string {
  const lines = count === 1 ? "1 unchanged line" : `${count} unchanged lines`;

  return shown ? `Hide ${lines}` : lines;
}

// What the middle of a hunk's bar shows of the `count` unchanged lines before the hunk: how many the
// diff leaves out, which shows them, or while they're open, what hides them. Nothing while there
// are none, or a comment on one of them keeps them shown.
export function unchangedButton(
  count: number,
  shown: RunShown,
): { label: string; hides: boolean } | undefined {
  if (count === 0 || shown === "kept") {
    return undefined;
  }

  return { label: unchangedLabel(count, shown === "open"), hides: shown === "open" };
}
