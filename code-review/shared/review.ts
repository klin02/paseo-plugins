import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

import { hash } from "./comparison";

const side = z.enum(["old", "new"]);

// What tells a line apart from the others of its version, as a comment on it was started: its text,
// and those of up to three lines before it and after it there, as far as the part of the diff it was
// started in had them. The comment's placed on its line by it as the file changes.
const anchor = z.object({
  text: z.string(),
  before: z.array(z.string()),
  after: z.array(z.string()),
});

export type Anchor = z.infer<typeof anchor>;

// The version of a file where a branch left its base, their merge base: by the base's full name, as
// `refs/remotes/origin/main`, which a comment on one of its lines follows, as the branch leaves the
// base elsewhere, as by a rebase, and by its commit as the comment was started.
export const mergeBase = z.object({ ref: z.string(), commit: hash });

export type MergeBase = z.infer<typeof mergeBase>;

// A line of a file, by its number in the version it's in, as the review the agent reads numbers it:
// of the file's uncommitted changes, HEAD, on the old side, or the worktree, on the new one, and
// with a merge base, that, on the old side of the branch's changes. And what tells it apart there. A
// line several have is in each. None of them stages nor unstages, so the line stays the same as the
// file's hunks are staged and unstaged, and shows in whichever of the file's diffs has it. A line
// kept from before comments had anchors stays at its number.
const lineOnSide = {
  side,
  line: z.int().positive(),
  base: mergeBase.exactOptional(),
  anchor: anchor.exactOptional(),
};

// A comment's lines: the line it's on, which it shows under, and for a comment on several lines, as
// GitHub's start line and side, the first of them, which can be on the other side from the last
// inline, as a removed line before an added one is.
export const commentTarget = z.object({
  path: z.string(),
  ...lineOnSide,
  start: z.object(lineOnSide).exactOptional(),
});

export type CommentTarget = z.infer<typeof commentTarget>;

const commentId = z.int().positive();

// A review comment that's pending: kept until it's sent to an agent, and edited or deleted until
// then. Its id tells it apart from the others pending.
export const reviewComment = commentTarget.extend({ id: commentId, body: z.string() });

export type ReviewComment = z.infer<typeof reviewComment>;

// The worktree as it was when a review of it was sent: the tree worktree.keep kept it as, and when
// that was, in milliseconds since 1970.
const reviewedWorktree = z.object({ tree: hash, sent: z.int() });

export type ReviewedWorktree = z.infer<typeof reviewedWorktree>;

// A file marked as reviewed, as it was then: its path, and its version there, as git has it, by its
// mode and its blob, or that there was no file. The version is the one the diff it was marked in
// went to, so whichever diffs go to that version show the file as marked, whatever's been staged,
// committed, amended or rebased since. With the worktree last reviewed as it was marked, if one was
// kept, by its tree, beside which the file's content is kept too, for what's changed since to be
// read from.
const mark = z.object({ path: z.string(), version: z.string(), kept: hash.exactOptional() });

export type Mark = z.infer<typeof mark>;

export const marks = z.array(mark);

// How many marks a workspace keeps, the latest.
const marksKept = 500;

// The review comments pending on a workspace, in the order of their ids, which is the order they
// were made in, and the message they're to be sent with, and the worktree as the last review was
// sent of it: none before the first, or where it couldn't be kept. And the files marked as reviewed,
// the latest last: none in what a workspace kept before files could be marked.
export const review = z.object({
  comments: z.array(reviewComment),
  message: z.string(),
  reviewed: reviewedWorktree.exactOptional(),
  marks: marks.default([]),
});

export type Review = z.infer<typeof review>;

// The review of a workspace that has none.
export const noReview: Review = { comments: [], message: "", marks: [] };

// What a comment written as the text says, without whitespace at either end, or undefined if it
// says nothing, which isn't kept.
export function bodyOf(text: string): string | undefined {
  const body = text.trim();

  return body === "" ? undefined : body;
}

// A change of a workspace's review, as one of its views makes it. Each says what it changes, rather
// than what the whole review becomes, so that two views' changes at once both stand.
export const reviewChange = z.discriminatedUnion("kind", [
  // A comment made: pending after those made before it, unless one already has its id.
  z.object({ kind: z.literal("add"), comment: reviewComment }),
  // What a comment edited says, but where the edit says what the comment said as it started, only
  // while it still does: not once another view has edited or deleted it.
  z.object({
    kind: z.literal("edit"),
    id: commentId,
    body: z.string(),
    said: z.string().exactOptional(),
  }),
  z.object({ kind: z.literal("delete"), id: commentId }),
  // Comments sent to an agent, which no longer pend, but for those changed since, and the worktree
  // as they were sent of it, which takes the place of the one the review before was sent of, and
  // where it couldn't be kept, leaves none.
  z.object({
    kind: z.literal("sent"),
    comments: z.array(reviewComment),
    reviewed: reviewedWorktree.exactOptional(),
  }),
  // The message as it's typed, or where the change says what it said, only while it still does.
  z.object({
    kind: z.literal("message"),
    text: z.string(),
    said: z.string().exactOptional(),
  }),
  // A review restored, as one sent: its comments pending again, after those
  // pending, but for those that say what one pending already says on the same lines, and its
  // message, while the review's says nothing.
  z.object({ kind: z.literal("restore"), comments: z.array(reviewComment), message: z.string() }),
  // Files marked as reviewed, as they are, and those at the paths unmarked, however they were.
  z.object({ kind: z.literal("mark"), marks }),
  z.object({ kind: z.literal("unmark"), paths: z.array(z.string()) }),
]);

export type ReviewChange = z.infer<typeof reviewChange>;

function byId(comment: ReviewComment, other: ReviewComment): number {
  return comment.id - other.id;
}

// The comments but the one with the id.
function without(comments: readonly ReviewComment[], id: number): ReviewComment[] {
  return comments.filter((comment) => comment.id !== id);
}

// The comments still pending once those sent are: all but those still as they were sent. One
// edited while it was sent stays, as what it says now wasn't, and so does one made then, though it
// has the id of one deleted then, unless it says the same of the same lines.
function unsent(
  comments: readonly ReviewComment[],
  sent: readonly ReviewComment[],
): ReviewComment[] {
  const asSent = new Set(sent.map((comment) => JSON.stringify(comment)));

  return comments.filter((comment) => !asSent.has(JSON.stringify(comment)));
}

// What tells a comment from those that say something else, or are on other lines, whatever its id.
function said(comment: ReviewComment): string {
  return JSON.stringify({ ...comment, id: 0 });
}

// The comments with those restored after them, but for those whose ids they have, or that say what
// one of them says on the same lines.
function restored(
  comments: readonly ReviewComment[],
  more: readonly ReviewComment[],
): ReviewComment[] {
  const ids = new Set(comments.map(({ id }) => id));
  const says = new Set(comments.map(said));

  return [
    ...comments,
    ...more.filter((comment) => !ids.has(comment.id) && !says.has(said(comment))),
  ].toSorted(byId);
}

function edited(
  comments: readonly ReviewComment[],
  { id, body, said: before }: Extract<ReviewChange, { kind: "edit" }>,
): ReviewComment[] {
  return comments.map((comment) =>
    comment.id === id && (before === undefined || comment.body === before)
      ? { ...comment, body }
      : comment,
  );
}

// The comments with the one made after them, in the order of their ids, unless one has its id.
function added(comments: readonly ReviewComment[], comment: ReviewComment): ReviewComment[] {
  return comments.some(({ id }) => id === comment.id)
    ? [...comments]
    : [...comments, comment].toSorted(byId);
}

// The review once the comments are sent, of the worktree as it was then, if it was kept. The files
// marked stay so, but what's changed since then is read from the worktree reviewed, rather than from
// how any was marked before.
function sentFrom(
  { comments, message, marks: marked }: Review,
  { comments: sent, reviewed }: Extract<ReviewChange, { kind: "sent" }>,
): Review {
  const left = {
    comments: unsent(comments, sent),
    message,
    marks: marked.map(({ path, version }) => ({ path, version })),
  };

  return reviewed === undefined ? left : { ...left, reviewed };
}

// The marks with those made after them, each file's of a version once, as many as a workspace keeps.
function markedAlso(before: readonly Mark[], made: readonly Mark[]): Mark[] {
  const again = new Set(made.map(({ path, version }) => JSON.stringify([path, version])));

  return [
    ...before.filter(({ path, version }) => !again.has(JSON.stringify([path, version]))),
    ...made,
  ].slice(-marksKept);
}

// The review once files are marked, or unmarked.
function remarked(
  current: Review,
  change: Extract<ReviewChange, { kind: "mark" | "unmark" }>,
): Review {
  return {
    ...current,
    marks:
      change.kind === "mark"
        ? markedAlso(current.marks, change.marks)
        : current.marks.filter(({ path }) => !change.paths.includes(path)),
  };
}

// The review once the change is made.
function changed(current: Review, change: ReviewChange): Review {
  const { comments, message } = current;

  if (change.kind === "add") {
    return { ...current, comments: added(comments, change.comment) };
  }

  if (change.kind === "edit") {
    return { ...current, comments: edited(comments, change) };
  }

  if (change.kind === "delete") {
    return { ...current, comments: without(comments, change.id) };
  }

  if (change.kind === "sent") {
    return sentFrom(current, change);
  }

  if (change.kind === "message") {
    return change.said === undefined || change.said === message
      ? { ...current, message: change.text }
      : current;
  }

  if (change.kind === "mark" || change.kind === "unmark") {
    return remarked(current, change);
  }

  return {
    ...current,
    comments: restored(comments, change.comments),
    message: bodyOf(message) === undefined ? change.message : message,
  };
}

// The review once the changes are made, one after another.
export function changedBy(current: Review, changes: readonly ReviewChange[]): Review {
  let now = current;

  for (const change of changes) {
    now = changed(now, change);
  }

  return now;
}

// One of a view's writes: its changes, and its number among the view's writes, from one in turn.
const reviewWrite = z.object({ write: z.int().positive(), changes: z.array(reviewChange) });

// Makes the changes of a view's writes, in turn, but for those the workspace keeps already, as one
// sent again where the answer was lost, and answers once the workspace keeps the review with them,
// all at once. A view sends every write it hasn't heard is kept, from the first, so the workspace
// never keeps one of them without those before it.
export const reviewChangeRpc = defineRpc({
  name: "review.change",
  input: z.object({
    workspace: z.string(),
    writer: z.string(),
    writes: z.array(reviewWrite),
  }),
  output: z.object({}),
});
