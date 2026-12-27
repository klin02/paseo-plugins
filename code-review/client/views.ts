import { worktreeGroups } from "./groups";
import type { Open, OpenFile, WorktreeGroup } from "./groups";

// What the diff view shows of what's open: a file's diff, the committed files' diffs, of those
// selected or of all the sidebar lists, or the diffs of one of the worktree's groups' files, of
// those selected, whatever the filter, as the open file shows, or of all the sidebar lists under
// the filter.
export type View =
  | { kind: "file"; file: OpenFile }
  | { kind: "committed"; selected: readonly string[] | undefined }
  | {
      kind: "group";
      group: WorktreeGroup;
      paths: readonly string[] | undefined;
      // What the group's files are filtered by, and what tells the view apart from the views of
      // other groups and other files selected.
      filter: string;
      key: string;
    };

// The files selected in what's open, if files are.
function selectedIn(open: Open): readonly string[] | undefined {
  return "paths" in open ? open.paths : undefined;
}

export function viewOf(open: Open, filter: string): View {
  const selected = selectedIn(open);
  const group = worktreeGroups.find((name) => name === open.group);

  if (open.path !== undefined) {
    return { kind: "file", file: { group: open.group, path: open.path } };
  }

  if (group === undefined) {
    return { kind: "committed", selected };
  }

  return selected === undefined
    ? { kind: "group", group, paths: undefined, filter, key: group }
    : {
        kind: "group",
        group,
        paths: selected,
        filter: "",
        key: `${group}:${JSON.stringify(selected)}`,
      };
}
