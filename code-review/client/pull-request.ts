import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { PullRequest, pullRequestRpc } from "../shared/pull-request";

type Read = RpcOutput<typeof pullRequestRpc>;

// The query of a workspace's pull request, as TanStack Query takes it.
interface PullRequestQuery {
  queryKey: (string | null)[];
  queryFn: () => Promise<Read>;
  placeholderData: (previous: Read | undefined) => Read | undefined;
  refetchInterval: (query: { state: { data: Read | undefined } }) => number;
  retry: false;
}

// The query of the pull request of the workspace, whose worktree has the branch checked out, as
// Paseo has read it. Nothing tells of one opened, merged, or read at last, so it's asked for again
// every ten seconds, which reads only what Paseo has, and every second until Paseo has read the
// worktree, as it does within seconds of a client first showing it. While it's asked for once
// another branch is checked out, it's the last one's, which is no base of another branch.
export function pullRequestQuery(
  workspace: string,
  branch: string | null,
  read: (input: RpcInput<typeof pullRequestRpc>) => Promise<Read>,
): PullRequestQuery {
  return {
    queryKey: ["pull request", workspace, branch],
    queryFn: async () => {
      const found = await read({ workspace });

      return found;
    },
    placeholderData: (previous) => previous,
    refetchInterval: ({ state: { data } }) => (data?.read === false ? 1000 : 10_000),
    retry: false,
  };
}

// The workspace's pull request, as the query has it: undefined until it's been asked for, and none
// where it can't be read, as where there is none.
export function pullRequestAsked({
  data,
  error,
}: {
  data: Read | undefined;
  error: Error | null;
}): PullRequest | null | undefined {
  return data === undefined && error === null ? undefined : (data?.pullRequest ?? null);
}
