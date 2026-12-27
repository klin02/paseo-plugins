import { skipToken } from "@tanstack/react-query";
import type { SkipToken } from "@tanstack/react-query";

import { reviewedIn } from "../shared/kept-review";
import type { LastReviewed, Metadata } from "../shared/kept-review";

// The query of the last review of a workspace, as TanStack Query takes it.
interface LastReviewQuery {
  queryKey: string[];
  queryFn: (() => Promise<LastReviewed>) | SkipToken;
  staleTime: number;
}

// The query of the last review of the workspace, as the host has it, asked each time what's told of
// the workspace turns out to have none: Paseo first tells of the workspace as the browser last saved
// it, which may be from before the review was sent.
export function lastReviewQuery(
  workspace: string,
  told: LastReviewed | undefined,
  refresh: () => Promise<{ metadata?: Metadata | undefined } | null>,
): LastReviewQuery {
  return {
    queryKey: ["last review", workspace],
    queryFn:
      told === "none"
        ? async () => {
            const now = await refresh();

            return reviewedIn(now?.metadata);
          }
        : skipToken,
    staleTime: 0,
  };
}

// What's been asked of the host, as the query has it.
interface Asked {
  data: LastReviewed | undefined;
  error: Error | null;
  isFetching: boolean;
}

// The worktree as the last review was sent of it, or that none was, as what's told of the workspace
// has it, but where that has none, as the host answers, and not known until it does. None where it
// can't be asked.
export function lastReviewOf(
  told: LastReviewed | undefined,
  { data, error, isFetching }: Asked,
): LastReviewed | undefined {
  if (told !== "none") {
    return told;
  }

  if (isFetching) {
    return undefined;
  }

  return error === null ? data : "none";
}
