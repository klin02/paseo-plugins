import { useRpc } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useContext, useMemo, useState } from "react";
import { View } from "react-native";

import { settlePostingRpc } from "../shared/posting";
import { oneAtATime } from "./one-at-a-time";
import { settledAsked, settledQuery } from "./posting-queries";
import type { Notice } from "./posting-said";
import { PullReadContext } from "./pull-context";
import { isShown } from "./shown";

// The attempts to send a workspace's review to an agent, or post it to its pull request, which outlive
// the review's panel, each made alone.
export interface Attempts {
  // Whether one's being made, and what makes one, unless another is.
  sending: boolean;
  onSending: (send: () => Promise<void>) => Promise<void>;
  // Whether it posts the review, and what makes one that does.
  isPosting: boolean;
  onPosting: (post: () => Promise<Notice | undefined>) => Promise<void>;
  // What there is to say of the last that posted it, until the next.
  last: Notice | undefined;
  // Whether what they left where they stopped in between is settled: undefined until it's been asked.
  isSettled: boolean | undefined;
  // Has it not be settled until it's asked again, as once the review may have been posted.
  onUnsettled: () => void;
}

interface PostAttemptsProps {
  workspace: string;
  // What shows the review.
  children: (attempts: Attempts) => ReactNode;
}

// The attempts made in the panel. As it opens, what those before left where they stopped in between is
// settled, once the workspace's pull request is known, and while it can't be, it's tried again, but
// while Paseo hides the panel. Once it can, the pull request's threads are read again.
export function PostAttempts({ workspace, children }: PostAttemptsProps): ReactElement {
  const { pullRequest, onRefresh } = useContext(PullReadContext);
  const client = useQueryClient();
  const settle = useRpc(settlePostingRpc);
  const [shows, setShows] = useState(false);
  const [sending, setSending] = useState(false);
  const [isPosting, setIsPosting] = useState(false);
  const [last, setLast] = useState<Notice>();
  const attempts = useMemo(() => oneAtATime(setSending), []);

  const query = settledQuery(workspace, pullRequest, shows, settle, () => {
    void onRefresh();
  });

  const settled = useQuery(query);

  return (
    <View
      onLayout={({ nativeEvent: { layout } }) => {
        setShows(isShown(layout));
      }}
    >
      {children({
        sending,
        onSending: attempts.run,
        isPosting,
        onPosting: async (post) => {
          await attempts.run(async () => {
            setIsPosting(true);
            setLast(undefined);

            try {
              setLast(await post());
            } finally {
              setIsPosting(false);
            }
          });
        },
        last,
        isSettled: settledAsked(settled),
        onUnsettled: () => {
          client.setQueryData(query.queryKey, false);
          void client.invalidateQueries({ queryKey: query.queryKey });
        },
      })}
    </View>
  );
}
