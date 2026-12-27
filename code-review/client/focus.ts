import { createContext } from "react";

import { settled } from "./focus-held";
import { crossing, isInto, sameFile } from "./focus-into";
import type { CommentKey, Pending, Showing } from "./focus-into";
import { compared, indexIn, inOrder, isHunk, landings, moveTo } from "./focus-stops";
import type { Focusable, Stop } from "./focus-stops";
import type { GroupName, Open, OpenFile } from "./groups";
import { shownFileKey } from "./shown-diffs";
import type { SidebarStop, StopGroup } from "./sidebar-stops";
import { tabFocus } from "./tab-focus";
import type { TabFocus } from "./tab-focus";
import type { Selected } from "./tab-state";

// Where a bar is in the view's order: its file's index in the view, and then its own in the file's
// diff, the file's bar first, then its mode change's, and then each hunk's by the hunk's index.
export type BarAt = readonly [number, number];

// A file's bar's own index in its file's diff, and its mode change's.
export const fileBar = -2;
export const modeBar = -1;

// Which line of a hunk a selection starts at once keys move it into the hunk.
export type HunkEnd = "first" | "last";

// A row of the sidebar: a file's, in its group, or in a group of commits, a commit's, by its hash,
// or the one that lists more, or the uncommitted changes'.
interface Row {
  group: StopGroup;
  path: string;
}

// The files the sidebar lists, in which keys open the next file from a view of one.
interface ListedFiles {
  // The file listed after the file, 1, or before it, -1, if any.
  listed: (file: OpenFile, step: 1 | -1) => OpenFile | undefined;
  open: (file: OpenFile) => void;
}

// Where keys move focus to in a panel: the sidebar's filter, headings and rows, and the bars of the
// diffs it shows, as they're added until the functions adding them return are called, and the
// sidebar's tabs.
export interface KeyboardFocus extends TabFocus {
  addRow: (file: Row, row: Focusable) => () => void;
  addHeading: (group: StopGroup, heading: Focusable) => () => void;
  addFilter: (filter: Focusable) => () => void;
  addListed: (listed: ListedFiles) => () => void;
  addStop: (stop: Stop) => () => void;
  // Has keys open the next file or the one before past the view's bars, as they do in a view of
  // one file.
  addCrossing: () => () => void;
  // Moves focus to the file's row, or while the sidebar doesn't list it, to its group's heading.
  toRow: (file: Row) => void;
  toHeading: (group: StopGroup) => void;
  // Moves focus to the heading, or the row, if there's one.
  toStop: (stop: SidebarStop | undefined) => void;
  toFilter: () => void;
  // Moves focus to the file's first hunk, or its bar if it has none, and shows it, or while the view
  // doesn't show the file, opens it with `open`, and moves focus there once it shows.
  toFile: (file: OpenFile, open: () => void) => void;
  // Moves focus into the view of the group, to its first file's first hunk, or that file's bar if it
  // has none, and shows it: at once while the view shows it, or else once it does. With what it's to
  // show of what's selected in Commits, `shows`, into the view that shows that, rather than what it
  // showed before, as the committed files of the commit selected before, which it shows while those
  // of the commit selected are read. Without a group, into a view of any group, or file, that shows
  // that.
  toGroup: (group: GroupName | undefined, shows?: Selected) => void;
  // Adds the comment, thread or reply, as a diff shows it.
  addComment: (key: CommentKey, comment: Focusable) => () => void;
  // Moves focus to it, at once while a diff shows it, or else once one does, after opening its file's
  // diff with `open`, unless that's what shows, or with `alone`, only once the view of just that file
  // does. Where the diff shows without it, as a collapsed one does, focus moves to its first hunk, or
  // its file's bar if it has none, until the diff shows it.
  toComment: (key: CommentKey, file: OpenFile, open: () => void, alone?: boolean) => void;
  // Moves focus to it once a diff shows it again, as once an edit of it ends.
  backToComment: (key: CommentKey) => void;
  // Moves focus to the bar after the one at the place, 1, or before it, -1, and shows it. Past the
  // view's last bar, or before its first, while it crosses files, opens the next file, with focus
  // on its bar, or the one before, with focus on its last bar once it shows.
  toBarBy: (at: BarAt, step: 1 | -1) => void;
  // Moves focus to the next file's bar after the place, or the one before it, and shows it. Past
  // either end, while the view crosses files, opens the next file or the one before, with focus on
  // its bar.
  toFileBy: (at: BarAt, step: 1 | -1) => void;
  // Moves focus on from the hunk at the place to the next, 1, selecting its first line, or to the
  // one before, -1, selecting its last. Nothing past either end.
  toLinesBy: (at: BarAt, step: 1 | -1) => void;
  // Moves focus to the bar at the place, without scrolling the view to it, as once the pointer is
  // pressed on its hunk's lines.
  toBarAt: (at: BarAt) => void;
  // Gives up moving focus to a file or group keys opened once it shows, as once the pointer is
  // pressed.
  abandon: () => void;
  // Holds the place, in the order of the hunks, and of the bars of files shown without any, of the
  // first one at the place or after it, as an action runs from a bar there.
  hold: (at: BarAt) => void;
  // Once no action is `busy` and the view shows a hunk or a bar to move focus to, moves focus to the
  // one in the place held, or the last, if nothing has focus, as once the bar of what the action
  // ran on is gone, and lets go of the place.
  settle: (busy: boolean, unfocused: boolean) => void;
  // Tells that the view of what's open shows, with its bars, once its diffs are read, or why they
  // can't be, and what it shows of what's selected in Commits, until the returned function is
  // called, as once it no longer does.
  shown: (view: Open, shows?: Selected) => () => void;
  // Whether focus waits to move on: to the place held, once the action settles, or to a file keys
  // in the view opened past its bars, once it shows.
  waiting: () => boolean;
}

// Adds the item to the items, until the returned function is called.
function added<Item>(items: Set<Item>, item: Item): () => void {
  items.add(item);

  return () => {
    items.delete(item);
  };
}

export function keyboardFocus(): KeyboardFocus {
  const rows = new Map<string, Focusable>();
  const headings = new Map<StopGroup, Focusable>();
  const filters = new Set<Focusable>();
  const listings = new Set<ListedFiles>();
  const stops = new Set<Stop>();
  const crossings = new Set<object>();
  const comments = new Map<CommentKey, Focusable>();
  // The index of the place held among the landings, while one is.
  let held: number | undefined;
  let pending: Pending | undefined;
  let showing: Showing | undefined;

  function ofFile(file: OpenFile): Stop[] {
    return inOrder(stops).filter((stop) => sameFile(stop.file, file));
  }

  // The file's first hunk, or its bar if it has none.
  function entry(file: OpenFile): Stop | undefined {
    const shown = ofFile(file);

    return shown.find(isHunk) ?? shown.find(({ at: [, bar] }) => bar === fileBar);
  }

  // The first hunk of the view's first file, or that file's bar if it has none.
  function first(): Stop | undefined {
    const [shown] = inOrder(stops);

    return shown === undefined ? undefined : entry(shown.file);
  }

  // Moves focus to the first hunk of the file, whose diff shows, or its bar if it has none, until the
  // diff shows the comment.
  function untilComment(key: CommentKey, file: OpenFile): void {
    moveTo(entry(file));
    pending = { bar: "comment", key, file: undefined };
  }

  // Opens the file listed after the file, or before it, with focus on the bar once it shows, while
  // the view crosses files.
  function cross(file: OpenFile, step: 1 | -1, bar: "file" | "last"): void {
    for (const listing of crossings.size > 0 ? listings : []) {
      const next = listing.listed(file, step);

      if (next !== undefined) {
        pending = { file: next, bar };
        listing.open(next);
      }
    }
  }

  // Moves focus to the next bar, or past the view's ends from the one at the place, if there's none.
  function moveOn(next: Stop | undefined, at: BarAt, step: 1 | -1, bar: "file" | "last"): void {
    pending = undefined;

    if (next !== undefined) {
      moveTo(next);

      return;
    }

    const from = inOrder(stops).find((stop) => compared(stop.at, at) === 0);

    if (from !== undefined) {
      cross(from.file, step, bar);
    }
  }

  function toHeading(group: StopGroup): void {
    pending = undefined;
    headings.get(group)?.focus();
  }

  function toFilter(): void {
    pending = undefined;

    for (const filter of filters) {
      filter.focus();
    }
  }

  // Moves focus to the first hunk of the view keys move focus into, of any without a group, at once
  // while it shows, or else once it does, as until then it can have the file's bar without its hunks.
  function toGroup(group?: GroupName, shows?: Selected): void {
    const into = { group, shows };
    const shown = showing !== undefined && isInto(into, showing);

    pending = shown ? undefined : { bar: "first", ...into };
    moveTo(shown ? first() : undefined);
  }

  // To the file's row, or while the sidebar doesn't list it, as while its group is collapsed or the
  // filter hides it, to its group's heading.
  function toRow(file: Row): void {
    const row = rows.get(shownFileKey(file));

    pending = undefined;

    if (row === undefined) {
      toHeading(file.group);
    } else {
      row.focus();
    }
  }

  return {
    addRow: (file, row) => {
      rows.set(shownFileKey(file), row);

      return () => {
        rows.delete(shownFileKey(file));
      };
    },
    addHeading: (group, heading) => {
      headings.set(group, heading);

      return () => {
        headings.delete(group);
      };
    },
    addFilter: (filter) => added(filters, filter),
    addListed: (listed) => added(listings, listed),
    addStop: (stop) => {
      const remove = added(stops, stop);

      if (pending?.bar === "file" && sameFile(pending.file, stop.file) && stop.at[1] === fileBar) {
        pending = undefined;
        moveTo(stop);
      }

      return remove;
    },
    addCrossing: () => added(crossings, {}),
    toRow,
    toHeading,
    toStop: (stop) => {
      if (stop?.path !== undefined) {
        toRow({ group: stop.group, path: stop.path });
      } else if (stop !== undefined) {
        toHeading(stop.group);
      }
    },
    toFilter,
    ...tabFocus({
      toFilter,
      toRow,
      toFirst: () => {
        toGroup();
      },
      abandon: () => {
        pending = undefined;
      },
    }),
    toFile: (file, open) => {
      const target = entry(file);

      if (target === undefined) {
        pending = { file, bar: "entry" };
        open();
      } else {
        pending = undefined;
        moveTo(target);
      }
    },
    toGroup,
    addComment: (key, comment) => {
      comments.set(key, comment);

      if (pending?.bar === "comment" && pending.key === key) {
        pending = undefined;
        comment.focus();
      }

      return () => {
        if (comments.get(key) === comment) {
          comments.delete(key);
        }
      };
    },
    toComment: (key, file, open, alone = false) => {
      const inFile = showing !== undefined && sameFile(file, showing.view);
      const comment = alone && !inFile ? undefined : comments.get(key);

      pending = undefined;

      if (comment !== undefined) {
        comment.focus();
      } else if (inFile) {
        untilComment(key, file);
      } else {
        pending = { bar: "comment", key, file };
        open();
      }
    },
    backToComment: (key) => {
      pending = { bar: "comment", key, file: undefined };
    },
    toBarBy: (at, step) => {
      const shown = inOrder(stops);
      const index = indexIn(shown, at);

      moveOn(
        index === -1 ? undefined : shown[index + step],
        at,
        step,
        step === 1 ? "file" : "last",
      );
    },
    toFileBy: (at, step) => {
      const bars = inOrder(stops).filter((stop) => stop.at[1] === fileBar);

      const next =
        step === 1
          ? bars.find((stop) => compared(stop.at, at) > 0)
          : bars.findLast((stop) => compared(stop.at, at) < 0);

      moveOn(next, at, step, "file");
    },
    toLinesBy: (at, step) => {
      pending = undefined;
      const hunks = inOrder(stops).filter(isHunk);
      const index = indexIn(hunks, at);
      const next = index === -1 ? undefined : hunks[index + step];

      next?.focus();
      next?.enter?.(step === 1 ? "first" : "last");
    },
    toBarAt: (at) => {
      pending = undefined;
      inOrder(stops)
        .find((stop) => compared(stop.at, at) === 0)
        ?.focus();
    },
    abandon: () => {
      pending = undefined;
    },
    hold: (at) => {
      held = landings(inOrder(stops)).filter((stop) => compared(stop.at, at) < 0).length;
    },
    settle: (busy, unfocused) => {
      const shown = landings(inOrder(stops));

      held = settled(
        held,
        { busy, unfocused },
        {
          // The one in the place held, or the last, while the view shows any.
          find: (index) => shown.at(Math.min(index, shown.length - 1)),
          land: (stop) => {
            stop.focus();
          },
        },
      );
    },
    waiting: () => held !== undefined || crossing(pending),
    shown: (view, shows) => {
      const now = { view, shows };

      showing = now;

      if (pending?.bar === "last" || pending?.bar === "entry") {
        const { file, bar } = pending;

        if (sameFile(file, view)) {
          pending = undefined;
          moveTo(bar === "last" ? ofFile(file).at(-1) : entry(file));
        }
      }

      if (
        pending?.bar === "comment" &&
        pending.file !== undefined &&
        sameFile(pending.file, view)
      ) {
        untilComment(pending.key, pending.file);
      }

      if (pending?.bar === "first" && isInto(pending, now)) {
        pending = undefined;
        moveTo(first());
      }

      return () => {
        if (showing === now) {
          showing = undefined;
        }
      };
    },
  };
}

// The panel's, which its sidebar and diff share.
export const KeyboardFocusContext = createContext(keyboardFocus());
