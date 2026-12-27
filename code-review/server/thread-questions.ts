import { z } from "zod";

import { pullSide } from "../shared/github";
import { pageInfo, pageOf } from "./github";

const account = z
  .object({ login: z.string() })
  .nullable()
  .transform((one) => one?.login ?? null);

const comment = z.object({
  id: z.string(),
  // None where the account's gone.
  author: account,
  body: z.string(),
  createdAt: z.string(),
  url: z.string(),
  // `PENDING` in a review the viewer hasn't submitted.
  state: z.string(),
  isMinimized: z.boolean(),
  // As `OFF_TOPIC`, though GitHub documents `off-topic`.
  minimizedReason: z.string().nullable(),
});

export type CommentRead = z.output<typeof comment>;

const comments = pageOf(comment);

// Where a comment that starts a thread is: GitHub's own page goes by the lines it gives for this, and
// not by those it gives for the thread, which can be others.
const start = z.object({
  // None once GitHub no longer has it.
  originalCommit: z.object({ oid: z.string() }).nullable(),
  // The last line, and on several, the first, as they're numbered now, and as they were made.
  line: z.int().nullable(),
  startLine: z.int().nullable(),
  originalLine: z.int().nullable(),
  originalStartLine: z.int().nullable(),
  diffHunk: z.string(),
});

const thread = z.object({
  id: z.string(),
  path: z.string(),
  subjectType: z.string(),
  diffSide: pullSide,
  // The side of the first of several lines: none where it's on one.
  startDiffSide: pullSide.nullable(),
  isOutdated: z.boolean(),
  isResolved: z.boolean(),
  resolvedBy: account,
  viewerCanReply: z.boolean(),
  viewerCanResolve: z.boolean(),
  viewerCanUnresolve: z.boolean(),
  // Its first comment.
  start: z.object({ nodes: z.array(start) }).transform(({ nodes }) => nodes),
  comments,
});

// A thread with the first page of its comments.
export type ThreadRead = z.output<typeof thread>;

const commentsFragment = `
fragment Comments on PullRequestReviewCommentConnection {
  nodes { id author { login } body createdAt url state isMinimized minimizedReason }
  ${pageInfo}
}`;

// What GitHub's asked of a pull request's threads, and to do with them, each with what its answer is read with.
export const questions = {
  threads: {
    document: `
query PullRequestThreads(
  $owner: String!, $name: String!, $number: Int!, $page: Int!, $after: String
) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      url
      headRefOid
      baseRefOid
      viewerDidAuthor
      reviews(first: 50, states: [PENDING]) { nodes { url body } }
      reviewThreads(first: $page, after: $after) { nodes { ...Thread } ${pageInfo} }
    }
  }
}
fragment Thread on PullRequestReviewThread {
  id path subjectType diffSide startDiffSide
  isOutdated isResolved resolvedBy { login }
  viewerCanReply viewerCanResolve viewerCanUnresolve
  start: comments(first: 1) {
    nodes {
      originalCommit { oid } line startLine originalLine originalStartLine diffHunk
    }
  }
  comments(first: $page) { ...Comments }
}
${commentsFragment}`,
    schema: z
      .object({
        viewer: z.object({ login: z.string() }),
        repository: z.object({
          pullRequest: z.object({
            url: z.string(),
            headRefOid: z.string(),
            baseRefOid: z.string(),
            viewerDidAuthor: z.boolean(),
            reviews: z.object({
              nodes: z.array(z.object({ url: z.string(), body: z.string() })),
            }),
            reviewThreads: pageOf(thread),
          }),
        }),
      })
      .transform(({ viewer, repository: { pullRequest } }) => ({
        viewer: viewer.login,
        url: pullRequest.url,
        head: pullRequest.headRefOid,
        base: pullRequest.baseRefOid,
        isOwn: pullRequest.viewerDidAuthor,
        pending: pullRequest.reviews.nodes,
        threads: pullRequest.reviewThreads,
      })),
  },
  comments: {
    document: `
query ThreadComments($thread: ID!, $page: Int!, $after: String!) {
  node(id: $thread) {
    ... on PullRequestReviewThread {
      comments(first: $page, after: $after) { ...Comments }
    }
  }
}
${commentsFragment}`,
    schema: z.object({ node: z.object({ comments }) }).transform(({ node }) => node.comments),
  },
  resolve: {
    document: `
mutation ResolveThread($input: ResolveReviewThreadInput!) {
  resolveReviewThread(input: $input) { thread { id } }
}`,
    schema: z.object({ resolveReviewThread: z.object({}) }),
  },
  unresolve: {
    document: `
mutation UnresolveThread($input: UnresolveReviewThreadInput!) {
  unresolveReviewThread(input: $input) { thread { id } }
}`,
    schema: z.object({ unresolveReviewThread: z.object({}) }),
  },
  isResolved: {
    document: `
query IsResolved($thread: ID!) {
  node(id: $thread) { ... on PullRequestReviewThread { isResolved } }
}`,
    schema: z
      .object({ node: z.object({ isResolved: z.boolean() }) })
      .transform(({ node }) => node.isResolved),
  },
};
