import { openAfter } from "./groups";
import type { Changes, Hidden, Open } from "./groups";
import { sameSelected } from "./selecting";
import type { Selected } from "./tab-state";

// The changes as listed, of what a tab compared: its base and its head, as it keeps them.
export interface ListedOf {
  changes: Changes;
  compared: string;
}

// What the panel shows as it works out what's open: what the sidebar hides, what's to open in place
// of what's open, once something is, and what's selected in Commits, once something is.
export interface Showing {
  hidden: Hidden;
  opens: { open: Open | undefined } | undefined;
  selected: Selected | undefined;
}

// The changes, as listed of what the tab compares, once they're listed anew: other changes than
// those listed before.
export function listedAnew(
  changes: Changes | undefined,
  compared: string,
  listed: ListedOf | undefined,
): ListedOf | undefined {
  return changes === undefined || changes === listed?.changes ? undefined : { changes, compared };
}

// What to show once the changes are listed anew, as openAfter has it: once they're listed of
// another base or head than the tab compared, the first file the sidebar lists, as on opening
// Better Diff.
function openedAfter(
  open: Open | undefined,
  listed: ListedOf | undefined,
  next: ListedOf,
  hidden: Hidden,
): Open | undefined {
  if (listed === undefined) {
    return openAfter(open, undefined, next.changes, hidden);
  }

  return listed.compared === next.compared
    ? openAfter(open, listed.changes, next.changes, hidden)
    : openAfter(undefined, undefined, next.changes, hidden);
}

// The view of all the committed files, as a commits' group's heading opens it.
const committedView: Open = { group: "committed" };

// What's open, of what was to be, as what's selected in Commits lists it, so that the diff never
// shows other than what's selected, nor nothing of it: with the uncommitted changes selected,
// nothing in place of committed files, and with anything else, a file or files of the committed
// ones, or else all of them, in the view that says what they are while there are none. As it was
// to be until something's selected.
function openWithin(open: Open | undefined, selected: Selected | undefined): Open | undefined {
  if (selected === undefined) {
    return open;
  }

  if (selected === "uncommitted") {
    return open?.group === "committed" ? undefined : open;
  }

  return open?.group === "committed" ? open : committedView;
}

// What's open as the panel shows what the tab compares, from what was: moved on as openedAfter has
// it, once the changes are listed anew, or what `opens` has in place of that, once it has
// something, and whichever it is, as what's selected in Commits lists it.
export function openNow(
  open: Open | undefined,
  listed: ListedOf | undefined,
  next: ListedOf | undefined,
  { hidden, opens, selected }: Showing,
): Open | undefined {
  const moved = next === undefined ? open : openedAfter(open, listed, next, hidden);

  return openWithin(opens === undefined ? moved : opens.open, selected);
}

// The committed files as last read, by what's selected in Commits that they're the files of, if any
// are, and what's selected there now, which they're the files of only once it's read.
export interface CommittedShown {
  committed: { selected: Selected } | undefined;
  selected: Selected | undefined;
}

// What the view shows of what's open, given what it showed before: what's open, but for committed
// files, what it showed before until those read are the ones of what's selected in Commits, so that
// it neither reads nor shows what's open among the files of what was selected before.
export function openInView(
  open: Open | undefined,
  { committed, selected }: CommittedShown,
  before: Open | undefined,
): Open | undefined {
  return open?.group === "committed" &&
    committed !== undefined &&
    !sameSelected(selected, committed.selected)
    ? before
    : open;
}
