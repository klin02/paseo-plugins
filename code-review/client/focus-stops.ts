import type { BarAt, HunkEnd } from "./focus";
import type { OpenFile } from "./groups";

// What keys move focus to.
export interface Focusable {
  focus: () => void;
}

// A bar of a diff the view shows, by its element that has focus.
export interface Stop extends Focusable {
  file: OpenFile;
  at: BarAt;
  // Scrolls the view to show the bar's hunk, or file, from its start.
  show: () => void;
  // A hunk's bar's: selects the hunk's first line, or its last, and shows it.
  enter?: (end: HunkEnd) => void;
  // A file's bar's, once its diff shows without hunks, as a binary file's does: focus moves on to it
  // once an action is done, as it does to a hunk's bar.
  bare?: boolean;
}

// How the place compares with the other in the view's order: below 0 before it, above 0 after it.
export function compared([file, bar]: BarAt, [otherFile, otherBar]: BarAt): number {
  return file - otherFile || bar - otherBar;
}

export function inOrder(stops: Iterable<Stop>): Stop[] {
  return [...stops].toSorted((stop, other) => compared(stop.at, other.at));
}

export function indexIn(stops: readonly Stop[], at: BarAt): number {
  return stops.findIndex((stop) => compared(stop.at, at) === 0);
}

export function isHunk({ at: [, bar] }: Stop): boolean {
  return bar >= 0;
}

// The bars, in order, that focus moves on to once an action is done: the hunks', and those of files
// shown without hunks.
export function landings(stops: readonly Stop[]): Stop[] {
  return stops.filter((stop) => isHunk(stop) || stop.bare === true);
}

// Moves focus to the bar, if there's one, and shows it.
export function moveTo(stop: Stop | undefined): void {
  stop?.focus();
  stop?.show();
}
