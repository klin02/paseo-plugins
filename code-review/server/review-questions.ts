import { z } from "zod";

import { pageInfo, pageOf } from "./github";

const comment = z
  .object({
    id: z.string(),
    path: z.string(),
    originalLine: z.int().nullable(),
    originalStartLine: z.int().nullable(),
    body: z.string(),
    replyTo: z.object({ id: z.string() }).nullable(),
  })
  .transform(({ id, path, originalLine, originalStartLine, body, replyTo }) => ({
    id,
    path,
    // The lines it was made on, the last, and where it's on several, the first, whatever's become of
    // them since.
    line: originalLine,
    start: originalStartLine,
    // As GitHub has it, but for its control characters, which gh gives as `^[`.
    body,
    // The first comment of the thread it's a reply to: none where it started one.
    replyTo: replyTo?.id ?? null,
  }));

const comments = pageOf(comment);

const state = z.enum(["PENDING", "COMMENTED", "APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

const review = z.object({
  id: z.string(),
  state,
  url: z.string(),
  body: z.string(),
  // The commit it's on: none once GitHub no longer has it.
  commit: z
    .object({ oid: z.string() })
    .nullable()
    .transform((commit) => commit?.oid ?? null),
  comments,
});

// A review with the first page of its comments.
export type ReviewPage = z.output<typeof review>;

const reviews = z.object({ nodes: z.array(review) }).transform(({ nodes }) => nodes);

const commentsFragment = `
fragment Comments on PullRequestReviewCommentConnection {
  nodes { id path originalLine originalStartLine body replyTo { id } }
  ${pageInfo}
}`;

const reviewFragment = `
fragment Review on PullRequestReview {
  id state url body commit { oid } comments(first: $page) { ...Comments }
}
${commentsFragment}`;

// What GitHub's asked of the viewer's reviews, each with what its answer is read with.
export const questions = {
  // Who the viewer is, and the pull request's ID, which the others go by.
  pull: {
    document: `
query PullRequest($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { id } }
}`,
    schema: z
      .object({
        viewer: z.object({ login: z.string() }),
        repository: z.object({ pullRequest: z.object({ id: z.string() }) }),
      })
      .transform(({ viewer, repository }) => ({
        viewer: viewer.login,
        id: repository.pullRequest.id,
      })),
  },
  mine: {
    document: `
query ViewerReviews($pull: ID!, $viewer: String!, $page: Int!) {
  node(id: $pull) {
    ... on PullRequest {
      pending: reviews(first: 50, states: [PENDING]) { nodes { ...Review } }
      last: reviews(last: 50, author: $viewer) { nodes { ...Review } }
    }
  }
}
${reviewFragment}`,
    schema: z
      .object({ node: z.object({ pending: reviews, last: reviews }) })
      .transform(({ node }) => node),
  },
  review: {
    document: `
query Review($id: ID!, $page: Int!) {
  node(id: $id) { ...Review }
}
${reviewFragment}`,
    schema: z.object({ node: review }).transform(({ node }) => node),
  },
  comments: {
    document: `
query ReviewComments($id: ID!, $page: Int!, $after: String!) {
  node(id: $id) {
    ... on PullRequestReview { comments(first: $page, after: $after) { ...Comments } }
  }
}
${commentsFragment}`,
    schema: z.object({ node: z.object({ comments }) }).transform(({ node }) => node.comments),
  },
  create: {
    document: `
mutation StartReview($input: AddPullRequestReviewInput!, $page: Int!) {
  addPullRequestReview(input: $input) { pullRequestReview { ...Review } }
}
${reviewFragment}`,
    schema: z
      .object({ addPullRequestReview: z.object({ pullRequestReview: review }) })
      .transform(({ addPullRequestReview }) => addPullRequestReview.pullRequestReview),
  },
  reply: {
    document: `
mutation AddReply($input: AddPullRequestReviewThreadReplyInput!) {
  addPullRequestReviewThreadReply(input: $input) { comment { id } }
}`,
    schema: z
      .object({
        addPullRequestReviewThreadReply: z.object({ comment: z.object({ id: z.string() }) }),
      })
      .transform(({ addPullRequestReviewThreadReply }) => addPullRequestReviewThreadReply.comment),
  },
  submit: {
    document: `
mutation SubmitReview($input: SubmitPullRequestReviewInput!) {
  submitPullRequestReview(input: $input) { pullRequestReview { state } }
}`,
    schema: z
      .object({ submitPullRequestReview: z.object({ pullRequestReview: z.object({ state }) }) })
      .transform(({ submitPullRequestReview }) => submitPullRequestReview.pullRequestReview),
  },
  remove: {
    document: `
mutation DeleteReview($input: DeletePullRequestReviewInput!) {
  deletePullRequestReview(input: $input) { pullRequestReview { id } }
}`,
    schema: z.object({ deletePullRequestReview: z.object({}) }),
  },
};
