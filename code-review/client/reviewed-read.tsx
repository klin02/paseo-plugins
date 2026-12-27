import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useMemo } from "react";

import { committedFilesRpc } from "../shared/comparison";
import type { LastReviewed } from "../shared/kept-review";
import type { Mark } from "../shared/review";
import { reviewedRpc } from "../shared/snapshots";
import { betweenReviews, committedFilesQuery } from "./committed-files";
import { markedReadOf, reviewedQuery, sinceOf } from "./reviewed-query";
import type { MarkedRead, ReviewedData } from "./reviewed-query";
import { sinceReviewRow } from "./since-review";
import type { SinceReviewState } from "./since-review";

interface ReadReviewedProps {
  directory: string;
  // The worktree as the last review was sent of it, or that there's none, once it's known.
  reviewed: LastReviewed | undefined;
  // The files marked as reviewed.
  marks: readonly Mark[];
  // Whether the worktree's changes are listed, before which what's read since could be out of date
  // without the panel being told.
  listed: boolean;
  children: (since: SinceReviewState, marked: MarkedRead) => ReactElement;
}

// What of the worktree has been reviewed: the changes since the last review, and the files that are
// as they were marked, read again whenever the worktree changes, for what's rendered with them. What
// was read last stays while it's read again with other files marked.
export function ReadReviewed({
  directory,
  reviewed,
  marks,
  listed,
  children,
}: ReadReviewedProps): ReactElement {
  const readNow = useRpc(reviewedRpc);
  const listFiles = useRpc(committedFilesRpc);

  const { data, error, isPlaceholderData } = useQuery({
    ...reviewedQuery(directory, { reviewed, marks }, readNow),
    enabled: listed,
    placeholderData: (previous: ReviewedData | undefined) => previous,
  });

  const read = useMemo(() => sinceOf(reviewed, data, error), [reviewed, data, error]);
  const between = betweenReviews(read.data);

  const files = useQuery({
    ...committedFilesQuery(directory, between, listFiles),
    enabled: between !== undefined,
  });

  const row = useMemo(() => sinceReviewRow(read.data, files.data), [read.data, files.data]);

  return <>{children({ read, row }, markedReadOf(data, isPlaceholderData))}</>;
}
