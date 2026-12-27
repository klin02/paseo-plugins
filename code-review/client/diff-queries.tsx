import type { RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { keepPreviousData, queryOptions, useQueryClient } from "@tanstack/react-query";
import type { UseQueryOptions } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useContext, useMemo } from "react";

import {
  committedCountsRpc,
  committedDiffRpc,
  committedDiffsRpc,
  committedNumberingRpc,
} from "../shared/comparison";
import type { CommittedFile } from "../shared/comparison";
import { diffRpc, groupRpc } from "../shared/diff";
import type { Where } from "./apply";
import type { Between, Committed } from "./committed-files";
import { committedQueries } from "./committed-queries";
import { uncommittedSide } from "./groups";
import type { OpenFile, WorktreeGroup } from "./groups";
import { ReviewContext } from "./review-context";

type Diff = RpcOutput<typeof diffRpc>;

type GroupRead = RpcOutput<typeof groupRpc>;

type Counts = RpcOutput<typeof committedCountsRpc>;

type DiffQuery = UseQueryOptions<Diff, Error, Diff, (string | boolean)[]>;

type GroupQuery = UseQueryOptions<GroupRead, Error, GroupRead, (string | boolean)[]>;

type CountsQuery = UseQueryOptions<Counts, Error, Counts, (string | null)[]>;

// The queries of the diffs a view shows.
export interface DiffQueriesOf {
  // The query of a file's diff, as opened from its group, collapsed or not, and with every line of
  // the file or not.
  fileQuery: (file: OpenFile, expand: boolean, entire?: boolean) => DiffQuery;
  // The query of the diffs of all of one of the worktree's groups' files, or of those of them at
  // the paths.
  groupQuery: (group: WorktreeGroup, paths?: readonly string[]) => GroupQuery;
  // The query of the diffs of the committed files given.
  committedGroupQuery: (files: readonly CommittedFile[]) => GroupQuery;
  // The query of a file's diff with its lines, though it would be collapsed, and with every line of
  // the file where `entire` says.
  expandedQuery: (file: OpenFile, entire?: boolean) => DiffQuery;
  // The query of how many files differ between the commits, as a commit and its first parent, and
  // how many lines were added and removed.
  countsQuery: (between: Between) => CountsQuery;
}

// The queries of what's committed, as committedQueries has them, read from the plugin's server, with
// the merge base of the branch the review is of, whose lines can be commented on.
function useCommittedQueries(where: Where, committed?: Committed) {
  const client = useQueryClient();
  const diff = useRpc(committedDiffRpc);
  const diffs = useRpc(committedDiffsRpc);
  const counts = useRpc(committedCountsRpc);
  const numbering = useRpc(committedNumberingRpc);
  const { directory, hideWhitespace } = where;
  const base = useContext(ReviewContext)?.base?.commit;

  return useMemo(
    () =>
      committedQueries(
        { directory, hideWhitespace },
        committed,
        client,
        { diff, diffs, counts, numbering },
        base,
      ),
    [directory, hideWhitespace, committed, client, diff, diffs, counts, numbering, base],
  );
}

// The queries of a file's diff, as opened from its group, collapsed or not, with every line of the
// file or only what its hunks take, and of the diffs of all of a group's files or of those of them
// at the paths, with whitespace changes hidden or not. What one read last stays shown while it
// reads another, as once whitespace changes are hidden or shown, but for every line of the file,
// which shows the hunks of the diff it was read with: only the hunks show until it's read.
function useDiffQueries(where: Where, committed?: Committed): DiffQueriesOf {
  const { directory, hideWhitespace } = where;
  const readDiff = useRpc(diffRpc);
  const readGroup = useRpc(groupRpc);

  const { committedQuery, committedGroupQuery, countsQuery } = useCommittedQueries(
    where,
    committed,
  );

  const queries = useMemo(
    () => ({
      committedGroupQuery,
      countsQuery,
      groupQuery: (group: WorktreeGroup, paths?: readonly string[]) =>
        queryOptions({
          queryKey: [directory, "group", group, hideWhitespace, ...(paths ?? [])],
          queryFn: async () => {
            const read = await readGroup({ directory, group, paths, hideWhitespace });

            return read;
          },
          placeholderData: keepPreviousData,
        }),
      fileQuery: (file: OpenFile, expand: boolean, entire = false) => {
        const side = uncommittedSide(file.group);

        if (side === undefined) {
          return committedQuery(file.path, expand, entire);
        }

        return queryOptions({
          queryKey: [directory, "diff", side, file.path, expand, entire, hideWhitespace],
          queryFn: async () => {
            const read = await readDiff({
              directory,
              path: file.path,
              side,
              expand,
              entire,
              hideWhitespace,
            });

            return read;
          },
          placeholderData: (previous: Diff | undefined) => (entire ? undefined : previous),
        });
      },
    }),
    [
      directory,
      hideWhitespace,
      readDiff,
      readGroup,
      committedQuery,
      committedGroupQuery,
      countsQuery,
    ],
  );

  return useMemo(
    () => ({
      ...queries,
      expandedQuery: (file: OpenFile, entire?: boolean) => queries.fileQuery(file, true, entire),
    }),
    [queries],
  );
}

interface DiffQueriesProps extends Where {
  // The committed files, as the comparison has them, if it has any.
  committed: Committed | undefined;
  children: (queries: DiffQueriesOf) => ReactElement;
}

// The queries of the diffs a view shows, of the worktree's uncommitted changes and of the committed
// files, for what's rendered with them.
export function DiffQueries({ committed, children, ...where }: DiffQueriesProps): ReactElement {
  return <>{children(useDiffQueries(where, committed))}</>;
}
