import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { LastReviewed, Told } from "../shared/kept-review";
import { changedBy, noReview, reviewChange } from "../shared/review";
import type { Mark, Review, ReviewChange, ReviewComment, reviewChangeRpc } from "../shared/review";
import type { LeftWrites } from "./left-writes";
import { newWriter, writing } from "./writing";
import type { Changing, Writing } from "./writing";

// The review as a view shows it, with what changes it.
export interface ReviewState {
  comments: readonly ReviewComment[];
  message: string;
  // The worktree as the last review was sent of it, or that there's none, once it's known.
  reviewed: LastReviewed | undefined;
  // The files marked as reviewed.
  marks: readonly Mark[];
  onChange: (...changes: ReviewChange[]) => void;
}

// A view's review of the workspace, as the plugin's server has the workspace keep it, whose comments
// and marks are each the same until they change, so that what shows them isn't rendered again as the
// message is typed.
export interface Reviewing extends Omit<Writing<Review, ReviewChange>, "told"> {
  told: (told?: Told) => void;
}

// Those shown, where the next are the same.
function unlessChanged<Listed>(next: Listed[], shown: Listed[]): Listed[] {
  return JSON.stringify(next) === JSON.stringify(shown) ? shown : next;
}

// Whether the change is of the message as it's typed.
function isTyped(change: ReviewChange): boolean {
  return change.kind === "message" && change.said === undefined;
}

// How a review's changed. A message typed takes the place of those typed before that haven't been sent
// yet. One that reaches the server long after it was typed, as a view left it, is only while the
// message is still what it was before, and never takes the place of one typed since, as on another
// client.
const changingReview: Changing<Review, ReviewChange> = {
  none: noReview,
  changedBy,
  read: (change) => reviewChange.parse(change),
  shownNext: (next, shown) => ({
    ...next,
    comments: unlessChanged(next.comments, shown.comments),
    marks: unlessChanged(next.marks, shown.marks),
  }),
  joined: (unsent, made) => [
    ...unsent.filter((change) => change.kind !== "message" || !made.some(isTyped)),
    ...made,
  ],
  leaving: (change, { message }) =>
    change.kind === "message" ? { said: message, ...change } : change,
};

// What a view sends its writes to the plugin's server with, and hears that a change couldn't be
// kept with.
export interface Sending {
  change: (input: RpcInput<typeof reviewChangeRpc>) => Promise<RpcOutput<typeof reviewChangeRpc>>;
  failed: () => void;
}

// A view's review of the workspace, of a writer of its own, sending its
// writes, and hearing those that couldn't be kept, with the latest of what does each, and leaving
// writes to the workspace's next view as `left` keeps them.
export function reviewingThrough(
  workspace: string,
  latest: { readonly current: Sending },
  left: LeftWrites<ReviewChange>,
): Reviewing {
  const review = writing(changingReview, {
    writer: newWriter(),
    send: async (sent) => {
      await latest.current.change({ workspace, ...sent });
    },
    failed: () => {
      latest.current.failed();
    },
    left,
  });

  return {
    ...review,
    told: (told) => {
      review.told(told === undefined ? undefined : { taken: told.taken, value: told.review });
    },
  };
}
