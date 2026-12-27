import type { CommittedFile } from "../shared/comparison";
import { headingSelected } from "./commit-keys";
import { commitSections } from "./commit-lists";
import type { CommitSection } from "./commit-lists";
import { betweenRead, committedOf } from "./committed-files";
import type { Between, Committed, Narrowing, SinceReview } from "./committed-files";
import type { Comparison } from "./comparison";
import { listedGroups, placeholder, sidebarGroups, worktreeGroups } from "./groups";
import type { Changes, CommitGroup, GroupName, Open, SidebarGroup, WorktreeGroup } from "./groups";
import type { SidebarTargets } from "./panel-keys";
import type { Opens } from "./review-list";
import { narrowingRead } from "./selected-read";
import type { SelectedCommits } from "./selected-read";
import {
  commitsSelected,
  endsOf,
  groupsShown,
  hasTabs,
  sameSelected,
  selectedOf,
  uncommittedCount,
} from "./selecting";
import type { Uncommitted } from "./selecting";
import type { Narrowed, Selected, SidebarTab } from "./tab-state";

// The uncommitted changes of a head other than the worktree.
const noChanges: Pick<Changes, WorktreeGroup> = { modified: [], untracked: [], staged: [] };

// The files each group lists, of those the sidebar has: the worktree's, and the committed ones.
function listingOf(
  changes: Changes,
  names: readonly GroupName[],
  committed: readonly CommittedFile[],
): Changes {
  return {
    modified: names.includes("modified") ? changes.modified : [],
    untracked: names.includes("untracked") ? changes.untracked : [],
    staged: names.includes("staged") ? changes.staged : [],
    committed: names.includes("committed") ? committed.map(({ path }) => path) : [],
  };
}

// What the sidebar lists, and the view shows, of a comparison: the commits it lists and the
// committed files as read together, so that the files listed are those of the commits the
// comparison is between, with the worktree's changes as last listed.
export interface Compared {
  // None where the comparison can't be read, or the commit selected can't be at first, which leaves
  // the worktree's groups.
  comparison: Comparison | undefined;
  // What's selected in Commits, which Files lists: the uncommitted changes, where nothing else can
  // be.
  selected: Selected;
  // The groups of files the sidebar has, and the files each lists.
  names: readonly GroupName[];
  listing: Changes;
  // The worktree's uncommitted changes, whatever Files lists.
  uncommitted: Uncommitted;
  sections: readonly CommitSection[];
  committed: Committed | undefined;
  // How many files changed since the last review of the worktree, where there's one to tell by.
  sinceReview: number | undefined;
}

// What's read of something, as its query has it: whether it's still being read, what was read, if
// anything, and why it couldn't be read, if it couldn't.
export interface Read<Data> {
  isPending: boolean;
  data: Data | undefined;
  error: Error | null;
}

// What's read of the commits a tab compares, each once it is: the comparison, which may not be,
// what narrows the committed files, as read of the commit the tab keeps selected, which may not be
// either, and those files. And what the tab keeps selected in Commits, until it starts with
// something.
export interface Reads {
  comparison: Read<Comparison>;
  narrowing: Read<Narrowing>;
  files: Pick<Read<readonly CommittedFile[]>, "isPending" | "data">;
  selected: Selected | undefined;
}

// What narrows the committed files, as read of what the tab keeps selected: the commit or the range
// of commits, or the changes since the last review.
export function narrowingReadOf(
  narrowed: Narrowed | undefined,
  commits: Read<SelectedCommits>,
  since: Read<SinceReview | null>,
): Read<Narrowing> {
  const { isPending, error } = narrowed === "sinceReview" ? since : commits;

  return {
    isPending,
    data: narrowingRead(narrowed, { commits: commits.data, since: since.data }),
    error,
  };
}

// The commits a tab compares, all as read together, so that the commits listed and the committed
// files are of one comparison, and of what was selected in Commits as they were read. Or why they
// can't be read, which leaves the worktree's groups.
export type CommitsRead =
  | {
      comparison: Comparison;
      selected: Selected | undefined;
      sections: readonly CommitSection[];
      committed: Committed;
    }
  | { comparison: undefined; failed: Error | null };

// What shows of the commits a tab compares, from what's read of them: what's `read`, once it's all
// read together, and what read before stays shown in place of, while more is read, or the commit
// selected can't be read again, as it may be there still. And what shows `otherwise`, while
// nothing read before is: that they can't be read, where the commit selected can't be.
export interface CommitsShown {
  read: CommitsRead | undefined;
  otherwise: CommitsRead | undefined;
}

const reading: CommitsShown = { read: undefined, otherwise: undefined };

// What shows of the commits a tab compares, from what's read of them, where the committed files
// can't be read, as none.
export function commitsReadOf({ comparison, narrowing, files, selected }: Reads): CommitsShown {
  if (comparison.isPending) {
    return reading;
  }

  if (comparison.data === undefined) {
    return { read: { comparison: undefined, failed: comparison.error }, otherwise: undefined };
  }

  if (narrowing.isPending) {
    return reading;
  }

  if (narrowing.data === undefined) {
    return { read: undefined, otherwise: { comparison: undefined, failed: narrowing.error } };
  }

  if (files.isPending) {
    return reading;
  }

  return {
    read: {
      comparison: comparison.data,
      selected,
      sections: commitSections(comparison.data),
      committed: committedOf(comparison.data, narrowing.data, files.data ?? []),
    },
    otherwise: undefined,
  };
}

// The worktree's uncommitted changes, of those listed.
function uncommittedOf({ modified, untracked, staged, head }: Uncommitted): Uncommitted {
  return { modified, untracked, staged, head };
}

// What the tab compares, once the worktree's changes and its commits are read, each as last read:
// where the commits can't be read, the worktree's changes still show.
export function comparedOf(
  changes: Uncommitted | undefined,
  commits: CommitsRead | undefined,
  sinceReview?: number,
): Compared | undefined {
  if (changes === undefined || commits === undefined) {
    return undefined;
  }

  if (commits.comparison === undefined) {
    return {
      comparison: undefined,
      selected: "uncommitted",
      names: worktreeGroups,
      listing: {
        modified: changes.modified,
        untracked: changes.untracked,
        staged: changes.staged,
        committed: [],
      },
      uncommitted: uncommittedOf(changes),
      sections: [],
      committed: undefined,
      sinceReview: undefined,
    };
  }

  const shown = selectedOf(commits.selected, commits.comparison, changes);
  const names = groupsShown(shown);

  return {
    comparison: commits.comparison,
    selected: shown,
    names,
    listing: listingOf(changes, names, commits.committed.files),
    uncommitted: uncommittedOf(changes),
    sections: commits.sections,
    committed: commits.committed,
    sinceReview,
  };
}

// The sidebar's groups of files, of what the tab compares, under the filter: those with files, and
// the one whose view is open. None until it's read.
export function groupsOf(
  compared: Compared | undefined,
  filter: string,
  open?: Open,
): SidebarGroup[] {
  return compared === undefined
    ? []
    : sidebarGroups(
        compared.listing,
        filter,
        listedGroups(compared.listing, compared.names, open),
        compared.committed?.title,
      );
}

// What the sidebar has above its filter, of the commits the tab compares: the bar that names
// what's compared, why they can't be read, or nothing, until they're read.
export type BarShown =
  | { kind: "bar"; comparison: Comparison }
  | { kind: "failed"; message: string }
  | { kind: "none" };

export function barShown(commits?: CommitsRead): BarShown {
  if (commits === undefined) {
    return { kind: "none" };
  }

  if (commits.comparison !== undefined) {
    return { kind: "bar", comparison: commits.comparison };
  }

  return commits.failed === null
    ? { kind: "none" }
    : { kind: "failed", message: commits.failed.message };
}

// The groups of commits of what the tab compares: those with commits, and one without while its
// heading is selected, as a group of files is listed while its view is open. None until it's read.
export function sectionsOf(compared: Compared | undefined): readonly CommitSection[] {
  return compared === undefined
    ? []
    : compared.sections.filter(
        ({ group, empty }) => !empty || headingSelected(group, compared.selected),
      );
}

// The commit selected in the group of commits, or both ends of the range of them that is, by their
// hashes, where the group lists them, as read: none while they're read, or once it no longer does.
export function selectedListedIn(
  compared: Compared | undefined,
  group: CommitGroup,
): readonly string[] {
  if (compared?.committed === undefined) {
    return [];
  }

  const selected = commitsSelected(compared.selected);

  if (selected?.group !== group || !sameSelected(compared.committed.selected, selected)) {
    return [];
  }

  const { anchor, reached } = endsOf(selected);

  return [anchor, reached];
}

// Whether what the tab compares has a head other than the worktree, which has no uncommitted
// changes, once the comparison is read.
function otherHead(compared: Compared): boolean {
  return compared.comparison !== undefined && compared.comparison.head !== null;
}

// The files each group can list, of what the tab compares, whatever's selected: the uncommitted
// ones, while the head is the worktree, and the committed ones, as read, where the comparison can
// be.
export function listable(compared: Compared): Changes {
  const { modified, untracked, staged } = otherHead(compared) ? noChanges : compared.uncommitted;

  return {
    modified,
    untracked,
    staged,
    committed: compared.committed?.files.map(({ path }) => path) ?? [],
  };
}

// What shows in place of a diff while no file is open: nothing until the changes are listed, then
// that there are none, uncommitted or committed, or none uncommitted, but for a head other than the
// worktree, which has none, or else to open a file.
export function placeholderOf(compared?: Compared): string {
  return compared === undefined ? "" : placeholder(listable(compared), !otherHead(compared));
}

// Whether what the tab compares takes comments: unless its head is another than the worktree, which
// no agent in the workspace is at work on.
function takesComments(compared: Compared | undefined): boolean {
  return compared === undefined || !otherHead(compared);
}

// What the diffs of the branch's committed files go between, of what the tab compares, as a comment
// pressed in the review opens one of them where the uncommitted changes haven't its file: from where
// the comparison starts to HEAD, while it takes comments. None where the comparison starts nowhere.
export function branchBetween(compared: Compared | undefined): Between | undefined {
  return takesComments(compared) ? betweenRead(compared?.comparison, { kind: "all" }) : undefined;
}

// The files a comment pressed in the review opens one of, of what the tab compares, once the
// uncommitted changes are listed: those the worktree's groups list, and as COMMITTED FILES, the
// branch's, given, with where their diffs go from. None while the head is another than the worktree.
export function reviewOpens(
  compared: Compared | undefined,
  changes: Pick<Changes, WorktreeGroup> | undefined,
  branch: readonly string[],
): Opens | undefined {
  return takesComments(compared) && changes !== undefined
    ? {
        modified: changes.modified,
        untracked: changes.untracked,
        staged: changes.staged,
        committed: branch,
        from: branchBetween(compared)?.from,
      }
    : undefined;
}

const noPending: ReadonlyMap<string, number> = new Map();

// The comments pending on each of the files the sidebar lists, of those counted, by path, of what
// the tab compares: none while the head is another than the worktree.
export function pendingShown(
  compared: Compared | undefined,
  pending: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  return takesComments(compared) ? pending : noPending;
}

// The sidebar as keys show it: what shows one of its tabs, whether it's hidden, and what hides it or
// shows it.
interface SidebarShowing {
  onTab: (tab: SidebarTab) => void;
  hidden: boolean;
  onHidden: (hidden: boolean) => void;
}

// What keys show the sidebar's tabs with, of what the tab compares: either tab, while the sidebar
// has them, which `onTab` shows, and without them, Files only, as it then lists what Files does,
// showing the sidebar too where it's hidden, as what they show is in it; and what hides the
// sidebar, or shows it again.
export function tabTargets(
  compared: Compared | undefined,
  { onTab, hidden, onHidden }: SidebarShowing,
): SidebarTargets {
  return {
    show: (tab) => {
      const tabbed = hasTabs(compared?.comparison);
      const shown = tabbed || tab === "files";

      if (tabbed) {
        onTab(tab);
      }

      if (shown) {
        onHidden(false);
      }

      return shown;
    },
    toggle: () => {
      onHidden(!hidden);
    },
  };
}

// The files each group lists, of what the tab compares, once it's read.
export function listingIn(compared: Compared | undefined): Changes | undefined {
  return compared?.listing;
}

// The comparison, of what the tab compares, once it's read, where it can be.
export function comparisonIn(compared: Compared | undefined): Comparison | undefined {
  return compared?.comparison;
}

// The committed files, of what the tab compares, once it's read, where the comparison can be.
export function committedIn(compared: Compared | undefined): Committed | undefined {
  return compared?.committed;
}

// Which of the sidebar's tabs shows, of the one the tab keeps showing, while it has them.
export function tabShown(compared: Compared | undefined, tab: SidebarTab): SidebarTab | undefined {
  return hasTabs(compared?.comparison) ? tab : undefined;
}

// How many files the uncommitted changes change, while Commits has their row: while the head is
// the worktree.
export function uncommittedListed(compared: Compared | undefined): number | undefined {
  return compared?.comparison?.head === null ? uncommittedCount(compared.uncommitted) : undefined;
}

// How many files changed since the last review, while Commits has the row of those changes: while
// the head is the worktree, and there's a review to tell by.
export function sinceReviewListed(compared: Compared | undefined): number | undefined {
  return compared?.comparison?.head === null ? compared.sinceReview : undefined;
}
