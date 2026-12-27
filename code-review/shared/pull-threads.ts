import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

import { hash } from "./comparison";
import { hideWhitespace } from "./diff";
import { gitHubFailure, pullSide } from "./github";
import { pullRequest } from "./pull-request";
import { commentTarget, mergeBase } from "./review";

const lineNumber = z.int().positive();

// The lines a thread's on: the last, and where it's on several, the first, and its side.
const threadLines = z.object({
  line: lineNumber,
  start: z.object({ line: lineNumber, side: pullSide }).nullable(),
});

// Where GitHub has a thread, which only the server reads, to find its line here.
const position = z.object({
  // The path the pull request has the file at now, though the thread was made at another.
  path: z.string(),
  // Whether it's on the file as a whole, and so on none of its lines.
  isFile: z.boolean(),
  side: pullSide,
  // Its lines in the pull request's commit, or on the left, in its merge base: none once they're gone.
  now: threadLines.nullable(),
  // Its lines in the commit it was made on, or on the left, in the merge base of that and the base:
  // none where GitHub no longer has the commit.
  made: threadLines.extend({ commit: hash }).nullable(),
  // The text of its last line, where GitHub gives the lines it was made on.
  text: z.string().nullable(),
});

export type ThreadPosition = z.infer<typeof position>;

const threadComment = z.object({
  id: z.string(),
  // None for an account that's gone.
  author: z.string().nullable(),
  // As Markdown.
  body: z.string(),
  // When it was written, in milliseconds since 1970.
  written: z.int(),
  url: z.string(),
  // Why GitHub hides it, as `spam`: none where it doesn't.
  hidden: z.string().nullable(),
});

export type ThreadComment = z.infer<typeof threadComment>;

const thread = z.object({
  // GitHub's.
  id: z.string(),
  position,
  // The lines GitHub shows with it, as a hunk of a diff, up to the one it's on: empty where it has none.
  hunk: z.string(),
  isOutdated: z.boolean(),
  isResolved: z.boolean(),
  resolvedBy: z.string().nullable(),
  // From the first, without those the viewer has pending on GitHub.
  comments: z.array(threadComment).min(1),
  // Whether GitHub lets the viewer reply, and resolve it, or unresolve it where it's resolved.
  canReply: z.boolean(),
  canResolve: z.boolean(),
});

export type PullThread = z.infer<typeof thread>;

const threadsRead = z.object({
  kind: z.literal("read"),
  // Who `gh` is signed in as, who a review is posted as.
  viewer: z.string(),
  url: z.string(),
  // The commits the pull request's branch is at, and its base was at, as GitHub has them.
  head: hash,
  base: hash,
  // Whether the viewer opened it, and so can only comment on it.
  isOwn: z.boolean(),
  // The page of a review the viewer has pending on GitHub, which Better Diff didn't make.
  pending: z.string().nullable(),
  // Why those of the commits that aren't here couldn't be fetched: none where they all are here.
  unfetched: z.string().nullable(),
  threads: z.array(thread),
});

export type ThreadsRead = z.infer<typeof threadsRead>;

// Reads the pull request's review threads from GitHub, and fetches the commits they're on that the
// repository hasn't.
export const pullThreadsRpc = defineRpc({
  name: "pull-request.threads",
  input: z.object({ directory: z.string(), pullRequest }),
  output: z.discriminatedUnion("kind", [threadsRead, ...gitHubFailure.options]),
});

const threadPlace = z.discriminatedUnion("kind", [
  // Under its last line in each of the review's versions that has it, as a comment on that is.
  z.object({ kind: z.literal("lines"), on: z.array(commentTarget).min(1) }),
  // On no line here, and why, with the path the file has here: none where it isn't here.
  z.object({
    kind: z.literal("nowhere"),
    why: z.enum(["file", "gone", "noFile", "missing", "unread"]),
    path: z.string().nullable(),
  }),
]);

export type ThreadPlace = z.infer<typeof threadPlace>;

// Places the threads on the lines here, by git alone, so that they follow the files as they change.
export const threadPlacesRpc = defineRpc({
  name: "pull-request.places",
  input: z.object({
    directory: z.string(),
    head: hash,
    base: hash,
    threads: z.array(z.object({ id: z.string(), position })).readonly(),
    // Where the review has the branch leave its base: none where it has no base.
    reviewBase: mergeBase.nullable(),
    hideWhitespace,
  }),
  // By the thread's id.
  output: z.object({ places: z.array(z.tuple([z.string(), threadPlace])) }),
});

// Resolves a thread, or unresolves it, which done again changes nothing.
export const resolveThreadRpc = defineRpc({
  name: "pull-request.resolve",
  input: z.object({ pullRequest, thread: z.string(), isResolved: z.boolean() }),
  output: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("done") }),
    ...gitHubFailure.options,
  ]),
});
