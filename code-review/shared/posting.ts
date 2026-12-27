import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

import { hash } from "./comparison";
import { hideWhitespace } from "./diff";
import { gitHubFailure, pullSide } from "./github";
import { pullRequest } from "./pull-request";
import { reply } from "./replies";
import { mergeBase, reviewComment } from "./review";

const lineNumber = z.int().positive();

// Where a comment goes on the pull request, by the path that has the file at.
const place = z.object({
  path: z.string(),
  side: pullSide,
  line: lineNumber,
  // The first of its lines, where it's on several.
  start: z.object({ line: lineNumber, side: pullSide }).exactOptional(),
});

export type PullPlace = z.infer<typeof place>;

// Why a comment can't be posted: neither of its file's diffs has its line now, or they can't be read,
// its line isn't committed, or isn't pushed, the pull request has changed it since, the pull request's
// base doesn't have it, the pull request's diff doesn't show it, or it's posted already.
export const unpostable = z.enum([
  "gone",
  "unread",
  "uncommitted",
  "unpushed",
  "changed",
  "notInBase",
  "outside",
  "posted",
]);

export type Unpostable = z.infer<typeof unpostable>;

const commentPlace = z.discriminatedUnion("kind", [
  // Where it goes, and whether that's all of its lines, rather than only the last of them.
  z.object({ kind: z.literal("postable"), place, isWhole: z.boolean() }),
  z.object({ kind: z.literal("not"), why: unpostable }),
]);

export type CommentPlace = z.infer<typeof commentPlace>;

const reviewed = {
  directory: z.string(),
  // The pull request's commits, as its threads were read with.
  head: hash,
  base: hash,
  // Where the review has the branch leave its base: none where it has no base.
  reviewBase: mergeBase.nullable(),
  hideWhitespace,
};

// Where each of the comments goes on the pull request, or why it can't, by git alone. None while the
// pull request's commits aren't here.
export const commentPlacesRpc = defineRpc({
  name: "review.places",
  input: z.object({ ...reviewed, comments: z.array(reviewComment).readonly() }),
  // By the comment's id.
  output: z.object({ places: z.array(z.tuple([z.int(), commentPlace])).nullable() }),
});

export const verdict = z.enum(["COMMENT", "APPROVE", "REQUEST_CHANGES"]);

export type Verdict = z.infer<typeof verdict>;

// What came of posting a review.
const posting = z.discriminatedUnion("kind", [
  // Posted, with its page. What was posted no longer pends once this is answered.
  z.object({
    kind: z.literal("posted"),
    url: z.string(),
    comments: z.int(),
    replies: z.int(),
    // Why each of the others given wasn't.
    left: z.array(unpostable),
  }),
  // Nothing was, and why:
  z.object({
    kind: z.literal("stopped"),
    why: z.enum([
      // the viewer has a review pending on GitHub, which Better Diff didn't make here,
      "pending",
      // another client, or copy of Better Diff, is posting it,
      "elsewhere",
      // the pull request's commits aren't here, and couldn't be fetched,
      "missing",
      // what's posted would no longer be what the view showed, as once someone's pushed,
      "changed",
      // whether it was posted, or an earlier try was, can't be told yet, as where GitHub stopped
      // answering, or gh was signed out, in between,
      "unsettled",
      // or GitHub refuses to be posted to so fast.
      "tooFast",
    ]),
    url: z.string().nullable(),
  }),
  // GitHub couldn't be asked, or refused, and certainly nothing was posted.
  ...gitHubFailure.options,
]);

export type Posting = z.infer<typeof posting>;

// Posts the comments, at the places the view showed they go, and the replies, as one review, once,
// however often it's asked to, and has them no longer pend.
export const postReviewRpc = defineRpc({
  name: "review.post",
  input: z.object({
    ...reviewed,
    workspace: z.string(),
    pullRequest,
    comments: z.array(z.object({ comment: reviewComment, place })).readonly(),
    replies: z.array(reply).readonly(),
    message: z.string(),
    verdict,
  }),
  output: posting,
});

// Settles what posting reviews from the workspace left where it stopped in between: has what was
// posted no longer pend, and deletes what wasn't from GitHub. Answers whether there's nothing left.
export const settlePostingRpc = defineRpc({
  name: "review.settle",
  input: z.object({ workspace: z.string(), pullRequest }),
  output: z.object({ isSettled: z.boolean() }),
});
