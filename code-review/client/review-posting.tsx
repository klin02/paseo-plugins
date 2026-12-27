import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useContext, useSyncExternalStore } from "react";

import { commentPlacesRpc, postReviewRpc } from "../shared/posting";
import type { CommentPlace, Verdict } from "../shared/posting";
import type { PullRequest } from "../shared/pull-request";
import type { ThreadsRead } from "../shared/pull-threads";
import { reviewBaseOf } from "./branch-review";
import type { Branch } from "./branch-review";
import type { SendingProps } from "./feedback-sending";
import type { MenuSection } from "./menu";
import { postSection } from "./post-menu";
import { noticeOf, postStateOf } from "./post-state";
import { isAllPosted, isUnsettled, outcomeOf } from "./posting";
import type { PostableReview } from "./posting";
import { commentPlacesOf, commentPlacesQuery, placesRead } from "./posting-queries";
import { noticeAfter, toldOf } from "./posting-said";
import type { Notice } from "./posting-said";
import { PullReadContext } from "./pull-context";
import type { Questions } from "./questions";
import { useLatest } from "./web";

// What the review's posted with.
export interface PostingProps extends SendingProps {
  // How the branch changes the files comments are on, as read now, if it is.
  branch: Branch | null | undefined;
  // What asks before it's posted.
  questions: Questions;
}

// What posts the review to the branch's pull request.
export interface Posting {
  // The pull request it's posted to: none until it's read.
  pullRequest: PullRequest | undefined;
  // The section of the menu Send feedback opens that posts it, which closes the menu once it's
  // confirmed: none until the pull request's read.
  sections: (close: () => void) => readonly MenuSection[];
  // Where each comment goes on the pull request, by its id, as far as it's known.
  places: ReadonlyMap<number, CommentPlace> | undefined;
  // What there is to say of it over what sends it.
  notice: Notice | undefined;
}

// What posts nothing, as while the branch has no pull request.
const noPosting: Posting = {
  pullRequest: undefined,
  sections: () => [],
  places: undefined,
  notice: undefined,
};

interface PostingToProps extends PostingProps {
  pullRequest: PullRequest;
  read: ThreadsRead;
  // Reads the pull request's threads again.
  onRefresh: () => Promise<void>;
}

// Posts the review, as shown, to the pull request, with the verdict, unless it's being sent or posted
// already, and says what came of it, and then reads its threads again, and where the comments left
// go. What's posted no longer pends, by the server, so once it's all posted, the review closes, with
// nothing of it to restore. Where it may have been posted, none is again until that's settled.
function usePost(
  props: PostingToProps,
): (verdict: Verdict, review: PostableReview) => Promise<void> {
  const toast = useToast();
  const client = useQueryClient();
  const post = useRpc(postReviewRpc);
  const latest = useLatest(props);
  const { directory, workspace, hideWhitespace, branch, pullRequest, read, onRefresh } = props;

  return async (verdict, review) => {
    const { comments, replies, message } = review;

    await latest.current.attempts.onPosting(async () => {
      const outcome = await outcomeOf(async () => {
        const answer = await post({
          directory,
          workspace,
          pullRequest,
          head: read.head,
          base: read.base,
          reviewBase: reviewBaseOf(branch) ?? null,
          hideWhitespace,
          comments,
          replies,
          message,
          verdict,
        });

        return answer;
      });

      const told = toldOf(outcome, { pullRequest, verdict, review });

      toast.show(told.said, { variant: told.variant });

      if (isUnsettled(outcome)) {
        latest.current.attempts.onUnsettled();
      }

      if (isAllPosted(outcome, review)) {
        latest.current.onClose();
      }

      void onRefresh();
      void client.invalidateQueries({ queryKey: commentPlacesOf(directory) });

      return noticeAfter(outcome, told);
    });
  };
}

interface PostingToChildren extends PostingToProps {
  children: (posting: Posting) => ReactNode;
}

// What posts the review to the pull request: where its comments go there, by git, read again as the
// worktree, its commits, the threads read or the comments change, and the menu's section that posts
// it, once confirmed.
function PostingTo({ children, ...props }: PostingToChildren): ReactElement {
  const { directory, hideWhitespace, comments, branch, questions, pullRequest, read } = props;
  const askPlaces = useRpc(commentPlacesRpc);
  const armed = useSyncExternalStore(questions.subscribe, () => questions.state().armed);
  const post = usePost(props);
  const base = reviewBaseOf(branch);

  const placed = placesRead(
    useQuery(commentPlacesQuery(directory, read, base, hideWhitespace, comments, askPlaces)),
  );

  const { isSettled, last } = props.attempts;
  const state = postStateOf({ pullRequest, read, isSettled, ...placed }, props);

  return (
    <>
      {children({
        pullRequest,
        sections: (close) => [
          postSection(pullRequest, read, state, armed, (verdict, review, button) => {
            questions.ask(button, () => {
              close();
              void post(verdict, review);
            });
          }),
        ],
        places: placed.shown,
        notice: noticeOf(state, last),
      })}
    </>
  );
}

interface ReviewPostingProps extends PostingProps {
  // What the review's posted from.
  children: (posting: Posting, postable: boolean) => ReactNode;
}

// What posts the review to the branch's pull request, once that's been read.
export function ReviewPosting({ children, ...props }: ReviewPostingProps): ReactElement {
  const { pullRequest, read, onRefresh } = useContext(PullReadContext);

  return pullRequest === undefined || read === undefined ? (
    <>{children(noPosting, false)}</>
  ) : (
    <PostingTo {...props} pullRequest={pullRequest} read={read} onRefresh={onRefresh}>
      {(posting) => <>{children(posting, true)}</>}
    </PostingTo>
  );
}
