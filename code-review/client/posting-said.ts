import type { CommentPlace, Unpostable, Verdict } from "../shared/posting";
import { unpostable } from "../shared/posting";
import type { PullRequest } from "../shared/pull-request";
import { bodyOf } from "../shared/review";
import { reviewPrompt } from "./comments";
import { leftSaid } from "./left-said";
import type { LeftWords } from "./left-said";
import { isUnsettled } from "./posting";
import type { Outcome, PostableReview, Refusal } from "./posting";

type Named = Pick<PullRequest, "number" | "host">;

// Why comments can't be posted, as said of one and of several.
const words: LeftWords<Unpostable> = {
  gone: ["its line is no longer in its diffs", "their lines are no longer in their diffs"],
  unread: ["its diffs couldn't be read", "their diffs couldn't be read"],
  uncommitted: ["its line isn't committed", "their lines aren't committed"],
  unpushed: ["its line isn't pushed", "their lines aren't pushed"],
  changed: [
    "the pull request has changed its line since",
    "the pull request has changed their lines since",
  ],
  notInBase: [
    "the pull request's base doesn't have its line",
    "the pull request's base doesn't have their lines",
  ],
  outside: [
    "the pull request's diff doesn't show its line",
    "the pull request's diff doesn't show their lines",
  ],
  posted: ["it's posted already", "they're posted already"],
};

// What the review says beside a comment of where it goes on the pull request: why it can't be posted,
// or that it's posted on the last of its lines alone, or nothing where it goes on all of them, or
// that's not known.
export function placeNote(at: CommentPlace | undefined): string | undefined {
  if (at === undefined) {
    return undefined;
  }

  if (at.kind === "not") {
    return `Can't be posted, as ${words[at.why][0]}`;
  }

  return at.isWhole ? undefined : "Goes on the last of its lines alone";
}

// How many there are of what, as "1 reply" or "3 replies": none of none.
function counted(count: number, one: string, several: string): string[] {
  return count === 0 ? [] : [`${count} ${count === 1 ? one : several}`];
}

interface Counts {
  comments: number;
  replies: number;
  message: string;
}

// What a review of that many comments and replies, with the message, has, as "3 comments, 1 reply and
// the message": nothing where it has none of them.
function contentsOf({ comments, replies, message }: Counts): string {
  const parts = [
    ...counted(comments, "comment", "comments"),
    ...counted(replies, "reply", "replies"),
    ...(bodyOf(message) === undefined ? [] : ["the message"]),
  ];

  const last = parts.pop() ?? "";

  return parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
}

// What follows a verdict, of what's posted with it.
function withContents(contents: string): string {
  return contents === "" ? "" : ` with ${contents}`;
}

// What the menu calls posting the review with each verdict, what it asks once that's chosen, of who,
// and what's said once it's posted, of the pull request, each by what the review has.
const verdicts: Record<
  Verdict,
  { label: string; asked: (contents: string) => string; done: (to: string, all: string) => string }
> = {
  COMMENT: {
    label: "Comment",
    asked: (contents) => `post ${contents}`,
    done: (to, contents) =>
      contents === "" ? "Nothing was posted" : `Posted ${contents} to ${to}`,
  },
  APPROVE: {
    label: "Approve",
    asked: (contents) => `approve${withContents(contents)}`,
    done: (to, contents) => `Approved ${to}${withContents(contents)}`,
  },
  REQUEST_CHANGES: {
    label: "Request changes",
    asked: (contents) => `request changes${withContents(contents)}`,
    done: (to, contents) => `Requested changes to ${to}${withContents(contents)}`,
  },
};

export function verdictLabel(verdict: Verdict): string {
  return verdicts[verdict].label;
}

// What the menu asks before it posts the review, in the place of the verdict chosen: what's posted,
// and who as, as everyone sees it.
export function postQuestion(verdict: Verdict, review: PostableReview, viewer: string): string {
  const { comments, replies, message } = review;
  const contents = contentsOf({ comments: comments.length, replies: replies.length, message });

  return `Confirm: ${verdicts[verdict].asked(contents)} as ${viewer}?`;
}

// What the menu says after a verdict that can't be chosen.
export function refusalSaid(refusal: Refusal): string {
  return refusal === "own" ? "It's your own" : "Nothing to post";
}

// How many of the comments can't be posted, as the menu says it, if any can't.
export function leftLabel(left: number): string | undefined {
  if (left === 0) {
    return undefined;
  }

  return left === 1 ? "1 comment can't be posted" : `${left} comments can't be posted`;
}

interface MessageText {
  label: string;
  hint: string;
}

// What the box for the review's message is called, and what it says while it's empty: who it's for, as
// it's both what an agent's asked and the text of the review on the pull request, where there's one
// to post it to, and what an agent's asked without one, unless there's no comment to send an agent.
export function messageText(
  pullRequest: Pick<PullRequest, "number"> | undefined,
  hasComments: boolean,
): MessageText {
  if (pullRequest === undefined) {
    return { label: "Message for the agent", hint: reviewPrompt };
  }

  const to = `pull request #${pullRequest.number}`;

  return {
    label: `Message for the agent or ${to}`,
    hint: hasComments ? reviewPrompt : `Message for ${to}`,
  };
}

// What's said of posting a review, with the page to go to for it, if there's one.
export interface Notice {
  said: string;
  url: string | undefined;
}

// What's said where that may have been posted.
function mayBePosted(what: string): string {
  return `It isn't known yet whether ${what} was posted. Better Diff is finding out, and posts nothing twice.`;
}

type Stopped = Extract<Outcome, { kind: "stopped" }>["why"];

// Why nothing was posted, where something stopped it, and what to do about it, or that it may have been.
const stops: Record<Stopped, (named: Named) => string> = {
  pending: ({ number }) =>
    `Nothing was posted, as you have a review pending on pull request #${number} on GitHub. Submit or discard it there first.`,
  elsewhere: () =>
    "Nothing was posted from here, as another client, or copy of Better Diff, is posting the review.",
  missing: ({ number }) =>
    `Nothing was posted, as the commits of pull request #${number} aren't here, and couldn't be fetched. Try again once GitHub can be reached.`,
  changed: ({ number }) =>
    `Nothing was posted, as pull request #${number}, or the files here, changed meanwhile. Look at where the comments go now, and post them again.`,
  unsettled: () => mayBePosted("the review, or one before it,"),
  tooFast: () =>
    "Nothing was posted, as GitHub refuses reviews that follow each other this fast. Try again in a few minutes.",
};

// What's posted, and with what.
export interface Posted {
  pullRequest: Named;
  verdict: Verdict;
  review: PostableReview;
}

// What the panel says once it's tried to post a review: what was posted, and how many of its comments
// weren't, and why, or why it wasn't, and what to do about it.
export interface PostTold extends Notice {
  variant: "success" | "warning" | "error";
}

function warned(said: string, url?: string): PostTold {
  return { said, url, variant: "warning" };
}

function refused(said: string): PostTold {
  return { said, url: undefined, variant: "error" };
}

function postedSaid(
  { pullRequest: { number }, verdict, review }: Posted,
  { comments, replies, left, url }: Extract<Outcome, { kind: "posted" }>,
): PostTold {
  const contents = contentsOf({ comments, replies, message: review.message });
  const done = verdicts[verdict].done(`pull request #${number}`, contents);
  const others = leftSaid([...review.left, ...left], unpostable.options, words);

  return { said: [`${done}.`, ...others].join(" "), url, variant: "success" };
}

type Unanswered = Extract<Outcome, { reason: string }>["kind"];

// Why the review wasn't posted, or may not have been, where GitHub refused it, or it or the host didn't
// answer, by the reason that gives.
const unanswered: Record<Unanswered, (reason: string) => PostTold> = {
  refused: (reason) => refused(`Nothing was posted, as GitHub refused the review: ${reason}`),
  unanswered: (reason) => refused(`Nothing was posted, as GitHub couldn't be reached: ${reason}`),
  lost: (reason) => warned(`${mayBePosted("the review")} The host didn't answer: ${reason}`),
};

type Unasked = Exclude<Outcome["kind"], "posted" | "stopped" | Unanswered>;

// What to do for a review to be posted, where GitHub couldn't be asked to.
const unasked: Record<Unasked, (named: Named) => string> = {
  missing: ({ number }) =>
    `Nothing was posted. Install GitHub's CLI, \`gh\`, to post to pull request #${number}.`,
  signedOut: ({ number, host }) =>
    `Nothing was posted. Sign in with \`gh auth login --hostname ${host}\` to post to pull request #${number}.`,
};

export function toldOf(outcome: Outcome, posted: Posted): PostTold {
  const { pullRequest } = posted;

  if (outcome.kind === "posted") {
    return postedSaid(posted, outcome);
  }

  if (outcome.kind === "stopped") {
    return warned(stops[outcome.why](pullRequest), outcome.url ?? undefined);
  }

  return "reason" in outcome
    ? unanswered[outcome.kind](outcome.reason)
    : refused(unasked[outcome.kind](pullRequest));
}

// What the review goes on saying of the try until the next: why it wasn't posted, with the page to go
// to for it, but not where some of it was, as those left say why themselves, nor where it may have
// been, which is said until it's settled.
export function noticeAfter(outcome: Outcome, told: Notice): Notice | undefined {
  return outcome.kind === "posted" || isUnsettled(outcome) ? undefined : told;
}
