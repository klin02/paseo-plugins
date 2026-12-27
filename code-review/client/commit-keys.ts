import { rangeBy, selectedAt } from "./commit-range";
import { isGroupOpen } from "./groups";
import type { CommitGroup } from "./groups";
import type { CommandIn } from "./keymap";
import { sameSelected } from "./selecting";
import { moving } from "./sidebar-keys";
import type { Sidebar, SidebarList } from "./sidebar-keys";
import { commitOfStop, rowSelects, selectedStop } from "./sidebar-stops";
import type { SidebarStop } from "./sidebar-stops";
import type { Selected } from "./tab-state";

// What keys in a row of Commits act with: the uncommitted changes' row, that of the changes since the
// last review, a commit's, or the row that lists more commits.
export interface CommitKeys {
  stop: SidebarStop;
}

// What a group of commits' heading selects, once it's pressed: all that's new on the base, or for
// the head's own commits, all of them.
export function headingSelects(group: CommitGroup): Selected {
  return group === "newOnBase" ? "newOnBase" : "commits";
}

// Whether a group of commits' heading is what's selected.
export function headingSelected(group: CommitGroup, selected: Selected | undefined): boolean {
  return headingSelects(group) === selected;
}

// → in the uncommitted changes' row: selects them, if they aren't, and moves focus into the view of
// what's open in them, once it shows.
function intoUncommitted({ list, focus }: Sidebar): boolean {
  if (list.selected !== "uncommitted") {
    list.onSelect?.("uncommitted");
  }

  focus.toGroup(undefined, "uncommitted");

  return true;
}

// Selects one more commit, 1, or one fewer, -1, from the commit's row, where the two are a range's
// ends: at once, or while the key is held down, once keys stop moving focus past it. Moves focus to
// the commit the selection reaches.
function selecting(step: 1 | -1) {
  return ({ stop, list, focus, repeat }: CommitKeys & Sidebar): boolean => {
    const commit = commitOfStop(stop);

    if (commit === undefined) {
      return false;
    }

    const next = rangeBy(list.selected, commit, list.sections, step);

    if (next !== undefined) {
      (repeat ? list.onPassSelected : list.onSelect)?.(next);
      focus.toStop(selectedStop(next));
    }

    return true;
  };
}

// What → in the row moves focus into the diff of: what it selects, or of a commit's row that a range
// selected has, the range.
function intoOf(stop: SidebarStop, { selected, sections }: SidebarList): Selected | undefined {
  const commit = commitOfStop(stop);

  return commit === undefined ? rowSelects(stop) : selectedAt(selected, commit, sections);
}

// What each command does with focus in a row of Commits, and whether it does anything.
const commitCommands: Record<CommandIn<"commit">, (row: CommitKeys & Sidebar) => boolean> = {
  down: moving(1, false),
  up: moving(-1, false),
  groupDown: moving(1, true),
  groupUp: moving(-1, true),
  selectDown: selecting(1),
  selectUp: selecting(-1),
  into: ({ stop, ...sidebar }) => {
    const { list, focus } = sidebar;
    const selects = intoOf(stop, list);

    if (selects === "uncommitted") {
      return intoUncommitted(sidebar);
    }

    if (selects === undefined) {
      return false;
    }

    if (!sameSelected(list.selected, selects) || !isGroupOpen(list.open, "committed")) {
      list.onSelect?.(selects);
    }

    focus.toGroup("committed", selects);

    return true;
  },
  none: ({ stop, list }) => {
    const commit = commitOfStop(stop);

    if (commit === undefined) {
      return false;
    }

    const at = selectedAt(list.selected, commit, list.sections);

    list.onSelect?.("anchor" in at ? commit : "commits");

    return true;
  },
};

// Does what the command does with focus in a row of Commits, and says whether it did anything: ↓
// and ↑ move focus on through Commits, selecting the uncommitted changes, the changes since the
// last review, or the commit of each row they reach, Alt+↓ and Alt+↑ move it from heading to
// heading. Shift+↓ and Shift+↑ select one more commit or one fewer, → moves focus into the diffs of
// what the row selects, or of the range of commits selected that has it, selecting it first if it
// isn't, and Escape in a commit's row selects COMMITS's heading, or of a range's, just the commit.
export function commitKey(
  command: CommandIn<"commit">,
  row: CommitKeys,
  sidebar: Sidebar,
): boolean {
  return commitCommands[command]({ ...row, ...sidebar });
}
