import { groupActions } from "./actions";
import type { Controls, IconAction, RowActions } from "./actions";
import type { GroupRows } from "./commit-range";
import type { KeyboardFocus } from "./focus";
import { settled } from "./focus-held";
import { actedOn, isGroupOpen, isOpen, reachedFile, selectedBy } from "./groups";
import type { GroupName, Open, OpenFile, OpenFiles, SectionName, SidebarGroup } from "./groups";
import type { CommandIn } from "./keymap";
import { runsAction, runShortcut } from "./shortcuts";
import type { ActionCommand, Bar } from "./shortcuts";
import {
  fileOfStop,
  firstRow,
  openRow,
  openStop,
  rowSelects,
  stopBy,
  stopInPlace,
} from "./sidebar-stops";
import type { SidebarStop } from "./sidebar-stops";
import type { Selected } from "./tab-state";

// What the sidebar lists, and what's open.
export interface SidebarList {
  groups: readonly SidebarGroup[];
  // The groups of commits, each with the commits it lists.
  sections: readonly GroupRows[];
  // The headings and rows of the tab that shows, Files or Commits, in order.
  stops: readonly SidebarStop[];
  open: Open | undefined;
  onOpen: (open: OpenFile | OpenFiles) => void;
  // Opens the file once keys stop moving focus past it, as they do while one is held down.
  onPass: (file: OpenFile) => void;
  // What's selected in Commits, and what selects something else there, and opens what it shows:
  // at once, or once keys stop moving focus past the row of what's selected.
  selected?: Selected | undefined;
  onSelect?: (selected: Selected) => void;
  onPassSelected?: (selected: Selected) => void;
  // Marks the files at the paths in the group as reviewed, or unmarks them.
  onReviewed: (group: GroupName, paths: readonly string[]) => void;
}

type SidebarFocus = Pick<KeyboardFocus, "toRow" | "toStop" | "toFilter" | "toFile" | "toGroup">;

// What keys in the sidebar act with, and whether the key is held down.
export interface Sidebar {
  list: SidebarList;
  focus: SidebarFocus;
  controls: Pick<Controls, "press">;
  repeat: boolean;
}

// What keys in a file's row act with: the file, its actions, and what opens its menu.
export interface RowKeys {
  stop: OpenFile;
  bar: Bar;
  // Whether focus is on the row itself, rather than on one of its actions' buttons.
  own: boolean;
  // Whether the file can be marked as reviewed.
  markable: boolean;
  onMenu: () => void;
}

// What keys in a group's heading act with.
export interface HeadingKeys {
  stop: { group: SectionName };
  // The group of files its view shows: its own, or for a group of commits, the committed files.
  shows: GroupName;
  // Its actions, while it has any.
  bar: Bar | undefined;
  expanded: boolean;
  // Whether the group is open, or for a group of commits, its heading is what's selected.
  open: boolean;
  // For a group of commits, what its heading selects in Commits, whose files its view shows.
  selects?: Selected | undefined;
  onToggle: () => void;
  onOpen: () => void;
}

// Opens the file whose row the stop is, or selects what the row selects in Commits: at once, or
// while the key is held down, once keys stop moving focus past it.
function reach(stop: SidebarStop, { list, repeat }: Sidebar): void {
  const file = fileOfStop(stop);
  const selects = rowSelects(stop);

  if (file !== undefined) {
    (repeat ? list.onPass : list.onOpen)(file);
  }

  if (selects !== undefined) {
    (repeat ? list.onPassSelected : list.onSelect)?.(selects);
  }
}

// Moves focus to the stop, opening its file or selecting what it selects if it's a row, once keys
// stop moving focus past it while the key is held down, or up past the first heading, to the
// filter, where the tab that shows has one.
function moveTo(stop: SidebarStop | undefined, step: 1 | -1, sidebar: Sidebar) {
  const { focus } = sidebar;

  if (stop !== undefined) {
    reach(stop, sidebar);
  }

  if (stop === undefined && step === -1) {
    focus.toFilter();
  }

  focus.toStop(stop);
}

// Moves focus on through the tab that shows from the row or heading, a stop at a time, or with
// `headings`, a heading at a time, opening the file of a row it reaches.
export function moving(step: 1 | -1, headings: boolean) {
  return ({ stop, ...sidebar }: { stop: SidebarStop } & Sidebar): boolean => {
    moveTo(stopBy(sidebar.list.stops, stop, step, headings), step, sidebar);

    return true;
  };
}

// Runs the action of the heading's the command runs, if it has any.
function acting(command: ActionCommand) {
  return ({ bar, controls }: { bar: Bar | undefined } & Sidebar): boolean =>
    runShortcut(command, { file: bar }, controls);
}

// Runs the action of the row's the command runs, on its file with Shift or without, as a file's bar
// does: Enter on its own only with focus on the row itself, as on one of its buttons it presses the
// button.
function actingOnFile(command: ActionCommand) {
  return ({ own, bar, controls }: RowKeys & Sidebar): boolean =>
    runsAction(command, own) && runShortcut(command, { part: bar, file: bar }, controls);
}

// The files the sidebar lists of the group.
export function listed({ groups }: Pick<SidebarList, "groups">, group: SectionName): string[] {
  return groups.find(({ name }) => name === group)?.paths ?? [];
}

// Selects one more file, 1, or one fewer, -1, from the row's, and moves focus to the file the
// selection reaches.
function selecting(step: 1 | -1) {
  return ({ stop, list, focus }: RowKeys & Sidebar): boolean => {
    const selected = selectedBy(list.open, stop, listed(list, stop.group), step);

    list.onOpen(selected);
    focus.toStop({ group: stop.group, path: reachedFile(selected) });

    return true;
  };
}

// Opens just the file, if it's one of the files selected, and says whether it was.
function single(file: OpenFile, { open, onOpen }: SidebarList): boolean {
  const selected = open !== undefined && "paths" in open && isOpen(open, file.group, file.path);

  if (selected) {
    onOpen(file);
  }

  return selected;
}

// What each command does with focus in a file's row, and whether it does anything.
const rowCommands: Record<CommandIn<"row">, (row: RowKeys & Sidebar) => boolean> = {
  down: moving(1, false),
  up: moving(-1, false),
  groupDown: moving(1, true),
  groupUp: moving(-1, true),
  selectDown: selecting(1),
  selectUp: selecting(-1),
  into: ({ stop, list, focus }) => {
    focus.toFile(stop, () => {
      list.onOpen(stop);
    });

    return true;
  },
  stage: actingOnFile("stage"),
  discard: actingOnFile("discard"),
  stageFile: actingOnFile("stageFile"),
  discardFile: actingOnFile("discardFile"),
  reviewed: ({ stop, markable, list }) => {
    if (markable) {
      list.onReviewed(stop.group, actedOn(list.open, stop));
    }

    return markable;
  },
  menu: ({ onMenu }) => {
    onMenu();

    return true;
  },
  single: ({ stop, list }) => single(stop, list),
};

// Does what the command does with focus in the file's row, and says whether it did anything: ↓ and
// ↑ move focus on through the sidebar, opening the file of each row they reach, and Alt+↓ and Alt+↑
// move it from heading to heading. Shift+↓ and Shift+↑ select one more file or one fewer, → moves
// focus into the file's diff, opening it first if the view doesn't show it, Enter and Backspace,
// with Shift or without, run the row's actions, V marks the file, or the files selected if it's one
// of them, as reviewed, the menu key opens its menu, and Escape opens just the file, if it's one of
// the files selected.
export function rowKey(command: CommandIn<"row">, row: RowKeys, sidebar: Sidebar): boolean {
  return rowCommands[command]({ ...row, ...sidebar });
}

// → in a group's heading: expands the group, or once it's expanded, opens it, with focus in its
// diff once it shows. A group of commits' heading selected while only a file of it is open, as
// once a tab starts with COMMITS's heading selected, opens all its files.
function expand({
  shows,
  selects,
  expanded,
  open,
  onToggle,
  onOpen,
  list,
  focus,
}: HeadingKeys & Sidebar): boolean {
  if (!expanded) {
    onToggle();

    return true;
  }

  if (!open || !isGroupOpen(list.open, shows)) {
    onOpen();
  }

  focus.toGroup(shows, selects);

  return true;
}

// What each command does with focus in a group's heading, and whether it does anything.
const headingCommands: Record<CommandIn<"heading">, (heading: HeadingKeys & Sidebar) => boolean> = {
  down: moving(1, false),
  up: moving(-1, false),
  groupDown: moving(1, true),
  groupUp: moving(-1, true),
  collapse: ({ expanded, onToggle }) => {
    if (expanded) {
      onToggle();
    }

    return true;
  },
  expand,
  stageFile: acting("stageFile"),
  discardFile: acting("discardFile"),
};

// Does what the command does with focus in the group's heading, and says whether it did anything:
// moves focus on through the sidebar as in a row, ← collapses the group, → expands it, or once it's
// expanded opens it with focus in its diff, and Shift+Enter and Shift+Backspace run its actions.
export function headingKey(
  command: CommandIn<"heading">,
  heading: HeadingKeys,
  sidebar: Sidebar,
): boolean {
  return headingCommands[command]({ ...heading, ...sidebar });
}

// The filter, as keys in it act on it.
interface FilterKeys {
  filter: string;
  onFilter: (filter: string) => void;
}

// What each command does with focus in the filter, and whether it does anything.
const filterCommands: Record<
  CommandIn<"filter">,
  (filter: FilterKeys & Pick<Sidebar, "list" | "focus">) => boolean
> = {
  first: ({ list, focus }) => {
    const first = firstRow(list.stops);

    if (first !== undefined) {
      list.onOpen(first);
      focus.toRow(first);
    }

    return first !== undefined;
  },
  clear: ({ filter, onFilter, list, focus }) => {
    if (filter === "") {
      focus.toStop(openStop(list.open));
    } else {
      onFilter("");
    }

    return true;
  },
};

// Does what the command does with focus in the filter, and says whether it did anything: ↓ and
// Enter move focus to the first file it lists, opening it, and Escape clears it, or once it's empty
// moves focus to what's open.
export function filterKey(
  command: CommandIn<"filter">,
  filter: FilterKeys,
  list: SidebarList,
  focus: SidebarFocus,
): boolean {
  return filterCommands[command]({ ...filter, list, focus });
}

// Once no action is running, moves focus, if nothing has focus, as once the row an action ran from
// is gone, to the row of the file that's open, as the view moves on to it, or else to the row or
// heading in the place held among the sidebar's stops, or with none left, to the filter, and lets
// go of the place. Holds it until then.
export function settledStop(
  held: number | undefined,
  { busy, unfocused }: { busy: boolean; unfocused: boolean },
  { stops, open }: Pick<SidebarList, "stops" | "open">,
  focus: Pick<KeyboardFocus, "toStop" | "toFilter">,
): number | undefined {
  return settled<number, SidebarStop | "filter">(
    held,
    { busy, unfocused },
    {
      find: (index) => openRow(stops, open) ?? stopInPlace(stops, index) ?? "filter",
      land: (stop) => {
        if (stop === "filter") {
          focus.toFilter();
        } else {
          focus.toStop(stop);
        }
      },
    },
  );
}

// A file's row's actions, as keys run them, calling `onRun` just before one runs.
export function rowBar({ actions, row, target }: RowActions, onRun: () => void): Bar {
  return { actions, bar: row, target, onRun };
}

// A group's heading's actions, while it has any, as keys run them, calling `onRun` just before one
// runs: none while the filter hides some of its files.
export function groupBar(
  group: GroupName,
  files: string[] | undefined,
  onRun: () => void,
): Bar<IconAction> | undefined {
  return files === undefined
    ? undefined
    : {
        actions: groupActions[group],
        bar: `group:${group}`,
        target: { group, paths: files },
        onRun,
      };
}
