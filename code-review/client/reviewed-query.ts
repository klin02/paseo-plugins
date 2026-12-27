import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { skipToken } from "@tanstack/react-query";
import type { SkipToken } from "@tanstack/react-query";

import type { LastReviewed } from "../shared/kept-review";
import type { Mark } from "../shared/review";
import type { reviewedRpc } from "../shared/snapshots";
import type { Marked } from "./marks";
import { sinceReviewRead, treeReviewed } from "./since-review";
import type { SinceReviewRead } from "./since-review";

type ReviewedRead = RpcOutput<typeof reviewedRpc>;

// What's read of what's been reviewed, with the tree of the worktree reviewed it was read of.
export interface ReviewedData extends ReviewedRead {
  kept: string | undefined;
}

interface ReviewedQuery {
  queryKey: (string | undefined)[];
  queryFn: (() => Promise<ReviewedData>) | SkipToken;
}

// The query of what of the directory's worktree has been reviewed, as it is now: nothing while
// there's no worktree reviewed, and no file is marked.
export function reviewedQuery(
  directory: string,
  { reviewed, marks }: { reviewed: LastReviewed | undefined; marks: readonly Mark[] },
  read: (input: RpcInput<typeof reviewedRpc>) => Promise<ReviewedRead>,
): ReviewedQuery {
  const kept = treeReviewed(reviewed);

  return {
    queryKey: [directory, "reviewed", kept, JSON.stringify(marks)],
    queryFn:
      kept === undefined && marks.length === 0
        ? skipToken
        : async () => {
            const { since, marked } = await read({ directory, kept, marks: [...marks] });

            return { since, marked, kept };
          },
  };
}

// The changes since the last review, of what the query has read, unless that's of the worktree
// reviewed before it.
export function sinceOf(
  reviewed: LastReviewed | undefined,
  data: ReviewedData | undefined,
  error: Error | null,
): SinceReviewRead {
  const since = data === undefined || data.kept !== treeReviewed(reviewed) ? undefined : data.since;

  return sinceReviewRead(reviewed, since, error);
}

// The files that are as they were marked, once they're read, and whether they're those of the marks
// as they are, rather than of those before them while they're read again.
export interface MarkedRead {
  marked: Marked | undefined;
  latest: boolean;
}

export function markedReadOf(data: ReviewedData | undefined, isPlaceholder: boolean): MarkedRead {
  return { marked: data?.marked, latest: data !== undefined && !isPlaceholder };
}
