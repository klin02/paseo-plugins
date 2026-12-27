import type { PullRequest } from "../shared/pull-request";
import type { ThreadsRead } from "../shared/pull-threads";
import { postableOf } from "./posting";
import type { CommentPlaces, Pending, PostableReview } from "./posting";
import type { Notice } from "./posting-said";

// What keeps any review from being posted: something for the review to say, or that what's to be
// known first isn't yet, which `passes` by itself.
interface Obstacle extends Notice {
  passes: boolean;
}

// What's known of whether a review can be posted to the pull request, as its threads were read.
interface Readiness {
  pullRequest: Pick<PullRequest, "number">;
  read: Pick<ThreadsRead, "pending" | "unfetched" | "url">;
  // Whether what posting reviews left where it stopped in between is settled: undefined until it's
  // been asked.
  isSettled: boolean | undefined;
  // Where the comments go, undefined until it's known, and why it couldn't be read, if it couldn't.
  places: CommentPlaces | undefined;
  unplaced: string | undefined;
}

// What of the review can be posted, or what keeps any of it from being.
export type PostState =
  | { obstacle: undefined; review: PostableReview }
  | { obstacle: Obstacle; review: undefined };

function stopped(said: string, url?: string): PostState {
  return { obstacle: { said, url, passes: false }, review: undefined };
}

const finding: PostState = {
  obstacle: { said: "Finding where the comments go\u2026", url: undefined, passes: true },
  review: undefined,
};

function notHere(number: number, unfetched: string | null): string {
  const said = `Nothing can be posted until the commits of pull request #${number} are here`;

  return unfetched === null ? `${said}.` : `${said}. They couldn't be fetched: ${unfetched}`;
}

// What of what's pending can be posted to the pull request: none of it while the viewer has a review
// pending on GitHub, which has but one for each person, while an earlier try isn't settled, as it may
// have been posted, or while it isn't known where the comments go, as without its commits.
export function postStateOf(
  { pullRequest: { number }, read, isSettled, places, unplaced }: Readiness,
  pending: Pending,
): PostState {
  if (read.pending !== null) {
    return stopped(
      `You have a review pending on pull request #${number} on GitHub. Submit or discard it there before you post another.`,
      read.pending,
    );
  }

  if (isSettled === false) {
    return stopped(
      "Nothing can be posted until it's known whether the review last posted reached GitHub. Better Diff is finding out.",
    );
  }

  if (places === null) {
    return stopped(notHere(number, read.unfetched));
  }

  if (unplaced !== undefined) {
    return stopped(
      `Couldn't find where the comments go on pull request #${number}, so nothing can be posted: ${unplaced}`,
    );
  }

  return isSettled === undefined || places === undefined
    ? finding
    : { obstacle: undefined, review: postableOf(pending, places, read.url) };
}

// What the review says of posting it: what keeps it from being, until that passes, or else what came
// of the last try, if there was one.
export function noticeOf({ obstacle }: PostState, last: Notice | undefined): Notice | undefined {
  return obstacle === undefined || obstacle.passes ? last : obstacle;
}
