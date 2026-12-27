import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import type { PullPlace } from "../shared/posting";
import type { Reply } from "../shared/replies";
import type { ReviewComment } from "../shared/review";
import type { ViewerReview } from "./github-reviews";
import { attemptOf } from "./review-marker";
import { versionOf } from "./version";

// Something that's posted: a hash of what the workspace keeps of it, by which it's known to still be as
// it was, and one of what GitHub gives of it. Hashes are all it takes, and Paseo sends each client all
// that a workspace keeps.
export const item = z.object({ kept: z.string(), sent: z.string() });

type Item = z.infer<typeof item>;

// What an attempt to post a review posts, or of that, what was posted.
export interface Contents {
  comments: readonly Item[];
  replies: readonly Item[];
  // None where it wasn't posted.
  message: Item | null;
}

export function hashOf(value: ReviewComment | Reply | string | readonly unknown[]): string {
  return versionOf(JSON.stringify(value));
}

// The text with its control characters as gh prints them, `^[` for an escape, so that it's the same
// whether or not it's come through gh, and whichever of them that prints so.
function printed(text: string): string {
  return text.replaceAll(/\p{Cc}/gu, (character) => {
    const [code = 0] = Buffer.from(character, "utf16le");

    return `^${String.fromCodePoint((code % 32) + 64)}`;
  });
}

function sentThread(path: string, line: number | null, start: number | null, body: string): string {
  return hashOf([path, line, start, printed(body)]);
}

function sentText(body: string): string {
  return hashOf(printed(body));
}

export function commentItem(comment: ReviewComment, { path, line, start }: PullPlace): Item {
  return { kept: hashOf(comment), sent: sentThread(path, line, start?.line ?? null, comment.body) };
}

export function replyItem(reply: Reply): Item {
  return { kept: hashOf(reply), sent: sentText(reply.body) };
}

// The message, and what the review says for it.
export function messageItem(message: string, said: string): Item {
  return { kept: hashOf(message), sent: sentText(said) };
}

// What GitHub has in a review: its threads, and its replies to others'.
interface Said {
  threads: string[];
  replies: string[];
}

function saidIn({ comments }: ViewerReview): Said {
  return {
    threads: comments
      .filter(({ replyTo }) => replyTo === null)
      .map(({ path, line, start, body }) => sentThread(path, line, start, body)),
    replies: comments.filter(({ replyTo }) => replyTo !== null).map(({ body }) => sentText(body)),
  };
}

function sentOf(items: readonly Item[]): string[] {
  return items.map(({ sent }) => sent);
}

function isSame(one: readonly string[], other: readonly string[]): boolean {
  return isDeepStrictEqual(one.toSorted(), other.toSorted());
}

function isWithin(some: readonly string[], all: readonly string[]): boolean {
  return some.every((each) => all.includes(each));
}

// Whether the pending review has nothing but what the attempt was to put in it, so that nothing else is
// lost with it, as a comment its author wrote in it on GitHub's own page.
export function hasNothingElse(
  review: ViewerReview,
  id: string,
  { comments, replies }: Contents,
): boolean {
  const said = saidIn(review);

  return (
    attemptOf(review.body) === id &&
    isWithin(said.threads, sentOf(comments)) &&
    isWithin(said.replies, sentOf(replies))
  );
}

// Whether the review pends with all that the attempt posts, and nothing else.
export function isReady(
  review: ViewerReview,
  id: string,
  { comments, replies }: Contents,
): boolean {
  const said = saidIn(review);

  return (
    review.state === "PENDING" &&
    attemptOf(review.body) === id &&
    isSame(said.threads, sentOf(comments)) &&
    isSame(said.replies, sentOf(replies))
  );
}

// Whether the review has any thread the attempt was to start.
function hasThreadOf(review: ViewerReview, { comments }: Contents): boolean {
  const { threads } = saidIn(review);

  return comments.some(({ sent }) => threads.includes(sent));
}

// The review of the viewer's that an attempt made, where that stopped before it knew which: the one
// with its mark, or, as whoever comes upon it on GitHub's own page and submits it there can take that
// out, and some of its comments, one posted since on the same commit that has any of its threads. So
// one without comments isn't known where it's lost its mark, but nothing of the attempt's was posted
// with it then, as replies are only added to a review that's known.
export function reviewMadeBy(
  reviews: readonly ViewerReview[],
  id: string,
  attempt: Contents & { commit: string; last: string | null },
): ViewerReview | undefined {
  const last = reviews.findIndex((review) => review.id === attempt.last);
  const since = reviews.slice(last + 1);

  return (
    since.find((review) => attemptOf(review.body) === id) ??
    since.find(
      (review) =>
        review.state !== "PENDING" &&
        review.commit === attempt.commit &&
        hasThreadOf(review, attempt),
    )
  );
}

// What of an attempt was posted with the review, which can have been changed on GitHub's own page.
export function postedIn(
  review: ViewerReview,
  { comments, replies, message }: Contents & { message: Item },
): Contents {
  const said = saidIn(review);

  return {
    comments: comments.filter(({ sent }) => said.threads.includes(sent)),
    replies: replies.filter(({ sent }) => said.replies.includes(sent)),
    message: message.sent === sentText(review.body) ? message : null,
  };
}
