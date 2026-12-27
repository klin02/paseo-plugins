import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { changesRpc } from "../shared/changes";
import type { diffRpc, groupRpc } from "../shared/diff";

// The files changes.list lists in each of the worktree's groups.
type WorktreeChanges = Omit<RpcOutput<typeof changesRpc>, "repositories" | "version" | "head">;

// The groups of the worktree's uncommitted files, whose changes can be staged, unstaged or
// discarded.
export type WorktreeGroup = keyof WorktreeChanges;

// The groups of files: the worktree's, and the one of the files the commits compared change.
export type GroupName = WorktreeGroup | "committed";

// The groups of commits: those the head has that the base hasn't, or its newest where it has none,
// and those the base has that the head hasn't.
export type CommitGroup = "commits" | "newOnBase";

// What the sidebar has a heading for, which collapses it.
export type SectionName = GroupName | CommitGroup;

// The files each group lists: the worktree's, as changes.list lists them, and the committed ones,
// where a comparison has some.
export type Changes = WorktreeChanges & { committed?: string[] };

// The files the group lists.
function filesIn(changes: Changes, group: GroupName): string[] {
  return changes[group] ?? [];
}

// Each of the worktree's groups' files that are submodules, or repositories inside the worktree,
// with the kinds of their diffs there.
export type Repositories = RpcOutput<typeof changesRpc>["repositories"];

type Diff = RpcOutput<typeof diffRpc>;

type GroupRead = RpcOutput<typeof groupRpc>;

interface Group {
  title: string;
  // The file bar's status for a file opened from the group.
  status: string;
  // The diff a file opened from the group shows: of the worktree's uncommitted changes, unstaged or
  // staged, or between two commits.
  side: RpcInput<typeof diffRpc>["side"] | "committed";
}

export const groups: Record<GroupName, Group> = {
  modified: { title: "MODIFIED FILES", status: "MODIFIED", side: "unstaged" },
  untracked: { title: "UNTRACKED FILES", status: "UNTRACKED", side: "unstaged" },
  staged: { title: "STAGED FILES", status: "STAGED", side: "staged" },
  committed: { title: "COMMITTED FILES", status: "COMMITTED", side: "committed" },
};

// The status of a file changed since the last review, listed as the committed ones are, though what
// changed it may not be committed.
const changedStatus = "CHANGED";

// The file bar's status for a file opened from the group, of the files changed since the last review
// or not.
export function statusOf(group: GroupName, sinceReview: boolean): string {
  return sinceReview && group === "committed" ? changedStatus : groups[group].status;
}

// The worktree's groups, in the sidebar's order.
export const worktreeGroups: readonly WorktreeGroup[] = ["modified", "untracked", "staged"];

// Every group of files, in the sidebar's order.
export const fileGroups: readonly GroupName[] = [...worktreeGroups, "committed"];

// The diff of the worktree's uncommitted changes that a file opened from the group shows, if it's
// one of the worktree's groups.
export function uncommittedSide(group: GroupName): RpcInput<typeof diffRpc>["side"] | undefined {
  const { side } = groups[group];

  return side === "committed" ? undefined : side;
}

const order = fileGroups;

export interface SidebarGroup {
  name: GroupName;
  // What it's called: its title, but for the committed files, which are called by what narrows
  // them.
  title: string;
  // The group's title and its number of files, and how many of them it lists if that's fewer.
  heading: string;
  // Those that match the filter.
  paths: string[];
  // All of them, which an action on the group acts on, while there are some and it lists them all:
  // none while the filter hides some, so the action never reaches a file it doesn't list.
  files: string[] | undefined;
}

// Whether the path has the filter in it, whatever their case. Every path has an empty filter.
function matches(path: string, filter: string): boolean {
  return path.toLowerCase().includes(filter.toLowerCase());
}

// The sidebar's groups of files, those named, under the filter, the committed files' called by the
// title given.
export function sidebarGroups(
  changes: Changes,
  filter = "",
  names: readonly GroupName[] = order,
  committed = groups.committed.title,
): SidebarGroup[] {
  return names.map((name) => {
    const all = filesIn(changes, name);
    const paths = all.filter((path) => matches(path, filter));
    const listsAll = paths.length === all.length;
    const count = listsAll ? all.length : `${paths.length} of ${all.length}`;
    const title = name === "committed" ? committed : groups[name].title;

    return {
      name,
      title,
      heading: `${title} (${count})`,
      paths,
      files: listsAll && all.length > 0 ? all : undefined,
    };
  });
}

// The groups collapsed once the group's triangle is pressed, which collapses it, or expands it if
// it's collapsed.
export function toggled(collapsed: SectionName[], name: SectionName): SectionName[] {
  return collapsed.includes(name)
    ? collapsed.filter((other) => other !== name)
    : [...collapsed, name];
}

// What shows in place of a diff while no file is open: nothing until the changes are listed, then
// that there are none, uncommitted or committed, or while what's compared has uncommitted changes,
// `uncommitted`, none of those, or else to open a file.
export function placeholder(changes?: Changes, uncommitted = true): string {
  if (changes === undefined) {
    return "";
  }

  if (order.every((name) => filesIn(changes, name).length === 0)) {
    return "No changes";
  }

  return uncommitted && worktreeGroups.every((name) => changes[name].length === 0)
    ? "No uncommitted changes"
    : "Select a file to see its changes.";
}

// A file as opened from a group. A partly staged file is in two, and shows a different diff in each.
export interface OpenFile {
  group: GroupName;
  path: string;
}

// A group as opened from its heading, which shows the diffs of all the files it lists.
interface OpenGroup {
  group: GroupName;
  path?: undefined;
}

// Files selected in a group, as shift-clicking one of them selects them, which show their diffs as
// a group's files do: two or more, from the one the selection starts at to the one it reaches.
export interface OpenFiles {
  group: GroupName;
  paths: string[];
  path?: undefined;
}

export type Open = OpenFile | OpenGroup | OpenFiles;

// What the sidebar hides: the files whose paths don't have the filter in them, and those of the
// groups collapsed.
export interface Hidden {
  filter: string;
  collapsed: readonly SectionName[];
}

// The file the sidebar lists first, of the groups', with what it hides hidden, which opens once the
// changes are first listed, if it lists any.
export function firstFile(
  changes: Changes,
  { filter, collapsed }: Hidden,
  listing: readonly GroupName[] = order,
): OpenFile | undefined {
  const [first] = listing.flatMap((group) =>
    collapsed.includes(group)
      ? []
      : filesIn(changes, group).flatMap((path) => (matches(path, filter) ? [{ group, path }] : [])),
  );

  return first;
}

// The open file's path, or those of the files selected. None while a group is open.
function openPaths(open: Open): readonly string[] {
  if ("paths" in open) {
    return open.paths;
  }

  return open.path === undefined ? [] : [open.path];
}

// Whether the file the group lists is open, or one of the files selected.
export function isOpen(open: Open | undefined, group: GroupName, path: string): boolean {
  return open?.group === group && openPaths(open).includes(path);
}

// Whether the file the group lists is open, or the one the files selected reach, whose row shows its
// actions always.
export function isReached(open: Open | undefined, group: GroupName, path: string): boolean {
  return open?.group === group && openPaths(open).at(-1) === path;
}

export function isGroupOpen(open: Open | undefined, group: GroupName): boolean {
  return open?.group === group && openPaths(open).length === 0;
}

// The groups the sidebar lists, of those named: each with files, and one without while its view is
// open, as once an action on all its files empties it, so the view keeps its heading.
export function listedGroups(
  changes: Changes,
  names: readonly GroupName[],
  open: Open | undefined,
): GroupName[] {
  return names.filter((name) => filesIn(changes, name).length > 0 || isGroupOpen(open, name));
}

// Whether the diff of the file the group lists is shown: the file is open, or selected, or the group
// is open.
export function isShown(open: Open | undefined, group: GroupName, path: string): boolean {
  return isOpen(open, group, path) || isGroupOpen(open, group);
}

// What's open, as the row of the file the group lists shows it: what's open while the file's diff
// is shown, and otherwise nothing, which the row shows the same, so the row stays the same as other
// files open.
export function rowOpen(open: Open | undefined, group: GroupName, path: string): Open | undefined {
  return isShown(open, group, path) ? open : undefined;
}

// The files a key in the file's row acts on: those selected, if it's one of them, or else it alone.
export function actedOn(open: Open | undefined, { group, path }: OpenFile): readonly string[] {
  return open !== undefined && "paths" in open && isOpen(open, group, path) ? open.paths : [path];
}

// The file the open file or the files selected reach, which Shift+↑/↓ moves on from.
export function reachedFile(open: OpenFile | OpenFiles): string | undefined {
  return openPaths(open).at(-1);
}

// The files from one to another in the group's list, both included: just the file, if they're the
// same one.
function between(
  group: GroupName,
  listed: readonly string[],
  from: string,
  to: string,
): OpenFile | OpenFiles {
  if (from === to) {
    return { group, path: to };
  }

  const start = listed.indexOf(from);
  const end = listed.indexOf(to);
  // None if the files go up the list.
  const down = listed.slice(start, end + 1);

  return { group, paths: down.length > 0 ? down : listed.slice(end, start + 1).toReversed() };
}

// The file a selection in the group starts at and the one it reaches, from what's open: the open
// file, or the first and last of the files selected, while the group lists them.
function endsIn(
  open: Open | undefined,
  group: GroupName,
  listed: readonly string[],
): [string, string] | undefined {
  if (open?.group !== group) {
    return undefined;
  }

  const paths = openPaths(open);
  const start = listed.find((path) => path === paths[0]);
  const end = listed.find((path) => path === paths.at(-1));

  return start === undefined || end === undefined ? undefined : [start, end];
}

// What's open once the file, of those its group lists, is shift-clicked: the files from the open
// one, or from the one the selection starts at, to it. Just the file if neither is in its group.
export function selectedTo(
  open: Open | undefined,
  file: OpenFile,
  listed: readonly string[],
): OpenFile | OpenFiles {
  const [start] = endsIn(open, file.group, listed) ?? [file.path];

  return between(file.group, listed, start, file.path);
}

// What's open once Shift+↓ (1) or Shift+↑ (-1) is pressed with focus in the file's row, of those its
// group lists: the files from the open one, or from the one the selection starts at, to the file
// after or before the one it reaches, or else from the file with focus. Past either end of the list,
// what was.
export function selectedBy(
  open: Open | undefined,
  file: OpenFile,
  listed: readonly string[],
  step: 1 | -1,
): OpenFile | OpenFiles {
  const [start, end] = endsIn(open, file.group, listed) ?? [file.path, file.path];

  return between(file.group, listed, start, listed[listed.indexOf(end) + step] ?? end);
}

// What opens once ↓ (1) or ↑ (-1) is pressed with focus in the file's row: the file the sidebar
// lists after it or before it, from the files of one of its groups it shows them of to the next's.
// None past either end, or if the sidebar doesn't list the file.
export function listedBy(
  sidebar: readonly SidebarGroup[],
  collapsed: readonly SectionName[],
  file: OpenFile,
  step: 1 | -1,
): OpenFile | undefined {
  const listed = sidebar
    .filter(({ name }) => !collapsed.includes(name))
    .flatMap(({ name, paths }) => paths.map((path) => ({ group: name, path })));

  const index = listed.findIndex(({ group, path }) => group === file.group && path === file.path);

  return index === -1 ? undefined : listed[index + step];
}

// Those of the files that the sidebar lists under the filter.
export function underFilter<File extends { path: string }>(
  files: readonly File[],
  filter: string,
): File[] {
  return files.filter(({ path }) => matches(path, filter));
}

// The files of the group's read that the sidebar lists under the filter, each with its diff or why
// it can't be read.
export function listedFiles(read: GroupRead, filter: string): GroupRead["files"] {
  return underFilter(read.files, filter);
}

// The file's diff, if the group's read could read it.
export function diffOf(file: GroupRead["files"][number]): Diff | undefined {
  return "error" in file ? undefined : file;
}

// What's open of what was, once its group lists the files: the group, or the open file or all the
// files selected while it lists them, or else those of them it lists. None if it lists none of them.
function stillOpen(open: Open, listed: readonly string[]): Open | undefined {
  const paths = openPaths(open);
  const kept = paths.filter((path) => listed.includes(path));

  if (kept.length === paths.length) {
    return open;
  }

  const [first, ...rest] = kept;

  if (first === undefined) {
    return undefined;
  }

  return rest.length === 0
    ? { group: open.group, path: first }
    : { group: open.group, paths: kept };
}

// What opens once the changes are first listed, from what the tab showed before Paseo reloaded:
// what's still open of it, or else the first file the sidebar lists, as when nothing was shown.
export function reopened(
  shown: Open | undefined,
  changes: Changes,
  hidden: Hidden,
): Open | undefined {
  return (
    (shown === undefined ? undefined : stillOpen(shown, filesIn(changes, shown.group))) ??
    firstFile(changes, hidden)
  );
}

// The file that opens once the files at the paths leave their group, from the lists before and
// after, of those the sidebar lists under the filter: the next file in the group's list before that
// it still lists, after the last of them, or else the closest one before it, or else the first one
// it lists now. A group collapsed is moved on in all the same, as it hides its files only to tidy
// the sidebar, while the filter picks the files worked on. Once the group lists none, the first file
// the sidebar lists in a group after it, with what it hides hidden, or else the first it lists, as
// on opening Better Diff. None if it lists none. From the worktree's groups, it's the uncommitted
// changes that are worked through, so never one of the committed files.
function movedOn(
  group: GroupName,
  paths: readonly string[],
  before: Changes,
  after: Changes,
  hidden: Hidden,
): OpenFile | undefined {
  const previous = filesIn(before, group);
  const last = Math.max(...paths.map((path) => previous.indexOf(path)));
  const listed = filesIn(after, group).filter((path) => matches(path, hidden.filter));

  // Searched after the files that follow the last one, which are gone by then, the reversed list
  // finds the closest one before it.
  const path = [...previous.slice(last + 1), ...previous.toReversed(), ...listed].find(
    (candidate) => listed.includes(candidate),
  );

  if (path !== undefined) {
    return { group, path };
  }

  // The worktree's groups after the group, in the sidebar's order: none after the committed files.
  const later = worktreeGroups.slice(order.indexOf(group) + 1);

  return firstFile(after, hidden, later) ?? firstFile(after, hidden, worktreeGroups);
}

// What to show once the changes are listed, from what was open and the lists before, if they were
// listed before, and after. Once they're first listed, what's still open of what the tab showed
// before Paseo reloaded, or else the first file the sidebar lists, with what it hides hidden. After
// that, as after an action, the open group, or the open file or those of the files selected that
// its group still lists. Otherwise the next file in the group's list before that it still lists
// under the filter, after the last of them, or else the closest one before it, or else the first
// one it lists now, or once it lists none, the first file the sidebar lists in a group after it, or
// else the first it lists. None if it lists none, or nothing was open.
export function openAfter(
  open: Open | undefined,
  before: Changes | undefined,
  after: Changes,
  hidden: Hidden,
): Open | undefined {
  if (before === undefined) {
    return reopened(open, after, hidden);
  }

  if (open === undefined) {
    return undefined;
  }

  const kept = stillOpen(open, filesIn(after, open.group));

  if (kept !== undefined) {
    return kept;
  }

  return movedOn(open.group, openPaths(open), before, after, hidden);
}

// The file that opens once the open file leaves its group, as after an action on it, whose diff is
// worth reading before then. None unless a file is open, not a group or files selected, and there's
// another to move on to.
export function fileAfter(
  open: Open | undefined,
  hidden: Hidden,
  changes?: Changes,
): OpenFile | undefined {
  if (open?.path === undefined || changes === undefined) {
    return undefined;
  }

  const { group, path } = open;

  return movedOn(
    group,
    [path],
    changes,
    { ...changes, [group]: filesIn(changes, group).filter((other) => other !== path) },
    hidden,
  );
}
