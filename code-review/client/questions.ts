import type { Confirmation } from "./confirmation";
import type { ControlsStore } from "./controls";
import type { CommentKey } from "./focus-into";

// What asks before something that loses work is done: a button's first press arms it, and its second
// does it, as confirmation has it. The state has which button is armed, if any.
export interface Questions extends Pick<ControlsStore, "state" | "subscribe"> {
  ask: (button: string, run: () => void) => void;
  // Takes back the question an armed button asks, if one does, and says whether one did.
  cancel: () => boolean;
}

// Asks before running what's done at once, rather than what takes a while.
export function askWith({ press }: Pick<Confirmation, "press">): Questions["ask"] {
  return (button, run) => {
    press(button, true, async () => {
      run();
      await Promise.resolve();
    });
  };
}

// Where a comment's shown, with its own button that deletes it: under its line, or in the review's
// list.
type Shown = "line" | "list";

// What tells the button that deletes the comment, or the reply, where it's shown, apart from the
// panel's other buttons.
export function deleteButton(where: Shown, id: CommentKey): string {
  return `comment:${where}:${String(id)}`;
}
