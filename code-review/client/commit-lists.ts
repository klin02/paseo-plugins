import type { Commit, ListedCommit } from "../shared/comparison";
import { agoLabel } from "./ago";
import { headOf } from "./comparison";
import type { Comparison } from "./comparison";
import type { CommitGroup } from "./groups";
import { commitsOf } from "./refresh";

// The commits a group lists: those one has that the other hasn't, or all the one has.
export interface CommitRange {
  to: string;
  not: string | null;
}

export interface CommitSection {
  group: CommitGroup;
  // What tells it apart from the group of another comparison: the base and the head picked, by
  // their names, which stay as they are while the commits they name move, as HEAD does once an
  // agent commits.
  key: string;
  // What it's called, and its heading, with how many commits it has, where that's counted.
  title: string;
  heading: string;
  // None without a base to have commits.
  range: CommitRange | undefined;
  // The remote branch the head is pushed to, if there's one, as the comparison has it, whose
  // missing commits its rows mark: none of the base's.
  pushed: Comparison["pushed"];
  // How many commits it lists until it's asked for more.
  first: number;
  // Whether it has no commits to list.
  empty: boolean;
}

// How many commits a group lists at first, and how many more each time it's asked to.
const commitsListed = 100;

// How many of the head's newest commits show where it has none the base hasn't.
const recentCommits = 10;

// What tells the group apart from the group of another comparison, as CommitSection's key.
function sectionKey(group: CommitGroup, { picked }: Comparison): string {
  return JSON.stringify([group, picked]);
}

// The sidebar's groups of commits, while the head has a commit: those it has that the base hasn't,
// or where it has none, or there's no base, its newest, and those the base has that it hasn't.
export function commitSections(comparison: Comparison): CommitSection[] {
  const { base, ahead, behind, pushed } = comparison;
  const { commit: head } = headOf(comparison);
  const baseCommit = base?.commit ?? null;

  if (head === null) {
    return [];
  }

  const own: CommitSection =
    baseCommit === null || ahead === 0
      ? {
          group: "commits",
          key: sectionKey("commits", comparison),
          title: "RECENT COMMITS",
          heading: "RECENT COMMITS",
          range: { to: head, not: null },
          pushed,
          first: recentCommits,
          empty: false,
        }
      : {
          group: "commits",
          key: sectionKey("commits", comparison),
          title: "COMMITS",
          heading: `COMMITS (${ahead})`,
          range: { to: head, not: baseCommit },
          pushed,
          first: commitsListed,
          empty: false,
        };

  return [
    own,
    {
      group: "newOnBase",
      key: sectionKey("newOnBase", comparison),
      title: "NEW ON BASE",
      heading: `NEW ON BASE (${behind})`,
      range: baseCommit === null ? undefined : { to: baseCommit, not: head },
      pushed: null,
      first: commitsListed,
      empty: behind === 0,
    },
  ];
}

// How long ago the time was, in seconds since 1970, as of `now`, in milliseconds since 1970.
export function agoOf(time: number, now: number): string {
  return agoLabel(now - time * 1000);
}

// How a commit's row is named: by its short hash and its subject.
export function commitLabel({ short, subject }: Pick<Commit, "short" | "subject">): string {
  return `${short} ${subject}`;
}

// A page of a group's commits: how many of its newest it leaves out, and how many it lists at most.
interface Page {
  skip: number;
  limit: number;
}

// How many pages a group of commits has been asked for, and what tells the group apart from the
// group of another comparison, as of another base, which starts with one.
export interface PagesAsked {
  key: string;
  pages: number;
}

// How many pages the group lists its commits by: those it was asked for, or else one.
function pagesAsked(section: CommitSection, asked: PagesAsked | undefined): number {
  return asked?.key === section.key ? asked.pages : 1;
}

// The pages the group lists its commits by: the first has as many as it lists at first, and each
// one it's asked for after it the hundred after those, so that those listed stay as they are while
// more are read, rather than being read again with them.
function pagesOf(section: CommitSection, asked?: PagesAsked): Page[] {
  return Array.from({ length: pagesAsked(section, asked) }, (_, page) =>
    page === 0
      ? { skip: 0, limit: section.first }
      : { skip: section.first + (page - 1) * commitsListed, limit: commitsListed },
  );
}

// How many pages the group has been asked for once it's asked for more: one more.
export function morePages(section: CommitSection, asked?: PagesAsked): PagesAsked {
  return { key: section.key, pages: pagesAsked(section, asked) + 1 };
}

// What a group's commits are read as: those listed, whether it has more, and when they were read,
// in milliseconds since 1970.
export interface ReadCommits {
  commits: readonly ListedCommit[];
  more: boolean;
  readAt: number;
}

// What a group that has no commits to list reads.
const noCommits = { commits: [], more: false };

// What lists a page of a range's commits in the directory's repository, as commits.list does.
type ListCommits = (
  input: CommitRange & Page & { directory: string; pushed: string | null },
) => Promise<{ commits: readonly ListedCommit[]; more: boolean }>;

// A query of a page of a group's commits.
interface PageQuery {
  queryKey: (string | number | null | undefined)[];
  queryFn: () => Promise<ReadCommits>;
  enabled: boolean;
  staleTime: number;
}

// The queries of the pages the group lists its commits by, if there is such a group, each read while
// the group is expanded: of the directory's commits, as every query that's read again only once
// those may have changed is, and never for having been read long ago. A group without a base to
// have commits reads none, and asks for none.
export function pageQueries(
  directory: string,
  section: CommitSection | undefined,
  asked: PagesAsked | undefined,
  collapsed: readonly string[],
  list: ListCommits,
): PageQuery[] {
  if (section === undefined) {
    return [];
  }

  const { group, range } = section;
  const pushed = section.pushed?.commit ?? null;

  return pagesOf(section, asked).map((page) => ({
    queryKey: [
      ...commitsOf(directory),
      "commits",
      group,
      pushed,
      JSON.stringify(range),
      page.skip,
      page.limit,
    ],
    queryFn: async () => {
      const listed =
        range === undefined ? noCommits : await list({ directory, ...range, ...page, pushed });

      return { commits: listed.commits, more: listed.more, readAt: Date.now() };
    },
    enabled: !collapsed.includes(group),
    staleTime: Infinity,
  }));
}

// How many files a commit changes, by its hash, as commits.changed counts them.
interface Changed {
  hash: string;
  files: number;
}

// What counts the files each commit of a page of a range changes in the directory's repository, as
// commits.changed does.
type CountChanged = (
  input: CommitRange & Page & { directory: string },
) => Promise<{ changed: readonly Changed[] }>;

// A query of how many files each commit of a page of a group's commits changes.
interface ChangedQuery {
  queryKey: (string | number)[];
  queryFn: () => Promise<readonly Changed[]>;
  enabled: boolean;
  staleTime: number;
}

// The queries of how many files each commit of the pages the group lists its commits by changes,
// each read while the group is expanded, as its page is, and once for any commits, which change as
// many files whatever moves since: by the commits the range is between, rather than as one of the
// directory's commits, which are read again as HEAD moves. None of a group without a base to have
// commits.
export function changedQueries(
  directory: string,
  section: CommitSection | undefined,
  asked: PagesAsked | undefined,
  collapsed: readonly string[],
  count: CountChanged,
): ChangedQuery[] {
  if (section?.range === undefined) {
    return [];
  }

  const { group, range } = section;

  return pagesOf(section, asked).map((page) => ({
    queryKey: ["changed", directory, JSON.stringify(range), page.skip, page.limit],
    queryFn: async () => {
      const counted = await count({ directory, ...range, ...page });

      return counted.changed;
    },
    enabled: !collapsed.includes(group),
    staleTime: Infinity,
  }));
}

// How many files each commit of a group's pages changes, by its hash, once each of their queries
// has read it: none of a commit that changes none. Unread while any of them is, so that the group's
// rows keep the counts they had until they're all read, as once HEAD moves, which has them all
// read again.
export function changedTogether(
  pages: readonly { data: readonly Changed[] | undefined }[],
): ReadonlyMap<string, number> | undefined {
  const read = pages.flatMap(({ data }) => (data === undefined ? [] : [data]));

  return read.length < pages.length
    ? undefined
    : new Map(read.flat().map(({ hash, files }) => [hash, files]));
}

// What a group's pages are read as together, once each of their queries has read it: the commits
// of each in turn, whether it has more after them, which the last says, and when the last was read.
// Unread while any of them is, so that the group keeps the commits it listed until they're all
// read, as once HEAD moves, which has them all read again, rather than listing fewer meanwhile.
export function readTogether(
  pages: readonly { data: ReadCommits | undefined }[],
): ReadCommits | undefined {
  const read = pages.flatMap(({ data }) => data ?? []);
  const last = read.at(-1);

  return last === undefined || read.length < pages.length
    ? undefined
    : {
        commits: read.flatMap(({ commits }) => commits),
        more: last.more,
        readAt: last.readAt,
      };
}

// Whether the group is to list more of its commits, to list the commits given, by their hashes, as
// the one selected in it, or both ends of the range that is, which it lists as read: while what it
// lists, as read, hasn't one of them, though it has more, as once commits land on top of them.
export function listsOnTo(read: ReadCommits | undefined, selected: readonly string[]): boolean {
  if (read === undefined) {
    return false;
  }

  const listed = new Set(read.commits.map(({ hash }) => hash));

  return read.more && selected.some((commit) => !listed.has(commit));
}

// The commit focus moves to once a group lists more of its commits, where the row that asks for
// them had focus: the last of those it listed as it was asked, when it listed so many, which is
// just above where that row was, so that ↓ moves on to the first of the new ones, rather than
// focus going down the list with the row. None until it lists more than it did, nor unless it was
// asked, which is as if it was asked when it listed more than any group does.
export function lastBefore(
  commits: readonly Commit[],
  asked = Number.POSITIVE_INFINITY,
): Commit | undefined {
  return commits.length <= asked ? undefined : commits[asked - 1];
}

// What a group shows of its commits, as read, if they are: none while it's collapsed.
function shownCommits(read: ReadCommits | undefined, collapsed: boolean): ReadCommits {
  return read === undefined || collapsed ? { ...noCommits, readAt: 0 } : read;
}

// A group's commits, as listed: those it shows, whether it has more, when they were read, how many
// files each changes, by its hash, once that's counted, and what lists more of them.
export interface ListedSection extends ReadCommits {
  section: CommitSection;
  changed: ReadonlyMap<string, number>;
  onMore: () => void;
}

// The group with what it shows of its commits, as read, if they are, how many files they change, as
// counted, if they are, and what lists more of them.
export function listedSection(
  section: CommitSection,
  read: ReadCommits | undefined,
  changed: ReadonlyMap<string, number> | undefined,
  collapsed: readonly string[],
  onMore: () => void,
): ListedSection {
  return Object.assign(shownCommits(read, collapsed.includes(section.group)), {
    section,
    changed: changed ?? new Map<string, number>(),
    onMore,
  });
}
