import type { Cursor } from "./line-cursor";
import type { Point } from "./menu";

// Where the bar over a hunk's selected lines is asked to show from: where the pointer let go of the
// selection, or the line the keyboard selected up to, by its index among the hunk's lines.
type BarFrom = { point: Point } | { head: number };

// Asks a diff's hunks to show the bar over their selected lines, as the keyboard selecting them in
// a hunk's bar does, or the pointer letting go of a selection pressed elsewhere, to start a comment
// on them, as its key does there, or to take focus back into them, as once the comment's saved; and
// what hears each hunk asked, each time it is, until the returned function is called.
export interface BarRequests {
  show: (hunk: number, from: BarFrom) => void;
  subscribe: (hunk: number, listener: (from: BarFrom) => void) => () => void;
  comment: (hunk: number) => void;
  onComment: (hunk: number, listener: () => void) => () => void;
  // Selects the lines, with focus in the hunk's bar, or without any, moves focus to the bar.
  enter: (hunk: number, lines?: Cursor) => void;
  onEnter: (hunk: number, listener: (lines?: Cursor) => void) => () => void;
}

// Asks one thing of a diff's hunks, by the hunk's index, and has listeners hear each hunk asked.
function asking<Asked extends unknown[]>() {
  const listeners = new Map<number, Set<(...asked: Asked) => void>>();

  return {
    ask: (hunk: number, ...asked: Asked) => {
      for (const listener of listeners.get(hunk) ?? []) {
        listener(...asked);
      }
    },
    hear: (hunk: number, listener: (...asked: Asked) => void) => {
      const heard = listeners.get(hunk) ?? new Set();

      heard.add(listener);
      listeners.set(hunk, heard);

      return () => {
        heard.delete(listener);
      };
    },
  };
}

export function barRequests(): BarRequests {
  const bars = asking<[from: BarFrom]>();
  const comments = asking<[]>();
  const lines = asking<[lines?: Cursor]>();

  return {
    show: bars.ask,
    subscribe: bars.hear,
    comment: comments.ask,
    onComment: comments.hear,
    enter: lines.ask,
    onEnter: lines.hear,
  };
}
