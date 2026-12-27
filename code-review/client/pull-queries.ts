import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { keepPreviousData } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import type { GitHubFailure } from "../shared/github";
import type { PullRequest } from "../shared/pull-request";
import type {
  pullThreadsRpc,
  ThreadPlace,
  threadPlacesRpc,
  ThreadsRead,
} from "../shared/pull-threads";
import type { MergeBase } from "./comments";
import { answered } from "./github-answer";
import { numberedOf } from "./refresh";

type AskThreads = (
  input: RpcInput<typeof pullThreadsRpc>,
) => Promise<RpcOutput<typeof pullThreadsRpc>>;

type AskPlaces = (
  input: RpcInput<typeof threadPlacesRpc>,
) => Promise<RpcOutput<typeof threadPlacesRpc>>;

// A pull request's threads as last read, if they have been, with when they were asked for then, in
// milliseconds since 1970, and why they couldn't be read the last time they were asked for, if they
// couldn't.
export interface ThreadsKnown {
  read: { threads: ThreadsRead; asked: number } | undefined;
  failure: GitHubFailure | undefined;
}

// The branch's pull request, once it's been asked for, where it has one of GitHub's: nothing of the
// review of one shows for another host's, as GitLab's.
export function onGitHub(pullRequest: PullRequest | null | undefined): PullRequest | undefined {
  return pullRequest?.isGitHub === true ? pullRequest : undefined;
}

// How many milliseconds apart GitHub is asked for the threads while the panel shows.
const askedEvery = 60_000;

// The query of a pull request's threads, as TanStack Query takes it.
interface ThreadsQuery {
  queryKey: (string | number | null)[];
  queryFn: (context: { client: QueryClient }) => Promise<ThreadsKnown>;
  enabled: boolean;
  refetchInterval: number;
  retry: false;
}

// The query of the threads of the pull request of the branch checked out in the directory, as GitHub
// has them, if it has one, asked for once the panel `shows`, and each minute while it does, and none
// of what's read again as the worktree changes, or its commits. Where they can't be read, those read
// before stay, with why.
export function threadsQuery(
  directory: string,
  pullRequest: PullRequest | undefined,
  shows: boolean,
  ask: AskThreads,
): ThreadsQuery {
  const queryKey = [
    "pull request threads",
    directory,
    pullRequest?.host ?? null,
    pullRequest?.repository ?? null,
    pullRequest?.number ?? null,
  ];

  return {
    queryKey,
    queryFn: async ({ client }) => {
      if (pullRequest === undefined) {
        return { read: undefined, failure: undefined };
      }

      const asked = Date.now();

      const answer = await answered(async () => {
        const given = await ask({ directory, pullRequest });

        return given;
      });

      return answer.kind === "read"
        ? { read: { threads: answer, asked }, failure: undefined }
        : { read: client.getQueryData<ThreadsKnown>(queryKey)?.read, failure: answer };
    },
    enabled: shows && pullRequest !== undefined,
    refetchInterval: askedEvery,
    retry: false,
  };
}

// Where each of the threads is here, by its ID.
type Places = [string, ThreadPlace][];

// The query of where the threads are here, as TanStack Query takes it.
interface PlacesQuery {
  queryKey: (string | boolean)[];
  queryFn: () => Promise<Places>;
  enabled: boolean;
  staleTime: number;
  placeholderData: typeof keepPreviousData;
}

// The query of where the threads read are here, in the directory's worktree and its commits, asked of
// git alone, again as either changes, and once a thread is another, or a commit that couldn't be
// fetched may be here, once it's known where the branch left the base the review has it against, if
// it did. Until it's answered, they're where they were.
export function placesQuery(
  directory: string,
  read: ThreadsRead | undefined,
  reviewBase: MergeBase | null | undefined,
  hideWhitespace: boolean,
  ask: AskPlaces,
): PlacesQuery {
  const asked =
    read === undefined || read.threads.length === 0 || reviewBase === undefined
      ? undefined
      : {
          head: read.head,
          base: read.base,
          threads: read.threads.map(({ id, position }) => ({ id, position })),
          reviewBase,
        };

  return {
    queryKey: [
      ...numberedOf(directory),
      "thread places",
      hideWhitespace,
      JSON.stringify([asked, read?.unfetched]),
    ],
    queryFn: async () => {
      if (asked === undefined) {
        return [];
      }

      const { places } = await ask({ directory, hideWhitespace, ...asked });

      return places;
    },
    enabled: asked !== undefined,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  };
}
