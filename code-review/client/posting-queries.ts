import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { keepPreviousData, skipToken } from "@tanstack/react-query";
import type { QueryClient, SkipToken } from "@tanstack/react-query";

import type { CommentPlace, commentPlacesRpc, settlePostingRpc } from "../shared/posting";
import type { PullRequest } from "../shared/pull-request";
import type { ThreadsRead } from "../shared/pull-threads";
import type { MergeBase, ReviewComment } from "./comments";
import type { CommentPlaces } from "./posting";
import { numberedOf } from "./refresh";

type Places = [number, CommentPlace][] | null;

type AskPlaces = (
  input: RpcInput<typeof commentPlacesRpc>,
) => Promise<RpcOutput<typeof commentPlacesRpc>>;

// What starts the keys of the queries of where a directory's comments go on its pull request.
export function commentPlacesOf(directory: string): string[] {
  return [...numberedOf(directory), "comment places"];
}

// The query of where the comments go, as TanStack Query takes it.
interface CommentPlacesQuery {
  queryKey: (string | boolean)[];
  queryFn: (() => Promise<Places>) | SkipToken;
  staleTime: number;
  retry: false;
  placeholderData: typeof keepPreviousData;
}

// The query of where each of the comments goes on the pull request, as its threads were read with it,
// asked of git alone, again as the worktree or its commits change, and once a comment's another, or
// a commit that couldn't be fetched may be here, once it's known where the branch left the base the
// review has it against, if it did. It's asked though there's no comment, as it says whether the pull
// request's commits are here, without which nothing's posted. Until it's answered, they go where they
// did.
export function commentPlacesQuery(
  directory: string,
  read: Pick<ThreadsRead, "head" | "base" | "unfetched">,
  reviewBase: MergeBase | null | undefined,
  hideWhitespace: boolean,
  comments: readonly ReviewComment[],
  ask: AskPlaces,
): CommentPlacesQuery {
  const { head, base, unfetched } = read;
  const asked = reviewBase === undefined ? undefined : { head, base, reviewBase, comments };

  return {
    queryKey: [...commentPlacesOf(directory), hideWhitespace, JSON.stringify([asked, unfetched])],
    queryFn:
      asked === undefined
        ? skipToken
        : async () => {
            const { places } = await ask({ directory, hideWhitespace, ...asked });

            return places;
          },
    staleTime: Infinity,
    retry: false,
    placeholderData: keepPreviousData,
  };
}

type AskSettled = (
  input: RpcInput<typeof settlePostingRpc>,
) => Promise<RpcOutput<typeof settlePostingRpc>>;

// How many milliseconds apart it's asked for again whether posting is settled, while it isn't.
const askedEvery = 15_000;

// The query of whether posting is settled, as TanStack Query takes it.
interface SettledQuery {
  queryKey: (string | number | null)[];
  queryFn: (context: { client: QueryClient }) => Promise<boolean>;
  enabled: boolean;
  staleTime: number;
  refetchInterval: (query: { state: { data: boolean | undefined } }) => number | false;
  retry: false;
}

// The query of whether what posting reviews of the workspace to its pull request left where it
// stopped in between is settled, which asking settles where it can be, asked as the panel `shows`,
// and again while it isn't, or couldn't be asked. Once it is, having not been, it says so, as what's
// pending may have been posted after all.
export function settledQuery(
  workspace: string,
  pullRequest: PullRequest | undefined,
  shows: boolean,
  ask: AskSettled,
  onSettled: () => void,
): SettledQuery {
  const queryKey = [
    "review settled",
    workspace,
    pullRequest?.host ?? null,
    pullRequest?.repository ?? null,
    pullRequest?.number ?? null,
  ];

  return {
    queryKey,
    queryFn: async ({ client }) => {
      if (pullRequest === undefined) {
        return true;
      }

      const { isSettled } = await ask({ workspace, pullRequest });

      if (isSettled && client.getQueryData(queryKey) === false) {
        onSettled();
      }

      return isSettled;
    },
    enabled: shows && pullRequest !== undefined,
    staleTime: 0,
    refetchInterval: ({ state: { data } }) => (data === true ? false : askedEvery),
    retry: false,
  };
}

// Whether posting is settled, as the query has it: undefined until it's been asked, and not where it
// couldn't be, as it isn't known to be.
export function settledAsked({
  data,
  error,
}: {
  data: boolean | undefined;
  error: Error | null;
}): boolean | undefined {
  return data ?? (error === null ? undefined : false);
}

// Where the comments go, as the review shows it, which is where they went until it's answered, what
// they can be posted by, once it's of the comments as they are, and why it couldn't be read, if it
// couldn't.
interface PlacesRead {
  shown: ReadonlyMap<number, CommentPlace> | undefined;
  places: CommentPlaces | undefined;
  unplaced: string | undefined;
}

export function placesRead({
  data,
  error,
  isPlaceholderData,
}: {
  data: Places | undefined;
  error: Error | null;
  isPlaceholderData: boolean;
}): PlacesRead {
  const known = data ? new Map(data) : data;

  return {
    shown: known ?? undefined,
    places: isPlaceholderData ? undefined : known,
    unplaced: error?.message,
  };
}
