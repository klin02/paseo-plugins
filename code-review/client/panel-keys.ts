import type { KeyboardFocus } from "./focus";
import type { Open } from "./groups";
import type { CommandIn } from "./keymap";
import type { Picking } from "./picker";
import type { ReviewTargets } from "./review-keys";
import { openStop } from "./sidebar-stops";
import type { SidebarTab } from "./tab-state";

// The panel's find bar, as keys anywhere in the panel act on it.
export interface FindTargets {
  // Opens it, or moves focus back to it while it's open.
  open: () => void;
  isOpen: () => boolean;
  // Moves to the next match, 1, or the one before, -1.
  step: (by: 1 | -1) => void;
}

// What the panel compares, as keys anywhere in the panel act on it. Each says whether it did
// anything: a picker opens only where there's something to pick, and the two swap only where
// there's a base.
export interface CompareTargets {
  pick: (picking: Picking) => boolean;
  swap: () => boolean;
}

// The sidebar and its tabs, as keys anywhere in the panel act on them: shows one, and the sidebar
// where it's hidden, and says whether it could, as Commits can't while the sidebar has no tabs, and
// lists what Files does; and hides the sidebar, or shows it again.
export interface SidebarTargets {
  show: (tab: SidebarTab) => boolean;
  toggle: () => void;
}

// What keys anywhere in the panel act on.
interface PanelTargets {
  focus: Pick<KeyboardFocus, "toSidebar">;
  find: FindTargets;
  compare: CompareTargets;
  sidebar: SidebarTargets;
  review: ReviewTargets;
}

// Moves to the next match, or the one before, while the find bar is open, and says whether it did.
function stepWhileOpen(find: FindTargets, by: 1 | -1): boolean {
  if (!find.isOpen()) {
    return false;
  }

  find.step(by);

  return true;
}

// Shows the sidebar's tab, with focus in what's open there, once it shows, where the sidebar has
// it.
function showing(tab: SidebarTab) {
  return ({ focus, sidebar }: PanelTargets): boolean => {
    const shown = sidebar.show(tab);

    if (shown) {
      focus.toSidebar("open", tab);
    }

    return shown;
  };
}

// Opens the picker of one of the two that are compared, where there's something to pick, and shows
// Commits, which has the bar the picker opens under.
function picking(picked: Picking) {
  return ({ compare, sidebar }: PanelTargets): boolean => {
    const opened = compare.pick(picked);

    if (opened) {
      sidebar.show("commits");
    }

    return opened;
  };
}

// What each command does with focus anywhere in the panel, and whether it did something: `/` shows
// Files and moves focus to the filter, F and C show Files and Commits, with focus in what's open or
// selected there, S hides the sidebar or shows it again, ⌘F opens the find bar, ⌘G and ⇧⌘G move
// from match to match while it's open, B and H open the base's picker and the head's, showing
// Commits, which has the bar they open under, R swaps the two, A opens the review, N and ⇧N move
// from comment to comment pending, and T and ⇧T from thread to unresolved thread.
const panelCommands: Record<CommandIn<"panel">, (targets: PanelTargets) => boolean> = {
  filter: ({ focus, sidebar }) => {
    sidebar.show("files");
    focus.toSidebar("filter", "files");

    return true;
  },
  files: showing("files"),
  commits: showing("commits"),
  sidebar: ({ sidebar }) => {
    sidebar.toggle();

    return true;
  },
  find: ({ find }) => {
    find.open();

    return true;
  },
  findNext: ({ find }) => stepWhileOpen(find, 1),
  findPrevious: ({ find }) => stepWhileOpen(find, -1),
  base: picking("base"),
  head: picking("head"),
  swap: ({ compare }) => compare.swap(),
  review: ({ review }) => review.open(),
  nextComment: ({ review }) => review.step(1),
  previousComment: ({ review }) => review.step(-1),
  nextThread: ({ review }) => review.stepThread(1),
  previousThread: ({ review }) => review.stepThread(-1),
};

// Does what the command does with focus anywhere in the panel, and says whether it did something.
export function panelCommand(command: CommandIn<"panel">, targets: PanelTargets): boolean {
  return panelCommands[command](targets);
}

// Moves focus to what's open in Files: the open file's row or the open group's heading, or with
// nothing open, to the filter, `orFilter`, or nowhere.
export function toOpenFile(
  open: Open | undefined,
  focus: Pick<KeyboardFocus, "toStop" | "toFilter">,
  orFilter: boolean,
): void {
  const stop = openStop(open);

  if (stop !== undefined) {
    focus.toStop(stop);
  } else if (orFilter) {
    focus.toFilter();
  }
}

// An arrow with focus nowhere in the panel that keys act on: moves focus to what's open in the
// sidebar's tab that shows, or while the sidebar is hidden, into the diff, and says it did
// something, so that no arrow pressed in the panel does nothing.
export function openCommand(focus: Pick<KeyboardFocus, "toSidebar">): boolean {
  focus.toSidebar("open");

  return true;
}
