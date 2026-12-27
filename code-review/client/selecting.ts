import { headOf } from "./comparison";
import type { Comparison } from "./comparison";
import { worktreeGroups } from "./groups";
import type { Changes, GroupName, WorktreeGroup } from "./groups";
import type { Narrowed, RangeIn, Selected, SelectedIn, SidebarTab } from "./tab-state";

// What each of the sidebar's tabs is called.
export const tabNames: Record<SidebarTab, string> = { files: "Files", commits: "Commits" };

// What the sidebar's tab is called, with what its dot tells, while it has one: that there are
// uncommitted changes Files doesn't list.
export function tabLabel(tab: SidebarTab, dot: boolean): string {
  return dot ? `${tabNames[tab]}, uncommitted changes` : tabNames[tab];
}

// Whether the sidebar's tab has a dot after its name, of the two, while the other shows: Commits,
// while Files shows and there are uncommitted changes it doesn't list, which Commits has the row
// of. Not while Commits shows itself, as the row is there to see.
export function tabDot(tab: SidebarTab, shown: SidebarTab, unlisted: boolean): boolean {
  return tab === "commits" && shown === "files" && unlisted;
}

// What shows under the sidebar's tab once the pointer rests on it: the key that shows it, if it
// has one, and what its dot tells, while it has one. Nothing under the tab that shows, where the
// pointer rests once a press has shown it, so its key doesn't cover what it lists, as the base's
// name in Commits.
export function tabTip(
  shortcut: string | undefined,
  dot: boolean,
  shown: boolean,
): string | undefined {
  if (shown) {
    return undefined;
  }

  if (!dot) {
    return shortcut;
  }

  return shortcut === undefined ? "Uncommitted changes" : `${shortcut} \u00B7 Uncommitted changes`;
}

// The worktree's uncommitted changes, as listed, with the commit HEAD was at then, if it had one.
export type Uncommitted = Pick<Changes, WorktreeGroup> & { head: string | null };

// How many files the uncommitted changes change, each counted once, though a partly staged file is
// in two of the worktree's groups.
export function uncommittedCount(
  changes: Readonly<Record<WorktreeGroup, readonly string[]>>,
): number {
  return new Set(worktreeGroups.flatMap((group) => changes[group])).size;
}

// How many files changes change, as their row says at its end.
function filesCount(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}

// What the row of the uncommitted changes says: that they're there, with how many files they
// change at its end, or that there are none.
export function uncommittedText(count: number): { label: string; files: string | undefined } {
  return count === 0
    ? { label: "No uncommitted changes", files: undefined }
    : { label: "Uncommitted changes", files: filesCount(count) };
}

// What the row of the changes since the last review says, as that of the uncommitted changes does.
export function sinceReviewText(count: number): { label: string; files: string | undefined } {
  return count === 0
    ? { label: "No changes since last review", files: undefined }
    : { label: "Changes since last review", files: filesCount(count) };
}

// Whether there are uncommitted changes that Files doesn't list as such, as while something else is
// selected in Commits, given how many files they change, while Commits has their row.
export function uncommittedUnlisted(
  count: number | undefined,
  selected: Selected | undefined,
): boolean {
  return (count ?? 0) > 0 && selected !== "uncommitted";
}

// What narrows the committed files, of what's selected in Commits: nothing while it's the
// uncommitted changes, or all the head's commits.
export function narrowedOf(selected: Selected | undefined): Narrowed | undefined {
  return selected === "uncommitted" || selected === "commits" ? undefined : selected;
}

// The commit or the range of commits selected in Commits, if one is.
export function commitsSelected(selected: Selected | undefined): SelectedIn | RangeIn | undefined {
  return selected === "uncommitted" ||
    selected === "sinceReview" ||
    selected === "commits" ||
    selected === "newOnBase"
    ? undefined
    : selected;
}

// The commits that what's selected goes from and to, by their hashes: of a commit, itself.
export function endsOf(selected: SelectedIn | RangeIn): Pick<RangeIn, "anchor" | "reached"> {
  return "hash" in selected
    ? { anchor: selected.hash, reached: selected.hash }
    : { anchor: selected.anchor, reached: selected.reached };
}

// Whether what's selected in Commits, if anything, is the other: the same commit or range, by its
// group and its ends, or else the same of the rest.
export function sameSelected(selected: Selected | undefined, other: Selected): boolean {
  const commits = commitsSelected(selected);
  const otherCommits = commitsSelected(other);

  if (commits === undefined || otherCommits === undefined) {
    return selected === other;
  }

  const ends = endsOf(commits);
  const otherEnds = endsOf(otherCommits);

  return (
    commits.group === otherCommits.group &&
    ends.anchor === otherEnds.anchor &&
    ends.reached === otherEnds.reached
  );
}

// Whether the sidebar has its tabs: while the comparison is read, and its head has a commit, and so
// commits to list.
export function hasTabs(comparison: Comparison | undefined): boolean {
  return comparison !== undefined && headOf(comparison).commit !== null;
}

// What's selected in Commits, of what the tab keeps selected, once the comparison is read, where it
// can be. Without tabs, the uncommitted changes, as all the sidebar lists. With a head other than
// the worktree, which has none, COMMITS's heading in their place, and in place of the changes since
// the last review, which was of the worktree. Until the tab starts with something, the uncommitted
// changes, or where there are none and the branch has commits, COMMITS's heading, so the work an
// agent committed shows.
export function selectedOf(
  kept: Selected | undefined,
  comparison: Comparison | undefined,
  uncommitted: Readonly<Record<WorktreeGroup, readonly string[]>>,
): Selected {
  if (comparison === undefined || headOf(comparison).commit === null) {
    return "uncommitted";
  }

  if (comparison.head !== null) {
    return kept === undefined || kept === "uncommitted" || kept === "sinceReview"
      ? "commits"
      : kept;
  }

  if (kept !== undefined) {
    return kept;
  }

  return uncommittedCount(uncommitted) === 0 && comparison.ahead > 0 ? "commits" : "uncommitted";
}

// The groups of files the sidebar lists, of what's selected in Commits: the worktree's, or the
// committed files.
export function groupsShown(selected: Selected): readonly GroupName[] {
  return selected === "uncommitted" ? worktreeGroups : ["committed"];
}

// The worktree as seen once its changes are listed at the commit the comparison has its HEAD at:
// that commit, and whether anything's uncommitted. None while HEAD has no commit, the head isn't the
// worktree, or the two were read at different commits, as one is read before the other once HEAD
// moves.
export interface Seen {
  head: string;
  uncommitted: boolean;
}

export function seenOf(
  uncommitted: Uncommitted,
  comparison: Comparison | undefined,
): Seen | undefined {
  const head = comparison?.head === null ? comparison.worktree.commit : null;

  return head === null || head !== uncommitted.head
    ? undefined
    : { head, uncommitted: uncommittedCount(uncommitted) > 0 };
}

// Whether the worktree's seen as it was seen before.
export function seenAgain(seen: Seen, before?: Seen): boolean {
  return seen.head === before?.head && seen.uncommitted === before.uncommitted;
}

// Whether HEAD moved since the worktree was seen before, leaving nothing uncommitted where something
// was, as once an agent commits all its work.
export function committedAway(before: Seen | undefined, seen: Seen): boolean {
  return (
    before !== undefined && before.uncommitted && !seen.uncommitted && seen.head !== before.head
  );
}
