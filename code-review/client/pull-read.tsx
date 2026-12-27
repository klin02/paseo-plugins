import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import type { PullRequest } from "../shared/pull-request";
import { pullThreadsRpc, resolveThreadRpc } from "../shared/pull-threads";
import { PullReadContext, pullRead } from "./pull-context";
import { onGitHub, threadsQuery } from "./pull-queries";
import { resolveRefused } from "./pull-said";
import { resolving } from "./resolving";
import type { Resolving } from "./resolving";
import { isShown } from "./shown";
import { useLatest } from "./web";

interface PullRequestReadProps {
  // The worktree's.
  directory: string;
  // The pull request of the branch checked out, if it has one, once it's been asked for.
  pullRequest: PullRequest | null | undefined;
  // What shows it.
  children: ReactNode;
}

// What resolves the pull request's threads, and unresolves them, saying why where GitHub refuses,
// and reads them again once it's answered.
function useResolving(refresh: () => Promise<void>): Resolving {
  const toast = useToast();
  const ask = useRpc(resolveThreadRpc);
  const latest = useLatest({ toast, ask, refresh });

  return useMemo(
    () =>
      resolving({
        ask: async (request) => {
          const answer = await latest.current.ask(request);

          return answer;
        },
        onAnswered: () => {
          void latest.current.refresh();
        },
        onRefused: (request, failure) => {
          latest.current.toast.error(resolveRefused(request, failure));
        },
      }),
    [latest],
  );
}

// The pull request's threads, where it's one of GitHub's, as that has them, read as the panel in it
// opens, and each minute while it shows, and not while Paseo hides its tab, with those resolved since
// as they'll be read.
export function PullRequestRead({
  directory,
  pullRequest: asked,
  children,
}: PullRequestReadProps): ReactElement {
  const pullRequest = onGitHub(asked);
  const askThreads = useRpc(pullThreadsRpc);
  const [shows, setShows] = useState(false);
  const { data, refetch } = useQuery(threadsQuery(directory, pullRequest, shows, askThreads));

  const onRefresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  const { resolve, subscribe, state } = useResolving(onRefresh);
  const resolved = useSyncExternalStore(subscribe, state);

  const read = useMemo(
    () => pullRead(pullRequest, data, resolved, { onRefresh, onResolve: resolve }),
    [pullRequest, data, resolved, onRefresh, resolve],
  );

  return (
    <View
      style={{ flex: 1 }}
      onLayout={({ nativeEvent: { layout } }) => {
        setShows(isShown(layout));
      }}
    >
      <PullReadContext value={read}>{children}</PullReadContext>
    </View>
  );
}
