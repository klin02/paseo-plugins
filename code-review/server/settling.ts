import type { Posting } from "../shared/posting";
import type { PullRequest } from "../shared/pull-request";
import { hasNothingElse, postedIn, reviewMadeBy } from "./attempt-contents";
import type { Contents } from "./attempt-contents";
import { hasPosted, startedIn } from "./attempts";
import type { PostingOn, Started } from "./attempts";
import type { GitHubReviews, ViewerReview } from "./github-reviews";

// How long after an attempt starts GitHub can still make its review, in milliseconds, as where it was
// just asked to as the plugin's server stopped, and another copy of the plugin can still be posting it:
// longer than gh waits for its answers.
const patience = 120_000;

// How long one whose review was never found is kept all the same, for the review to be known by, should
// it be there after all.
const longest = 86_400_000;

// What posting asks beside the workspace.
export interface Around {
  // The viewer's reviews of a pull request on GitHub.
  reviewsOf: (pullRequest: Pick<PullRequest, "host" | "repository" | "number">) => GitHubReviews;
  // The time, in milliseconds since 1970.
  now: () => number;
  // The IDs of the attempts this server started, each of which is over by the time it settles any.
  own: ReadonlySet<string>;
}

type Stopped = Extract<Posting, { kind: "stopped" }>;

export function stopped(why: Stopped["why"], url: string | null = null): Stopped {
  return { kind: "stopped", why, url };
}

// What became of the review an attempt made: it was posted, or pends with something else in it too,
// which isn't Better Diff's to delete, or pends with nothing else, or it isn't there.
type Fate =
  | { kind: "posted" | "theirs"; review: ViewerReview }
  | { kind: "ours" }
  | { kind: "none" };

// Undefined where GitHub doesn't say.
async function fateOf(
  reviews: GitHubReviews,
  id: string,
  attempt: Started,
  made: string,
): Promise<Fate | undefined> {
  const read = await reviews.read(made);

  if (read.kind !== "read") {
    return undefined;
  }

  const { review } = read;

  if (review === null) {
    return { kind: "none" };
  }

  if (review.state !== "PENDING") {
    return { kind: "posted", review };
  }

  return hasNothingElse(review, id, attempt) ? { kind: "ours" } : { kind: "theirs", review };
}

// Deletes the review if it still pends, with nothing else in it, and gives what became of it. GitHub
// refuses to delete one that's been posted, so that's whichever of the two it did first.
async function removed(
  reviews: GitHubReviews,
  id: string,
  attempt: Started,
  made: string,
): Promise<Fate | undefined> {
  const before = await fateOf(reviews, id, attempt, made);

  if (before?.kind !== "ours") {
    return before;
  }

  const { kind } = await reviews.remove(made);

  if (kind === "done") {
    return { kind: "none" };
  }

  const after = await fateOf(reviews, id, attempt, made);

  return after;
}

// What came of taking back an attempt: nothing was posted, nor is there anything left of it, or some of
// it was posted all the same, or why it can't be taken back.
type TakenBack = { kind: "none" } | { kind: "posted"; url: string; posted: Contents } | Stopped;

// Deletes the review the attempt made, by GitHub's ID, unless it's been posted meanwhile, as by whoever
// came upon it on GitHub's own page, and has the workspace keep what became of it.
export async function takeBack(
  reviews: GitHubReviews,
  on: PostingOn,
  id: string,
  attempt: Started,
  made: string,
): Promise<TakenBack> {
  const fate = await removed(reviews, id, attempt, made);

  if (fate?.kind === "none") {
    await on.keep(id, null);

    return fate;
  }

  if (fate?.kind === "posted") {
    const posted = postedIn(fate.review, attempt);

    await on.clear(id, attempt, posted);

    return { kind: "posted", url: fate.review.url, posted };
  }

  return fate?.kind === "theirs" ? stopped("pending", fate.review.url) : stopped("unsettled");
}

// Settles an attempt, and says why it can't be, if it can't. Another server's isn't touched while it
// can still be posting its review, as from another copy of the plugin on the host.
async function settle(
  on: PostingOn,
  { reviewsOf, now, own }: Around,
  id: string,
  attempt: Started,
): Promise<Stopped | undefined> {
  const age = now() - attempt.at;

  if (age < patience && !own.has(id)) {
    return stopped("unsettled");
  }

  const reviews = reviewsOf(attempt.pullRequest);
  let made = attempt.review;

  if (made === null) {
    const mine = await reviews.mine();

    if (mine.kind !== "read") {
      return stopped("unsettled");
    }

    made = reviewMadeBy(mine.reviews, id, attempt)?.id ?? null;
  }

  if (made !== null) {
    const end = await takeBack(reviews, on, id, attempt, made);

    return end.kind === "stopped" ? end : undefined;
  }

  if (age > longest) {
    await on.keep(id, null);
  }

  return age < patience ? stopped("unsettled") : undefined;
}

// Settles what the attempts to post the workspace's review left where they stopped in between, one
// after another: has what was posted no longer pend, though it pends again, and deletes what wasn't
// from GitHub. Says why the first that can't be isn't, or nothing once they all are.
export async function settleAll(on: PostingOn, around: Around): Promise<Stopped | undefined> {
  const now = await on.read();

  if (hasPosted(now)) {
    await on.clearAll();
  }

  async function next([first, ...rest]: [string, Started][]): Promise<Stopped | undefined> {
    if (first === undefined) {
      return undefined;
    }

    const stop = await settle(on, around, ...first);

    return stop ?? next(rest);
  }

  const stop = await next(startedIn(now.attempts));

  return stop;
}
