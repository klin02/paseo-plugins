import { z } from "zod";

import type { GitHubFailure } from "../shared/github";
import type { PullPlace, Verdict } from "../shared/posting";
import type { PullRequest } from "../shared/pull-request";
import { ask } from "./gh";
import type { Answer } from "./gh";
import { allFrom, dataOf, failureOf, pullVariables, readOrFailure } from "./github";
import { questions } from "./review-questions";
import type { ReviewPage } from "./review-questions";

// A review by the viewer, with all its comments, in the order they were made.
export interface ViewerReview extends Omit<ReviewPage, "comments"> {
  comments: ReviewPage["comments"]["nodes"];
}

// A comment that starts a thread.
interface DraftThread {
  place: PullPlace;
  body: string;
}

// Why something wasn't done, and whether it certainly wasn't, or may have been, or be yet, though
// GitHub says it failed, or says nothing, so that GitHub is to be asked what's there.
interface NotDone {
  kind: "notDone" | "unsure";
  failure: GitHubFailure;
}

// The viewer's reviews of a pull request.
export interface GitHubReviews {
  // The last of them, as GitHub orders them, and then all those that are pending, as there can be
  // several, though GitHub refuses a second one while it has one.
  mine: () => Promise<{ kind: "read"; reviews: ViewerReview[] } | GitHubFailure>;
  // One, by its ID: none where it's deleted.
  read: (id: string) => Promise<{ kind: "read"; review: ViewerReview | null } | GitHubFailure>;
  // Starts a pending one on the commit, with the text and every thread, or none at all.
  create: (
    commit: string,
    body: string,
    threads: readonly DraftThread[],
  ) => Promise<{ kind: "done"; review: ViewerReview } | NotDone>;
  // Adds a reply to the thread to a pending one, and gives the comment's ID.
  reply: (
    id: string,
    thread: string,
    body: string,
  ) => Promise<{ kind: "done"; comment: string } | NotDone>;
  // Publishes one, with the text in place of its own, though it's empty.
  submit: (
    id: string,
    verdict: Verdict,
    body: string,
  ) => Promise<{ kind: "done"; state: ViewerReview["state"] } | NotDone>;
  // Deletes a pending one.
  remove: (id: string) => Promise<{ kind: "done" } | NotDone>;
}

// The errors GitHub was seen to give for what it did none of. With any other, as where making a review
// took it too long, it may have done all of it.
const refusals = new Set<string | undefined>([
  "UNPROCESSABLE",
  "VALIDATION",
  "NOT_FOUND",
  "FORBIDDEN",
]);

// What GitHub gives beside an error where nothing came of what it was asked.
const nothing = z.record(z.string(), z.null()).nullish();

// What came of a change that GitHub didn't say it made.
function notDone(answer: Exclude<Answer<never>, { kind: "answered" }>): NotDone {
  const isCertain =
    answer.kind === "refused"
      ? answer.errors.every(({ type }) => refusals.has(type)) &&
        nothing.safeParse(answer.data).success
      : answer.kind !== "unanswered";

  return { kind: isCertain ? "notDone" : "unsure", failure: failureOf(answer) };
}

// Whether GitHub refused for being posted to so fast, as it does for minutes after many comments.
export function isTooFast(failure: GitHubFailure): boolean {
  return (
    failure.kind === "refused" && /submitted too quickly|secondary rate limit/u.test(failure.reason)
  );
}

// The viewer's reviews of the pull request, whose comments are read as many at once as given.
export function gitHubReviews(
  { host, ...pullRequest }: Pick<PullRequest, "host" | "repository" | "number">,
  page = 100,
): GitHubReviews {
  async function whole(review: ReviewPage): Promise<ViewerReview> {
    const comments = await allFrom(review.comments, async (after) => {
      const next = await dataOf({
        host,
        ...questions.comments,
        variables: { id: review.id, page, after },
      });

      return next;
    });

    return { ...review, comments };
  }

  return {
    mine: async () => {
      const read = await readOrFailure(async () => {
        const { id, viewer } = await dataOf({
          host,
          ...questions.pull,
          variables: pullVariables(pullRequest),
        });

        const { last, pending } = await dataOf({
          host,
          ...questions.mine,
          variables: { pull: id, viewer, page },
        });

        const ids = new Set(pending.map((review) => review.id));
        const others = last.filter((review) => !ids.has(review.id));
        const reviews = await Promise.all([...others, ...pending].map(whole));

        return { kind: "read" as const, reviews };
      });

      return read;
    },

    read: async (id) => {
      const answer = await ask({ host, ...questions.review, variables: { id, page } });

      if (answer.kind === "refused" && answer.errors.every(({ type }) => type === "NOT_FOUND")) {
        return { kind: "read", review: null };
      }

      if (answer.kind !== "answered") {
        return failureOf(answer);
      }

      const read = await readOrFailure(async () => ({
        kind: "read" as const,
        review: await whole(answer.data),
      }));

      return read;
    },

    create: async (commit, body, threads) => {
      const pull = await ask({
        host,
        ...questions.pull,
        variables: pullVariables(pullRequest),
      });

      if (pull.kind !== "answered") {
        return { kind: "notDone", failure: failureOf(pull) };
      }

      const input = {
        pullRequestId: pull.data.id,
        commitOID: commit,
        body,
        threads: threads.map(({ place: { path, side, line, start }, body: said }) => ({
          path,
          side,
          line,
          // GitHub takes the first line's side to be the right, whatever the last one's is.
          ...(start && { startLine: start.line, startSide: start.side }),
          body: said,
        })),
      };

      const answer = await ask({ host, ...questions.create, variables: { input, page } });

      if (answer.kind !== "answered") {
        return notDone(answer);
      }

      const read = await readOrFailure(async () => ({
        kind: "done" as const,
        review: await whole(answer.data),
      }));

      return read.kind === "done" ? read : { kind: "unsure", failure: read };
    },

    reply: async (id, thread, body) => {
      const answer = await ask({
        host,
        ...questions.reply,
        variables: {
          input: { pullRequestReviewId: id, pullRequestReviewThreadId: thread, body },
        },
      });

      return answer.kind === "answered"
        ? { kind: "done", comment: answer.data.id }
        : notDone(answer);
    },

    submit: async (id, verdict, body) => {
      const answer = await ask({
        host,
        ...questions.submit,
        variables: { input: { pullRequestReviewId: id, event: verdict, body } },
      });

      if (answer.kind !== "answered") {
        return notDone(answer);
      }

      // GitHub was once seen to answer so for one that says nothing, rather than refuse it.
      return answer.data.state === "PENDING"
        ? { kind: "notDone", failure: { kind: "refused", reason: "GitHub left it pending." } }
        : { kind: "done", state: answer.data.state };
    },

    remove: async (id) => {
      const answer = await ask({
        host,
        ...questions.remove,
        variables: { input: { pullRequestReviewId: id } },
      });

      return answer.kind === "answered" ? { kind: "done" } : notDone(answer);
    },
  };
}
