import type { GitHubFailure } from "../shared/github";
import type { PullRequest } from "../shared/pull-request";
import type { PullRead } from "./pull-context";

type Named = Pick<PullRequest, "number" | "host">;

// What the review calls the pull request.
export function pullTitle({ number }: Pick<Named, "number">): string {
  return `Pull request #${number}`;
}

// What to do for the pull request to be reviewed, or what's wrong, by what GitHub's reached with, or
// answers.
const failures: Record<GitHubFailure["kind"], (named: Named) => string> = {
  missing: ({ number }) => `Install GitHub's CLI, \`gh\`, to review pull request #${number}`,
  signedOut: ({ number, host }) =>
    `Sign in with \`gh auth login --hostname ${host}\` to review pull request #${number}`,
  refused: ({ number }) => `GitHub doesn't let you review pull request #${number}`,
  unanswered: ({ number }) => `Couldn't read pull request #${number}`,
};

// The same, with why, where there's more to say.
function failureSaid(named: Named, failure: GitHubFailure): string {
  const said = failures[failure.kind](named);

  return "reason" in failure ? `${said}: ${failure.reason}` : said;
}

// What a toast says once GitHub, or what asks it, refuses to resolve a thread of the pull request, or
// unresolve it, which then shows as it did, and why.
export function resolveRefused(
  { pullRequest, isResolved }: { pullRequest: Named; isResolved: boolean },
  failure: GitHubFailure,
): string {
  const said = isResolved ? "The thread wasn't resolved" : "The thread is still resolved";

  return "reason" in failure
    ? `${said}: ${failure.reason}`
    : `${said}. ${failureSaid(pullRequest, failure)}`;
}

// Whether there's a review to open for the pull request, though nothing's pending: once it's read, or
// it couldn't be, as the review says what to do about it.
export function isReviewable({
  pullRequest,
  read,
  failure,
}: Pick<PullRead, "pullRequest" | "read" | "failure">): boolean {
  return pullRequest !== undefined && (read !== undefined || failure !== undefined);
}

// What the review says of the pull request where its threads would be, while they couldn't be read
// the last time: what to do about it, or why, and that those shown may be out of date, where they
// were read before.
export function pullNotice({
  pullRequest,
  read,
  failure,
}: Pick<PullRead, "pullRequest" | "read" | "failure">): string | undefined {
  if (pullRequest === undefined || failure === undefined) {
    return undefined;
  }

  const said = failureSaid(pullRequest, failure);

  return read === undefined ? said : `These may be out of date. ${said}`;
}
