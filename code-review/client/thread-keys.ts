import type { CommandIn } from "./keymap";
import { moveIn } from "./list-focus";
import type { ItemMoves } from "./list-focus";

// What keys do with focus on a thread of the pull request, wherever it shows.
interface OnThread {
  canReply: boolean;
  canResolve: boolean;
  onReply: () => void;
  // Resolves it, or unresolves it.
  onResolve: () => void;
  // Opens it on GitHub.
  onGitHub: () => void;
}

const onThread: Record<"reply" | "resolve" | "onGitHub", (keys: OnThread) => void> = {
  reply: ({ canReply, onReply }) => {
    if (canReply) {
      onReply();
    }
  },
  resolve: ({ canResolve, onResolve }) => {
    if (canResolve) {
      onResolve();
    }
  },
  onGitHub: ({ onGitHub }) => {
    onGitHub();
  },
};

// What they do with focus on one under its line.
export interface ThreadKeys extends OnThread {
  isResolved: boolean;
  // Whether it's folded, as only a resolved one is.
  isFolded: boolean;
  // Moves focus to the unresolved thread after it, 1, or before it, -1.
  onStep: (by: 1 | -1) => boolean;
  // Moves focus back to the lines it's on, selected.
  onLines: () => void;
  onFold: (isFolded: boolean) => void;
}

const threadCommands: Record<CommandIn<"thread">, (keys: ThreadKeys) => void> = {
  ...onThread,
  nextThread: ({ onStep }) => {
    onStep(1);
  },
  previousThread: ({ onStep }) => {
    onStep(-1);
  },
  toLines: ({ onLines }) => {
    onLines();
  },
  unfold: ({ isFolded, onFold }) => {
    if (isFolded) {
      onFold(false);
    }
  },
  fold: ({ isResolved, isFolded, onFold, onLines }) => {
    if (isResolved && !isFolded) {
      onFold(true);
    } else {
      onLines();
    }
  },
};

// Does what the command does with focus on the thread itself, or on one of its buttons, which Enter
// presses, and says whether it's the thread's to do.
export function threadCommand(
  command: CommandIn<"thread">,
  own: boolean,
  keys: ThreadKeys,
): boolean {
  if (command === "reply" && !own) {
    return false;
  }

  threadCommands[command](keys);

  return true;
}

// What they do with focus on one the review lists.
export interface ThreadItemKeys extends OnThread, ItemMoves {
  // Shows it in its diff, where one can.
  onShow: (() => void) | undefined;
}

const threadItemCommands: Record<CommandIn<"threadItem">, (keys: ThreadItemKeys) => void> = {
  ...onThread,
  down: (keys) => {
    moveIn(keys, 1);
  },
  up: (keys) => {
    moveIn(keys, -1);
  },
  show: ({ onShow }) => {
    onShow?.();
  },
};

// The same, of a thread the review lists.
export function threadItemCommand(
  command: CommandIn<"threadItem">,
  own: boolean,
  keys: ThreadItemKeys,
): boolean {
  if (command === "reply" && !own) {
    return false;
  }

  threadItemCommands[command](keys);

  return true;
}

// What they do with focus on what shows the resolved threads there, which Enter presses.
export function resolvedCommand(
  command: CommandIn<"threadItem">,
  keys: ItemMoves & { onShow: () => void },
): boolean {
  if (command === "down" || command === "up") {
    moveIn(keys, command === "down" ? 1 : -1);

    return true;
  }

  if (command === "show") {
    keys.onShow();
  }

  return command === "show";
}
