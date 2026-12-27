import { verdict } from "../shared/posting";
import type { Verdict } from "../shared/posting";
import type { PullRequest } from "../shared/pull-request";
import type { ThreadsRead } from "../shared/pull-threads";
import type { MenuItem, TitledSection } from "./menu";
import type { PostState } from "./post-state";
import { postButton, refusalOf } from "./posting";
import type { PostableReview } from "./posting";
import { leftLabel, postQuestion, refusalSaid, verdictLabel } from "./posting-said";
import { pullTitle } from "./pull-said";

const icons: Record<Verdict, string> = {
  COMMENT: "MessageSquare",
  APPROVE: "Check",
  REQUEST_CHANGES: "FileDiff",
};

// Asks before the review's posted with the verdict, or once it's asked, posts it, with the button
// that asks.
type OnChoose = (verdict: Verdict, review: PostableReview, button: string) => void;

type Read = Pick<ThreadsRead, "viewer" | "isOwn">;

function itemOf(
  chosen: Verdict,
  review: PostableReview,
  read: Read,
  armed: string | undefined,
  onChoose: OnChoose,
): MenuItem {
  const refusal = refusalOf(chosen, review, read);
  const button = postButton(chosen, review, read.viewer);
  const asking = armed === button;

  return {
    label: asking ? postQuestion(chosen, review, read.viewer) : verdictLabel(chosen),
    detail: refusal === undefined ? undefined : refusalSaid(refusal),
    icon: icons[chosen],
    disabled: refusal !== undefined,
    armed: asking,
    stays: true,
    onPress: () => {
      onChoose(chosen, review, button);
    },
  };
}

// The menu's section that posts the review to the pull request, with each verdict, the button
// `armed` asking for confirmation in its place, if any: disabled where it can't be, with why, and
// under the pull request's title, how many of the comments can't be, or what keeps any review from
// it.
export function postSection(
  pullRequest: Pick<PullRequest, "number">,
  read: Read,
  { obstacle, review }: PostState,
  armed: string | undefined,
  onChoose: OnChoose,
): TitledSection {
  return {
    title: pullTitle(pullRequest),
    note: review === undefined ? obstacle.said : leftLabel(review.left.length),
    items: verdict.options.map((each) =>
      review === undefined
        ? {
            label: verdictLabel(each),
            icon: icons[each],
            disabled: true,
            onPress: () => {},
          }
        : itemOf(each, review, read, armed, onChoose),
    ),
  };
}
