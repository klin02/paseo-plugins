import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { GitHubFailure } from "../shared/github";
import type { CommentPlace, Posting, settlePostingRpc } from "../shared/posting";
import { isReady, reviewMadeBy } from "./attempt-contents";
import { postingOn, startedIn } from "./attempts";
import type { Attempts, PostingOn, Started } from "./attempts";
import { placeComments } from "./comment-places";
import { gitHubReviews, isTooFast } from "./github-reviews";
import type { GitHubReviews, ViewerReview } from "./github-reviews";
import { fetchCommits } from "./pull-commits";
import { attemptOf, markerOf } from "./review-marker";
import { settleAll, stopped, takeBack } from "./settling";
import type { Around as AroundSettling } from "./settling";
import { isPending, itemsOf, saysNothing, toPost } from "./to-post";
import type { Input, ToPost } from "./to-post";
import { inTurns } from "./workspace-metadata";
import type { Host, InTurn } from "./workspace-metadata";

// What posting asks beside the workspace.
export interface Around extends Omit<AroundSettling, "own"> {
  // Where the comments given go on the pull request, by their IDs, once its commits are here: none
  // where they can't be.
  placesOf: (input: Input) => Promise<ReadonlyMap<number, CommentPlace> | null>;
  // An ID no attempt has had.
  newId: () => string;
}

async function placesOf(input: Input): Promise<ReadonlyMap<number, CommentPlace> | null> {
  const { directory, pullRequest, head, base, comments } = input;

  await fetchCommits(directory, pullRequest, [head, base]);

  const { places } = await placeComments({
    ...input,
    comments: comments.map(({ comment }) => comment),
  });

  return places && new Map(places);
}

const real: Around = {
  reviewsOf: (pullRequest) => gitHubReviews(pullRequest),
  placesOf,
  now: () => Date.now(),
  newId: randomUUID,
};

// Why nothing's posted, by what GitHub says.
function failed(failure: GitHubFailure): Posting {
  return isTooFast(failure) ? stopped("tooFast") : failure;
}

// Why nothing's posted, where the comments don't all go where the view showed they do.
async function misplaced(input: Input, places: Around["placesOf"]): Promise<Posting | undefined> {
  const now = await places(input);

  if (now === null) {
    return stopped("missing");
  }

  const isAsShown = input.comments.every(({ comment, place }) => {
    const at = now.get(comment.id);

    return isDeepStrictEqual(at, { ...at, kind: "postable", place });
  });

  return isAsShown ? undefined : stopped("changed");
}

// The same, with the IDs of the attempts the server's started.
interface AroundServer extends Around {
  own: Set<string>;
}

// An attempt to post a review.
interface Trying {
  reviews: GitHubReviews;
  on: PostingOn;
  id: string;
  // As the workspace keeps it.
  attempt: Started;
  review: ToPost;
  // The attempts the workspace kept before it.
  before: Attempts;
}

// Has GitHub start the review, with every comment, and the attempt's mark for its text, and gives it,
// or why there's none. Where GitHub fails to say whether it did, it's looked for by the mark.
async function start({
  reviews,
  on,
  id,
  attempt: { commit },
  review: { comments },
}: Trying): Promise<{ made: ViewerReview } | { stop: Posting }> {
  const came = await reviews.create(
    commit,
    markerOf(id),
    comments.map(({ comment: { body }, place }) => ({ place, body })),
  );

  if (came.kind === "done") {
    return { made: came.review };
  }

  if (came.kind === "notDone") {
    await on.keep(id, null);

    return { stop: failed(came.failure) };
  }

  const mine = await reviews.mine();

  const found =
    mine.kind === "read" ? mine.reviews.find(({ body }) => attemptOf(body) === id) : undefined;

  return found === undefined ? { stop: stopped("unsettled") } : { made: found };
}

// Adds the replies to the review, one after another, and says why nothing's posted once one isn't
// known to be added. It isn't sent again, as GitHub can still add one it gave no answer to.
async function addReplies(
  reviews: GitHubReviews,
  made: string,
  [first, ...rest]: ToPost["replies"],
): Promise<Posting | undefined> {
  if (first === undefined) {
    return undefined;
  }

  const came = await reviews.reply(made, first.thread, first.body);

  return came.kind === "done" ? addReplies(reviews, made, rest) : failed(came.failure);
}

// Why the review isn't to be submitted, though it's been made, by all there is to read once it has:
// first what the workspace keeps, where each attempt says it's started before it reads what others
// have, and then GitHub.
async function outdated(
  { reviews, on, id, attempt, review, before }: Trying,
  made: string,
): Promise<Posting | undefined> {
  const now = await on.read();
  const others = new Map([...now.attempts].filter(([each]) => each !== id));

  if (!isDeepStrictEqual(others, before)) {
    return stopped("elsewhere");
  }

  if (!isPending(now, review)) {
    return stopped("changed");
  }

  const mine = await reviews.mine();

  if (mine.kind !== "read") {
    return failed(mine);
  }

  const own = mine.reviews.find((each) => each.id === made);

  // There was none before it was started, so whatever started another did so since.
  if (mine.reviews.some((each) => each !== own && each.state === "PENDING")) {
    return stopped("elsewhere");
  }

  // The review of an attempt before it, which wasn't there as this one started.
  const isLate = startedIn(before).some(
    ([each, one]) => reviewMadeBy(mine.reviews, each, one) !== undefined,
  );

  if (isLate) {
    return stopped("unsettled");
  }

  return own !== undefined && isReady(own, id, attempt) ? undefined : stopped("changed");
}

// Has the review say all it's to say, and submits it, once nothing says it isn't to be, and says why
// it isn't known to be posted, unless it is.
async function submit(trying: Trying, made: string, input: Input): Promise<Posting | undefined> {
  const { reviews, on, id, attempt, review } = trying;

  await on.keep(id, { ...attempt, review: made });

  const stop = (await addReplies(reviews, made, review.replies)) ?? (await outdated(trying, made));

  if (stop !== undefined) {
    return stop;
  }

  const came = await reviews.submit(made, input.verdict, review.said);

  return came.kind === "done" ? undefined : failed(came.failure);
}

function posted(
  url: string,
  { comments, replies }: Record<"comments" | "replies", readonly unknown[]>,
  { left }: ToPost,
): Posting {
  return { kind: "posted", url, comments: comments.length, replies: replies.length, left };
}

// Whether the last the viewer said of the pull request, but for comments, is that they approve of it at
// the commit, by their reviews of it.
function approvalOf(reviews: readonly ViewerReview[], commit: string): ViewerReview | undefined {
  const last = reviews.findLast(({ state }) => state !== "COMMENTED");

  return last?.state === "APPROVED" && last.commit === commit ? last : undefined;
}

async function tryToPost(trying: Trying, input: Input): Promise<Posting> {
  const { reviews, on, id, attempt, review } = trying;

  await on.keep(id, attempt);

  const started = await start(trying);

  if ("stop" in started) {
    return started.stop;
  }

  const { id: made, url } = started.made;
  let stop: Posting | undefined;

  try {
    stop = await submit(trying, made, input);
  } catch (error) {
    await takeBack(reviews, on, id, attempt, made);

    throw error;
  }

  if (stop === undefined) {
    await on.clear(id, attempt, attempt);

    return posted(url, attempt, review);
  }

  const end = await takeBack(reviews, on, id, attempt, made);

  if (end.kind === "stopped") {
    return end;
  }

  return end.kind === "posted" ? posted(end.url, end.posted, review) : stop;
}

async function post(on: PostingOn, around: AroundServer, input: Input): Promise<Posting> {
  const { pullRequest, head, verdict } = input;
  const unsettled = await settleAll(on, around);

  if (unsettled !== undefined) {
    return unsettled;
  }

  const kept = await on.read();
  const review = toPost(input, kept.attempts);
  const isBare = saysNothing(review);

  if (!isPending(kept, review) || (isBare && verdict !== "APPROVE")) {
    return stopped("changed");
  }

  const moved = await misplaced({ ...input, comments: review.comments }, around.placesOf);

  if (moved !== undefined) {
    return moved;
  }

  const reviews = around.reviewsOf(pullRequest);
  const mine = await reviews.mine();

  if (mine.kind !== "read") {
    return mine;
  }

  const pending = mine.reviews.find(({ state }) => state === "PENDING");

  if (pending !== undefined) {
    return stopped("pending", pending.url);
  }

  const approval = isBare ? approvalOf(mine.reviews, head) : undefined;

  if (approval !== undefined) {
    return posted(approval.url, review, review);
  }

  const { host, repository, number } = pullRequest;
  const id = around.newId();

  around.own.add(id);

  const trying: Trying = {
    reviews,
    on,
    id,
    attempt: {
      state: "started",
      at: around.now(),
      pullRequest: { host, repository, number },
      commit: head,
      last: mine.reviews.at(-1)?.id ?? null,
      review: null,
      ...itemsOf(review),
    },
    review,
    before: kept.attempts,
  };

  const answer = await tryToPost(trying, input);

  return answer;
}

type Post = (input: Input, context: { paseo: Host }) => Promise<Posting>;

type Settle = (
  input: RpcInput<typeof settlePostingRpc>,
  context: { paseo: Host },
) => Promise<RpcOutput<typeof settlePostingRpc>>;

// What posts the reviews of the host's workspaces to their pull requests.
interface Postings {
  // Posts a workspace's review, once those posted from it before are, or aren't. Fails where the host
  // hasn't the workspace, or stops answering, after which whether it was posted isn't known until it's
  // settled.
  post: Post;
  // Settles what posting a workspace's reviews left where it stopped in between.
  settle: Settle;
}

// Has a workspace keep what's posted in turn with whatever else changes the review and its replies.
export function postings(inTurn: InTurn, around: Around = real): Postings {
  const oneAtATime = inTurns();
  const aroundServer = { ...around, own: new Set<string>() };

  return {
    post: async (input, { paseo }) => {
      const answer = await oneAtATime(input.workspace, async () => {
        const came = await post(postingOn(paseo, input.workspace, inTurn), aroundServer, input);

        return came;
      });

      return answer;
    },
    settle: async ({ workspace }, { paseo }) => {
      const unsettled = await oneAtATime(workspace, async () => {
        const stop = await settleAll(postingOn(paseo, workspace, inTurn), aroundServer);

        return stop;
      });

      return { isSettled: unsettled === undefined };
    },
  };
}
