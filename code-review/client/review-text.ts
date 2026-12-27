import type { Reply } from "../shared/replies";
import type { ReviewComment, SentReview } from "./comments";
import type { WrittenNowhere } from "./placing";

// What's pending: comments, and replies to the pull request's threads.
export interface PendingContents {
  comments: readonly ReviewComment[];
  replies: readonly Reply[];
}

// How many comments and replies are pending.
export function pendingCount({ comments, replies }: PendingContents): number {
  return comments.length + replies.length;
}

// That many of something, by what one and several are called: nothing of none.
function counted(count: number, one: string, several: string): string[] {
  return count === 0 ? [] : [`${count} ${count === 1 ? one : several}`];
}

// What's said of that many comments and replies pending, as on a workspace's row in Paseo's sidebar.
export function pendingSaid(comments: number, replies: number): string {
  return [
    ...counted(comments, "comment", "comments"),
    ...counted(replies, "reply", "replies"),
  ].join(" and ");
}

// What the button that opens the review says: how many are pending, if any is.
export function reviewLabel(pending: number): string {
  return pending === 0 ? "Review" : `Review (${pending})`;
}

// What the review's headed with: the same.
export function reviewTitle(pending: number): string {
  return pending === 0 ? "REVIEW" : `REVIEW · ${pending} PENDING`;
}

// What the bar says of the pull request's threads: how many are unresolved, or nothing where none
// is.
export function unresolvedLabel(unresolved: number): string | undefined {
  return unresolved === 0 ? undefined : `${unresolved} unresolved`;
}

// Whether there's a review to open: something pending, or a pull request that can be reviewed.
export function isReviewing({
  reviewable,
  ...pending
}: PendingContents & Pick<BarContents, "reviewable">): boolean {
  return pendingCount(pending) > 0 || reviewable;
}

// What the bar under the diff has: what's pending, whether the branch has a pull request that
// can be reviewed, the review last sent, while it can be restored, and what's being written under a
// line while it shows under none, if anything.
export interface BarContents extends PendingContents {
  reviewable: boolean;
  restorable: SentReview | undefined;
  writtenNowhere: WrittenNowhere | undefined;
}

// Whether the bar under the diff has anything: while there's a review to open, or a review sent can
// be restored, or what's being written under a line shows under none.
export function barShows({ restorable, writtenNowhere, ...review }: BarContents): boolean {
  return isReviewing(review) || restorable !== undefined || writtenNowhere !== undefined;
}

// What the bar says while what's being written under a line shows under none, and what the button
// beside it that leaves it, as Cancel does, says: a new comment is discarded, and an edit of one
// saved is, the comment staying pending as it was saved.
const nowhereSaid: Record<WrittenNowhere, { note: string; discard: string }> = {
  comment: {
    note: "The comment being written is no longer in its diffs",
    discard: "Discard comment",
  },
  edit: { note: "The comment being edited is no longer in its diffs", discard: "Discard edit" },
  reply: { note: "The reply being written is no longer in its diffs", discard: "Discard reply" },
  replyEdit: { note: "The reply being edited is no longer in its diffs", discard: "Discard edit" },
};

export function writtenNowhereSaid(written: WrittenNowhere): { note: string; discard: string } {
  return nowhereSaid[written];
}

// What a text box a comment or a reply is written in says: what it's called, what it shows while it's
// empty, and what its buttons that leave it and save it are called, and the second one says.
export interface EditorSaid {
  label: string;
  placeholder: string;
  cancel: string;
  save: string;
  button: string;
}

export const editorSaid: Record<"comment" | "reply", EditorSaid> = {
  comment: {
    label: "Review comment",
    placeholder: "Leave a comment",
    cancel: "Cancel review comment",
    save: "Save review comment",
    button: "Comment",
  },
  reply: {
    label: "Reply",
    placeholder: "Leave a reply",
    cancel: "Cancel reply",
    save: "Save reply",
    button: "Reply",
  },
};

// What the button that sends feedback says, and while it's being sent, or posted to the pull request.
export function sendLabel({
  sending,
  isPosting,
}: {
  sending: boolean;
  isPosting: boolean;
}): string {
  if (isPosting) {
    return "Posting review";
  }

  return sending ? "Sending feedback" : "Send feedback";
}

// What the button that discards the review says, or asks once it's pressed: where replies are pending,
// with how many of each it deletes, as those show under the pull request's threads rather than among
// the comments.
export function discardLabel(armed: boolean, { comments, replies }: PendingContents): string {
  if (!armed) {
    return "Discard review";
  }

  return replies.length === 0
    ? "Confirm discard?"
    : `Confirm: discard ${pendingSaid(comments.length, replies.length)}?`;
}

// Whether there's anything to discard of the review: something pending, or a message typed.
export function isDiscardable(pending: PendingContents, message: string): boolean {
  return pendingCount(pending) > 0 || message !== "";
}
