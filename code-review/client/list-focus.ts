import type { CommentKey } from "./focus-into";
import type { CommandIn } from "./keymap";

// What keys move focus to.
interface Focusable {
  focus: () => void;
}

// Where focus is in the review: its message, a comment, thread or reply it lists, or what shows the
// threads that are resolved.
export type ListPlace = "message" | "resolved" | CommentKey;

// Where keys move focus to in the review: its message, and what it lists, as they're added until the
// functions adding them return are called.
export interface ListFocus {
  add: (place: ListPlace, item: Focusable) => () => void;
  // Moves focus to the place, if it shows.
  to: (place: ListPlace) => void;
  // Moves focus to the place once it shows again, as to a comment once an edit of it ends.
  backTo: (place: ListPlace) => void;
}

export function listFocus(): ListFocus {
  const items = new Map<ListPlace, Focusable>();
  let pending: ListPlace | undefined;

  return {
    add: (place, item) => {
      items.set(place, item);

      if (pending === place) {
        pending = undefined;
        item.focus();
      }

      return () => {
        if (items.get(place) === item) {
          items.delete(place);
        }
      };
    },
    to: (place) => {
      items.get(place)?.focus();
    },
    backTo: (place) => {
      pending = place;
    },
  };
}

// Where focus moves as what's at the place goes from the review, as a comment does once it's deleted,
// which has those places after its message, in their order: to the one that takes its place, or once
// it was the last, the one before it, or without any other, the message.
export function afterDeleted(order: readonly ListPlace[], place: ListPlace): ListPlace {
  const at = order.indexOf(place);

  return order[at + 1] ?? order[at - 1] ?? "message";
}

// Where a comment, a reply or a thread is in the review, which keys move focus through.
export interface ItemMoves {
  place: ListPlace;
  // The places in the review after its message, in its order.
  order: readonly ListPlace[];
  focus: Pick<ListFocus, "to">;
}

// Moves focus to the place in the review after the one given, 1, or before it, -1, of those after its
// message, in their order: from the first back to the message, and from the last nowhere.
export function moveIn({ place, order, focus }: ItemMoves, by: 1 | -1): void {
  const at = order.indexOf(place);

  focus.to(by === 1 ? (order[at + 1] ?? place) : (order[at - 1] ?? "message"));
}

// What keys do with focus on a comment the review lists, or on a reply it does.
export interface ItemKeys extends ItemMoves {
  // Shows it in its diff, where one can.
  onShow: (() => void) | undefined;
  onEdit: () => void;
  // Deletes it, once confirmed.
  onDelete: () => void;
  // Discards the review, once confirmed.
  onDiscard: () => void;
}

const itemCommands: Record<CommandIn<"reviewItem">, (keys: ItemKeys) => void> = {
  down: (keys) => {
    moveIn(keys, 1);
  },
  up: (keys) => {
    moveIn(keys, -1);
  },
  show: ({ onShow }) => {
    onShow?.();
  },
  edit: ({ onEdit }) => {
    onEdit();
  },
  delete: ({ onDelete }) => {
    onDelete();
  },
  discardReview: ({ onDiscard }) => {
    onDiscard();
  },
};

// Does what the command does with focus on a comment the review lists, or on one of its buttons,
// which Enter presses, and says whether it did anything.
export function itemCommand(
  command: CommandIn<"reviewItem">,
  own: boolean,
  keys: ItemKeys,
): boolean {
  if (command === "edit" && !own) {
    return false;
  }

  itemCommands[command](keys);

  return true;
}
