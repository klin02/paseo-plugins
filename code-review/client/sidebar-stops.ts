import { fileGroups, reachedFile } from "./groups";
import type { CommitGroup, Open, OpenFile, SectionName, SidebarGroup } from "./groups";
import { endsOf } from "./selecting";
import type { Selected, SelectedIn } from "./tab-state";

// What a stop in the sidebar is in: a section, or one of the rows at the top of Commits, of the
// uncommitted changes, or of the changes since the last review.
export type StopGroup = SectionName | "uncommitted" | "sinceReview";

// A place in the sidebar that keys move focus to: a group's heading, without a path, a file's row,
// or in a group of commits, a row by its commit's hash, or the row that lists more of them, or the
// row of the uncommitted changes, or of the changes since the last review.
export interface SidebarStop {
  group: StopGroup;
  path?: string | undefined;
}

// The row of the uncommitted changes, at the top of Commits.
export const uncommittedRow = { group: "uncommitted", path: "uncommitted" } as const;

// The row of the changes since the last review, under it.
export const sinceReviewRow = { group: "sinceReview", path: "sinceReview" } as const;

export type ChangesStop = typeof uncommittedRow | typeof sinceReviewRow;

// Which of the two rows Commits has above its groups of commits.
export interface RowsShown {
  uncommitted: boolean;
  sinceReview: boolean;
}

// What the row that lists more of a group's commits has in place of a commit's hash.
export const moreCommits = "more";

// A group of commits, as the sidebar lists it: its rows, by their commits' hashes, and after them,
// while it has more commits than it lists, the row that lists more.
export interface ListedCommits {
  group: CommitGroup;
  rows: readonly string[];
}

// The rows of a group of commits, by their commits' hashes, and last, while it has more commits
// than it lists, the row that lists more.
function commitRows(commits: readonly { hash: string }[], more: boolean): string[] {
  return [...commits.map(({ hash }) => hash), ...(more ? [moreCommits] : [])];
}

// The groups of commits, as the sidebar lists them, from the commits each shows, and whether it
// has more.
export function listedCommits(
  sections: readonly {
    section: { group: CommitGroup };
    commits: readonly { hash: string }[];
    more: boolean;
  }[],
): ListedCommits[] {
  return sections.map(({ section, commits, more }) => ({
    group: section.group,
    rows: commitRows(commits, more),
  }));
}

// A group's stops, of files or of commits: its heading, and the rows under it, while it's
// expanded.
function stopsOf(
  group: SectionName,
  rows: readonly string[],
  collapsed: readonly SectionName[],
): SidebarStop[] {
  return [{ group }, ...(collapsed.includes(group) ? [] : rows.map((path) => ({ group, path })))];
}

// The headings and rows of Files, in order: each group's heading, and the rows of the files it
// lists under it, while it's expanded.
export function fileStops(
  sidebar: readonly SidebarGroup[],
  collapsed: readonly SectionName[],
): SidebarStop[] {
  return sidebar.flatMap(({ name, paths }) => stopsOf(name, paths, collapsed));
}

// The rows and headings of Commits, in order: the row of the uncommitted changes, and that of the
// changes since the last review, while it has each, and then each group of commits' heading, and
// the rows of the commits it lists under it, while it's expanded.
export function commitStops(
  { uncommitted, sinceReview }: RowsShown,
  commits: readonly ListedCommits[],
  collapsed: readonly SectionName[],
): SidebarStop[] {
  return [
    ...(uncommitted ? [uncommittedRow] : []),
    ...(sinceReview ? [sinceReviewRow] : []),
    ...commits.flatMap(({ group, rows }) => stopsOf(group, rows, collapsed)),
  ];
}

// The file whose row the stop is, if it's one.
export function fileOfStop({ group, path }: SidebarStop): OpenFile | undefined {
  const name = fileGroups.find((each) => each === group);

  return name === undefined || path === undefined ? undefined : { group: name, path };
}

function same(stop: SidebarStop, other: SidebarStop): boolean {
  return stop.group === other.group && stop.path === other.path;
}

export function indexOfStop(stops: readonly SidebarStop[], stop: SidebarStop): number {
  return stops.findIndex((other) => same(other, stop));
}

function isHeading({ path }: SidebarStop): boolean {
  return path === undefined;
}

// The stop after the one given, 1, or before it, -1, or with `headings`, the next heading after it
// or the one before. None past either end, or from a stop the sidebar doesn't have.
export function stopBy(
  stops: readonly SidebarStop[],
  from: SidebarStop,
  step: 1 | -1,
  headings = false,
): SidebarStop | undefined {
  const index = indexOfStop(stops, from);

  if (index === -1) {
    return undefined;
  }

  if (!headings) {
    return stops[index + step];
  }

  return step === 1
    ? stops.slice(index + 1).find(isHeading)
    : stops.slice(0, index).findLast(isHeading);
}

const commitGroups: readonly CommitGroup[] = ["commits", "newOnBase"];

// The commit whose row the stop is, as it narrows the committed files, if it's one: not a heading,
// a file's row, or the row that lists more commits.
export function commitOfStop({ group, path }: SidebarStop): SelectedIn | undefined {
  const name = commitGroups.find((each) => each === group);

  return name === undefined || path === undefined || path === moreCommits
    ? undefined
    : { group: name, hash: path };
}

// What a row of Commits selects: the uncommitted changes, the changes since the last review, or a
// commit.
type RowSelected = SelectedIn | "uncommitted" | "sinceReview";

// What the row selects in Commits, if it's one that selects something.
export function rowSelects(stop: SidebarStop): RowSelected | undefined {
  return stop.group === "uncommitted" || stop.group === "sinceReview"
    ? stop.group
    : commitOfStop(stop);
}

// The stop of what's selected in Commits: its row, the row a range of commits reaches, or for all of
// a group of commits, its heading.
export function selectedStop(selected: Selected): SidebarStop {
  if (selected === "uncommitted") {
    return uncommittedRow;
  }

  if (selected === "sinceReview") {
    return sinceReviewRow;
  }

  return selected === "commits" || selected === "newOnBase"
    ? { group: selected }
    : { group: selected.group, path: endsOf(selected).reached };
}

// The first file the sidebar lists, if any.
export function firstRow(stops: readonly SidebarStop[]): OpenFile | undefined {
  const [first] = stops.flatMap((stop) => fileOfStop(stop) ?? []);

  return first;
}

// The stop that takes the place of the one that was at the index once the sidebar has these: the
// one at the index now, or else the last.
export function stopInPlace(stops: readonly SidebarStop[], index: number): SidebarStop | undefined {
  return stops[Math.min(index, stops.length - 1)];
}

// The stop of what's open: the open file's row, the row of the file the files selected reach, or the
// open group's heading.
export function openStop(open: Open | undefined): SidebarStop | undefined {
  if (open === undefined) {
    return undefined;
  }

  return "paths" in open || open.path !== undefined
    ? { group: open.group, path: reachedFile(open) }
    : { group: open.group };
}

// The row of the open file, or of the file the files selected reach, while the sidebar has it.
export function openRow(
  stops: readonly SidebarStop[],
  open: Open | undefined,
): SidebarStop | undefined {
  const stop = openStop(open);

  return stop?.path !== undefined && indexOfStop(stops, stop) !== -1 ? stop : undefined;
}
