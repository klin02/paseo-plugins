import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { Query, QueryClient, UseQueryOptions } from "@tanstack/react-query";

import { listedAt } from "../shared/comparison";
import type {
  CommittedFile,
  committedCountsRpc,
  committedDiffRpc,
  committedDiffsRpc,
  committedNumberingRpc,
} from "../shared/comparison";
import type { Where } from "./apply";
import { betweenKey, committedInput } from "./committed-files";
import type { Between, Committed } from "./committed-files";
import { numberedDiff, numberedDiffs, numberedSince, numberedVersion } from "./numbered";
import type { Numbered, NumberedVersion } from "./numbered";
import { commitsOf, numberedOf } from "./refresh";

type Diff = RpcOutput<typeof committedDiffRpc>;

type Diffs = RpcOutput<typeof committedDiffsRpc>;

type Counts = RpcOutput<typeof committedCountsRpc>;

type DiffKey = (string | boolean)[];

// The query of a file's diff, of the diffs of several files, and of the counts of a commit's or a
// range's changes.
type DiffQuery = UseQueryOptions<Diff, Error, Diff, DiffKey>;

type GroupQuery = UseQueryOptions<Diffs, Error, Diffs, (string | boolean)[]>;

type CountsQuery = UseQueryOptions<Counts, Error, Counts, (string | null)[]>;

// What reads what's committed from the plugin's server.
export interface CommittedReads {
  diff: (input: RpcInput<typeof committedDiffRpc>) => Promise<Diff>;
  diffs: (input: RpcInput<typeof committedDiffsRpc>) => Promise<Diffs>;
  counts: (input: RpcInput<typeof committedCountsRpc>) => Promise<Counts>;
  numbering: (
    input: RpcInput<typeof committedNumberingRpc>,
  ) => Promise<RpcOutput<typeof committedNumberingRpc>>;
}

// The queries of what's committed.
interface CommittedQueries {
  // The query of how many files differ between the commits, as a commit and its first parent, and
  // how many lines were added and removed.
  countsQuery: (between: Between) => CountsQuery;
  // The query of the diff of the committed file at the path, collapsed or not, and with every line
  // of the file or not.
  committedQuery: (path: string, expand: boolean, entire: boolean) => DiffQuery;
  // The query of the diffs of the committed files given.
  committedGroupQuery: (files: readonly CommittedFile[]) => GroupQuery;
}

// How long, in milliseconds, what's read since the last review stays once no view shows it: long
// enough to open the file read ahead, and no longer, as each change of the worktree has it all read
// anew, of another tree.
const sinceReviewKept = 30_000;

// What a query of a committed file's diff, by its key, shows while it's read: what was last read in
// its place, but where it's of every line of the file, only every line of it as read between other
// commits, which come last in the key.
function lastShown(key: DiffKey, entire: boolean) {
  const alike = JSON.stringify(key.slice(0, -1));

  return (
    previous: Diff | undefined,
    last: Query<Diff, Error, Diff, DiffKey> | undefined,
  ): Diff | undefined =>
    entire && JSON.stringify(last?.queryKey.slice(0, -1)) !== alike ? undefined : previous;
}

// The queries of the counts of what commits change, of a committed file's diff, and of the diffs of
// several, between the commits the committed files' diffs go between. Each is of the directory's
// commits, read again only once those may have changed, and never for having been read long ago, as a
// diff between two commits stays the same while they do. While the diffs can be commented on, each is
// read with how the review numbers its lines, which changes with the worktree's changes: read again
// with those, and with the commits, it reads the numbering again, and the diff only once the commits
// may have changed, so that what an agent saves doesn't have what's committed read again. Those of the
// changes since the last review are read with it too, in the merge base as well, the commit `base`, if
// the branch has one.
export function committedQueries(
  { directory, hideWhitespace }: Where,
  committed: Committed | undefined,
  client: QueryClient,
  read: CommittedReads,
  base?: string,
): CommittedQueries {
  const between = betweenKey(committed);
  const kept = committed?.reviewed === undefined ? {} : { gcTime: sinceReviewKept };
  const version = numberedVersion(committed, base);
  // What the diffs go between, and the merge base their lines are numbered in too, if one is.
  const numberedBetween = `${between}${version?.asked.base ?? ""}`;

  // What comes after what starts the key of the query of a committed file's diff.
  function diffKey(path: string, expand: boolean, entire: boolean, of: string): DiffKey {
    return ["committed diff", path, expand, entire, hideWhitespace, of];
  }

  // How the review numbers the lines of the files' diffs, by those of the version.
  async function numberingOf(
    { asked, older }: NumberedVersion,
    files: readonly CommittedFile[],
  ): Promise<Numbered> {
    const { numbered } = await read.numbering({
      directory,
      ...asked,
      paths: files.map(({ path, renamedFrom }) => (older ? (renamedFrom ?? path) : path)),
      hideWhitespace,
    });

    return older ? numberedSince(files, numbered) : numbered;
  }

  function asCommitted(path: string, expand: boolean, entire: boolean) {
    return queryOptions({
      queryKey: [...commitsOf(directory), ...diffKey(path, expand, entire, between)],
      queryFn: async () => {
        const input = committedInput(committed, path);

        if (input === undefined) {
          throw new Error("There are no commits to read the file's diff between.");
        }

        const diff = await read.diff({ directory, ...input, expand, entire, hideWhitespace });

        return diff;
      },
      staleTime: Infinity,
      ...kept,
    });
  }

  function allAsCommitted(files: readonly CommittedFile[]) {
    return queryOptions({
      queryKey: [
        ...commitsOf(directory),
        "committed diffs",
        between,
        hideWhitespace,
        ...files.map(({ path }) => path),
      ],
      queryFn: async (): Promise<Diffs> => {
        if (committed?.between === undefined || files.length === 0) {
          return { files: [] };
        }

        const diffs = await read.diffs({
          directory,
          ...committed.between,
          files,
          hideWhitespace,
        });

        return diffs;
      },
      staleTime: Infinity,
      ...kept,
    });
  }

  return {
    countsQuery: ({ from, to }) =>
      queryOptions({
        queryKey: [...commitsOf(directory), "committed counts", from, to],
        queryFn: async () => {
          const counts = await read.counts({ directory, from, to });

          return counts;
        },
        staleTime: Infinity,
      }),
    committedQuery: (path, expand, entire) => {
      const diff = asCommitted(path, expand, entire);

      if (version === undefined) {
        return queryOptions({ ...diff, placeholderData: lastShown(diff.queryKey, entire) });
      }

      const files = [listedAt(version.files, path)];

      const queryKey = [
        ...numberedOf(directory),
        ...diffKey(path, expand, entire, numberedBetween),
      ];

      return queryOptions({
        queryKey,
        queryFn: async () => {
          const [unnumbered, numbered] = await Promise.all([
            client.fetchQuery(diff),
            numberingOf(version, files),
          ]);

          return numberedDiff(unnumbered, path, numbered);
        },
        ...kept,
        placeholderData: lastShown(queryKey, entire),
      });
    },
    committedGroupQuery: (files) => {
      const diffs = allAsCommitted(files);

      if (version === undefined) {
        return queryOptions({ ...diffs, placeholderData: keepPreviousData });
      }

      return queryOptions({
        queryKey: [
          ...numberedOf(directory),
          "committed diffs",
          numberedBetween,
          hideWhitespace,
          ...files.map(({ path }) => path),
        ],
        queryFn: async () => {
          const [unnumbered, numbered] = await Promise.all([
            client.fetchQuery(diffs),
            numberingOf(version, files),
          ]);

          return numberedDiffs(unnumbered, numbered);
        },
        ...kept,
        placeholderData: keepPreviousData,
      });
    },
  };
}
