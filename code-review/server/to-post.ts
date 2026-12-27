import { isDeepStrictEqual } from "node:util";

import type { RpcInput } from "@getpaseo/plugin";

import type { postReviewRpc, Unpostable } from "../shared/posting";
import { bodyOf } from "../shared/review";
import { commentItem, messageItem, replyItem } from "./attempt-contents";
import { isPosted, isPostedWith } from "./attempts";
import type { Attempts, Postable, Started } from "./attempts";

export type Input = RpcInput<typeof postReviewRpc>;

// What of a review given is to be posted.
export interface ToPost extends Pick<Input, "comments" | "replies" | "message"> {
  // What the review says for its message, without whitespace at either end.
  said: string;
  // Why each of the others given isn't posted.
  left: Unpostable[];
}

// What of the review isn't posted yet, by the attempts to post it: with the message left out where it
// was posted with any of the others.
export function toPost({ comments, replies, message }: Input, attempts: Attempts): ToPost {
  const given = [...comments.map(({ comment }) => comment), ...replies];
  const own = isPostedWith(attempts, message, given) ? "" : message;

  return {
    comments: comments.filter(({ comment }) => !isPosted(attempts, comment)),
    replies: replies.filter((reply) => !isPosted(attempts, reply)),
    message: own,
    said: bodyOf(own) ?? "",
    left: given.flatMap((each) => (isPosted(attempts, each) ? ["posted"] : [])),
  };
}

export function saysNothing({ comments, replies, said }: ToPost): boolean {
  return comments.length === 0 && replies.length === 0 && said === "";
}

// Whether all of it pends as it was given, with the same message.
export function isPending(
  { kept: { review }, replies: { replies: pending } }: Postable,
  { comments, replies, message }: ToPost,
): boolean {
  return (
    review.message === message &&
    comments.every(({ comment }) =>
      review.comments.some((each) => isDeepStrictEqual(each, comment)),
    ) &&
    replies.every((reply) => pending.some((each) => isDeepStrictEqual(each, reply)))
  );
}

// What an attempt to post it keeps of it.
export function itemsOf({
  comments,
  replies,
  message,
  said,
}: ToPost): Pick<Started, "comments" | "replies" | "message"> {
  return {
    comments: comments.map(({ comment, place }) => commentItem(comment, place)),
    replies: replies.map(replyItem),
    message: messageItem(message, said),
  };
}
