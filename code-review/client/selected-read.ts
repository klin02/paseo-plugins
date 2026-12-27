import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { commitRpc, rangeRpc } from "../shared/comparison";
import { commitSections } from "./commit-lists";
import type { CommitRange } from "./commit-lists";
import type { Narrowing, SinceReview } from "./committed-files";
import type { Comparison, SelectedCommit, SelectedRange } from "./comparison";
import { commitsOf } from "./refresh";
import { commitsSelected } from "./selecting";
import type { Narrowed, RangeIn, SelectedIn } from "./tab-state";

// The commit or the range of commits the tab keeps selected, as read: null where it's neither, or
// its group no longer lists it, as once it's amended or rebased.
export interface SelectedCommits {
  commit: SelectedCommit | null;
  range: SelectedRange | null;
}

const noCommits: SelectedCommits = { commit: null, range: null };

// What the tab keeps selected, as read: the commit or the range of commits, and the changes since
// the last review, null where there's no worktree reviewed to read them from. Each is unknown until
// it's read.
export interface SelectedRead {
  commits: SelectedCommits | undefined;
  since: SinceReview | null | undefined;
}

// What reads a commit, and a range of commits, that a group lists from the plugin's server.
export interface SelectedReads {
  commit: (input: RpcInput<typeof commitRpc>) => Promise<RpcOutput<typeof commitRpc>>;
  range: (input: RpcInput<typeof rangeRpc>) => Promise<RpcOutput<typeof rangeRpc>>;
}

// The commit or the range of commits the tab keeps selected, and the commits its group lists.
interface Asked {
  selected: SelectedIn | RangeIn;
  listed: CommitRange;
}

// What the tab keeps selected, if it's a commit or a range of commits, once the comparison is read,
// where its group lists any.
function askedOf(
  comparison: Comparison | undefined,
  selected: SelectedIn | RangeIn | undefined,
): Asked | undefined {
  const sections = comparison && commitSections(comparison);
  const listed = sections?.find(({ group }) => group === selected?.group)?.range;

  return selected && listed && { selected, listed };
}

interface SelectedQuery {
  queryKey: string[];
  queryFn: () => Promise<SelectedCommits>;
  enabled: boolean;
  staleTime: number;
}

// The query of the commit or the range of commits the tab keeps selected, read of the commits its
// group lists once the comparison is read, and neither while neither is selected, or its group lists
// none: of the directory's commits, as every query that's read again only once those may have
// changed is, and never for having been read long ago.
export function selectedQuery(
  directory: string,
  comparison: Comparison | undefined,
  narrowed: Narrowed | undefined,
  read: SelectedReads,
): SelectedQuery {
  const kept = commitsSelected(narrowed);
  const asked = askedOf(comparison, kept);

  return {
    queryKey: [...commitsOf(directory), "selected", JSON.stringify([kept, asked?.listed])],
    queryFn: async () => {
      if (asked === undefined) {
        return noCommits;
      }

      const { selected, listed } = asked;

      if ("hash" in selected) {
        const { commit } = await read.commit({ directory, hash: selected.hash, ...listed });

        return { commit, range: null };
      }

      const ends: [string, string] = [selected.anchor, selected.reached];
      const { range } = await read.range({ directory, ends, ...listed });

      return { commit: null, range };
    },
    enabled: comparison !== undefined,
    staleTime: Infinity,
  };
}

// Whether the tab keeps something selected that's gone, as read: a commit its group no longer lists,
// a range of commits it no longer lists both ends of, or the changes since the last review, with no
// worktree reviewed to read them from.
export function selectionGone(
  { commits, since }: SelectedRead,
  narrowed: Narrowed | undefined,
): boolean {
  if (narrowed === "sinceReview") {
    return since === null;
  }

  return (
    commitsSelected(narrowed) !== undefined && commits?.commit === null && commits.range === null
  );
}

// What narrows the committed files to the commit or the range of commits selected, as read: nothing
// once its group no longer lists it.
function narrowingTo(
  selected: SelectedIn | RangeIn,
  { commit, range }: SelectedCommits,
): Narrowing {
  if ("hash" in selected) {
    return commit === null ? { kind: "all" } : { kind: "commit", group: selected.group, commit };
  }

  return range === null ? { kind: "all" } : { kind: "range", selected, commits: range };
}

// What narrows the committed files, once what the tab keeps selected is read, unknown until then:
// nothing where it's gone, as selectionGone has it.
export function narrowingRead(
  narrowed: Narrowed | undefined,
  { commits, since }: SelectedRead,
): Narrowing | undefined {
  if (narrowed === "sinceReview") {
    return since === null ? { kind: "all" } : since && { kind: "sinceReview", ...since };
  }

  if (commits === undefined) {
    return undefined;
  }

  return narrowed === undefined || narrowed === "newOnBase"
    ? { kind: narrowed ?? "all" }
    : narrowingTo(narrowed, commits);
}
