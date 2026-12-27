import type { KeyboardFocus } from "./focus";
import type { CommentKey } from "./focus-into";
import type { OpenFile } from "./groups";
import { visitAfter, visitOf } from "./review-keys";
import type { Visitable, Visited } from "./review-keys";

type Focus = Pick<KeyboardFocus, "toComment">;

// What the review lists now that keys visit, and what opens a file.
interface Listed {
  listed: readonly Visitable[];
  onOpen: (file: OpenFile) => void;
}

// What moves focus through what the review lists, and what has one of them be the one last visited,
// from which it moves on.
export interface Visiting {
  // Moves focus to the one after the one last visited, 1, or before it, -1, and says whether there's
  // one.
  onStep: (by: 1 | -1) => boolean;
  onVisit: (key: CommentKey) => void;
}

// What moves focus through the comments, or the threads, the review lists, each in its file's diff,
// which it opens while that doesn't show.
export function visiting(focus: Focus, now: () => Listed): Visiting {
  let visited: Visited | undefined;

  return {
    onStep: (by) => {
      const { listed, onOpen } = now();
      const next = visitAfter(listed, visited, by);

      if (next === undefined) {
        return false;
      }

      visited = next;
      focus.toComment(next.key, next.file, () => {
        onOpen(next.file);
      });

      return true;
    },
    onVisit: (key) => {
      visited = visitOf(now().listed, key);
    },
  };
}

// A comment or thread the view's been asked to show, as a new request each time it's asked.
export interface Revealing {
  key: CommentKey;
}

// How many milliseconds one shown stands out for.
const revealedFor = 3000;

// What shows a comment or a thread the review lists in the file whose diff has its lines, which it
// opens, and moves focus to once the review closes, which has focus until then: it stands out for a
// moment, as `onRevealing` is told.
export function revealer(
  focus: Focus,
  onRevealing: (revealing?: Revealing) => void,
): (key: CommentKey, file: OpenFile, open: (file: OpenFile) => void) => void {
  let last: Revealing | undefined;

  return (key, file, open) => {
    const asked = { key };

    last = asked;
    open(file);
    onRevealing(asked);
    setTimeout(() => {
      focus.toComment(key, file, () => {}, true);
    }, 0);
    setTimeout(() => {
      if (last === asked) {
        onRevealing();
      }
    }, revealedFor);
  };
}
