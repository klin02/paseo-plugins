import type { RpcInput } from "@getpaseo/plugin";

import type { CommentPlace, postReviewRpc, Posting, Unpostable, Verdict } from "../shared/posting";
import type { ThreadsRead } from "../shared/pull-threads";
import type { Reply } from "../shared/replies";
import { bodyOf } from "../shared/review";
import type { ReviewComment } from "./comments";

type PostInput = RpcInput<typeof postReviewRpc>;

// Where each comment pending goes on the pull request, by its id, or null while the pull request's
// commits aren't here.
export type CommentPlaces = ReadonlyMap<number, CommentPlace> | null;

// What of a review can be posted to a pull request, each comment with where it goes, and why each of
// the other comments can't be.
export interface PostableReview extends Pick<PostInput, "message"> {
  comments: PostInput["comments"];
  replies: readonly Reply[];
  left: readonly Unpostable[];
}

// What's pending: the comments, the replies, and the message they're to go with.
export interface Pending {
  comments: readonly ReviewComment[];
  replies: readonly Reply[];
  message: string;
}

// What of what's pending can be posted to the pull request with the page, by where its comments go: a
// reply is to a thread of one pull request, and stays pending while the branch has another.
export function postableOf(
  { comments, replies, message }: Pending,
  places: ReadonlyMap<number, CommentPlace>,
  url: string,
): PostableReview {
  const placed = comments.map((comment) => ({ comment, at: places.get(comment.id) }));

  return {
    comments: placed.flatMap(({ comment, at }) =>
      at?.kind === "postable" ? [{ comment, place: at.place }] : [],
    ),
    replies: replies.filter(({ pullRequest }) => pullRequest === url),
    message,
    left: placed.flatMap(({ at = { kind: "not", why: "unread" } }) =>
      at.kind === "not" ? [at.why] : [],
    ),
  };
}

// Whether the review has nothing to post: no comment that can be, no reply, and no message.
function isEmpty({ comments, replies, message }: PostableReview): boolean {
  return comments.length === 0 && replies.length === 0 && bodyOf(message) === undefined;
}

// Why a verdict can't be chosen: as the pull request is the viewer's own, or there's nothing to post.
export type Refusal = "own" | "nothing";

// Why the review can't be posted with the verdict, if it can't: GitHub lets nobody approve a pull
// request of their own, nor request changes to it, and only an approval says anything by itself.
export function refusalOf(
  verdict: Verdict,
  review: PostableReview,
  { isOwn }: Pick<ThreadsRead, "isOwn">,
): Refusal | undefined {
  if (isOwn && verdict !== "COMMENT") {
    return "own";
  }

  return verdict !== "APPROVE" && isEmpty(review) ? "nothing" : undefined;
}

// What tells the menu's item that posts the review with the verdict apart from the panel's other
// buttons, by all that it posts, and who as, so that what's confirmed is what was asked: once any of
// it changes, it asks again.
export function postButton(verdict: Verdict, review: PostableReview, viewer: string): string {
  return `review:post:${JSON.stringify([verdict, viewer, review])}`;
}

// What came of asking for the review to be posted: an answer, or that none came, as where the host
// can't be reached any more, so that it may have been posted, or be yet, and why.
export type Outcome = Posting | { kind: "lost"; reason: string };

export async function outcomeOf(post: () => Promise<Posting>): Promise<Outcome> {
  try {
    return await post();
  } catch (error) {
    return { kind: "lost", reason: error instanceof Error ? error.message : String(error) };
  }
}

// Whether the review may have been posted though nothing says so, until which is found out.
export function isUnsettled(outcome: Outcome): boolean {
  return outcome.kind === "stopped" ? outcome.why === "unsettled" : outcome.kind === "lost";
}

// Whether all of the review was posted, so that nothing's left to look over.
export function isAllPosted(outcome: Outcome, { left }: PostableReview): boolean {
  return outcome.kind === "posted" && outcome.left.length === 0 && left.length === 0;
}
