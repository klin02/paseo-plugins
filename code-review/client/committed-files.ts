import { listedAt, mostCommittedFiles } from "../shared/comparison";
import type { CommittedFile } from "../shared/comparison";
import type { ReviewedWorktree } from "../shared/review";
import { headOf } from "./comparison";
import type { Comparison, SelectedCommit, SelectedRange } from "./comparison";
import { groups, underFilter } from "./groups";
import type { CommitGroup, GroupName, OpenFile } from "./groups";
import { commitsOf } from "./refresh";
import type { RangeIn, Selected } from "./tab-state";

// The changes since the last review, as they're read: of the worktree it was sent of, from its tree,
// but with each file marked as reviewed since as it was marked, to the tree of the worktree as it is
// now.
export interface SinceReview {
  reviewed: ReviewedWorktree;
  from: string;
  now: string;
}

// What narrows the committed files, once what's selected is read: nothing, all that's new on the
// base, the commit or the range of commits, which its group still lists, or what's changed since
// the last review, whether or not it's committed.
export type Narrowing =
  | { kind: "all"; commit?: undefined; commits?: undefined; reviewed?: undefined }
  | { kind: "newOnBase"; commit?: undefined; commits?: undefined; reviewed?: undefined }
  | {
      kind: "commit";
      group: CommitGroup;
      commit: SelectedCommit;
      commits?: undefined;
      reviewed?: undefined;
    }
  | {
      kind: "range";
      selected: RangeIn;
      commits: SelectedRange;
      commit?: undefined;
      reviewed?: undefined;
    }
  | ({ kind: "sinceReview"; commit?: undefined; commits?: undefined } & SinceReview);

// The commits a committed diff goes between, or the trees of the worktree as it was reviewed, and as
// it is now: from none, every file the other has is new.
export interface Between {
  from: string | null;
  to: string;
}

// What the diffs of the files changed since the last review go between, once it's read, if there's
// a worktree reviewed to read them from: the worktree as it was then, or as its files were marked
// since, and as it is now.
export function betweenReviews(since: SinceReview | null | undefined): Between | undefined {
  return since ? { from: since.from, to: since.now } : undefined;
}

// What the diffs of a range of commits go between: from its older end's first parent, or from none
// where it's a root commit, to its newer end.
export function rangeBetween({ parent, newer }: SelectedRange): Between {
  return { from: parent?.hash ?? null, to: newer.hash };
}

// What the committed files' diffs go between, as narrowed: a commit's, from its first parent to it,
// a range's, from its older end's first parent to its newer end, those since the last review, from
// the worktree as it was then to what it is now, and else from where the comparison starts, to the
// head, or to the base for what's new on it. None where the comparison starts nowhere, as without a
// base or common history.
function betweenOf(comparison: Comparison, narrowing: Narrowing): Between | undefined {
  if (narrowing.kind === "commit") {
    return { from: narrowing.commit.parent, to: narrowing.commit.hash };
  }

  if (narrowing.kind === "range") {
    return rangeBetween(narrowing.commits);
  }

  if (narrowing.kind === "sinceReview") {
    return betweenReviews(narrowing);
  }

  const { mergeBase, base } = comparison;
  const to = narrowing.kind === "all" ? headOf(comparison).commit : (base?.commit ?? null);

  return mergeBase === null || to === null ? undefined : { from: mergeBase, to };
}

// What lists the files that differ between two commits, as commits.files does.
type ListFiles = (input: Between & { directory: string }) => Promise<{ files: CommittedFile[] }>;

// A query of the files that differ between two commits.
interface FilesQuery {
  queryKey: (string | undefined)[];
  queryFn: () => Promise<CommittedFile[]>;
  staleTime: number;
}

// The query of the files that differ between the commits the committed files' diffs go between, in
// the directory's repository, none where they go between nothing: the same for every view that
// lists them, so that one read serves them all, and of the directory's commits, as every query
// that's read again only once those may have changed is, and never for having been read long ago.
export function committedFilesQuery(
  directory: string,
  between: Between | undefined,
  listFiles: ListFiles,
): FilesQuery {
  return {
    queryKey: [...commitsOf(directory), "committed files", JSON.stringify(between)],
    queryFn: async () => {
      if (between === undefined) {
        return [];
      }

      const listed = await listFiles({ directory, ...between });

      return listed.files;
    },
    staleTime: Infinity,
  };
}

// What the committed files' group is called, as narrowed.
function committedTitle(narrowing: Narrowing): string {
  if (narrowing.kind === "commit") {
    return `FILES IN ${narrowing.commit.short}`;
  }

  if (narrowing.kind === "range") {
    return `FILES IN ${narrowing.commits.commits.length} COMMITS`;
  }

  if (narrowing.kind === "sinceReview") {
    return "SINCE LAST REVIEW";
  }

  return narrowing.kind === "all" ? groups.committed.title : "FILES NEW ON BASE";
}

// What the committed files' view says while it lists none, as narrowed.
function emptyCommitted(comparison: Comparison, narrowing: Narrowing): string {
  const { base, mergeBase, ahead, behind } = comparison;

  if (narrowing.kind === "commit" || narrowing.kind === "range") {
    return "No changes";
  }

  if (narrowing.kind === "sinceReview") {
    return "No changes since the last review";
  }

  if (base === null) {
    return "No base branch";
  }

  if (mergeBase === null) {
    return "No common history";
  }

  if (narrowing.kind === "newOnBase") {
    return behind === 0 ? `No new commits on ${base.name}` : "No changes";
  }

  return ahead === 0 ? `No commits since ${base.name}` : "No changes";
}

// How many commits there are, as it's written.
function commitsText(count: number): string {
  return count === 1 ? "1 commit" : `${count} commits`;
}

// What the committed files' view says above them of the commits they're the files of, while neither
// commits nor the changes since the last review are selected, whose bars say it: the head's since it
// left the base, or what's new on the base since, by the names of the two and how many commits they
// are, so that neither view is taken for the other. Nothing where there are none, which the view
// says in their place.
function rangeOf(comparison: Comparison, narrowing: Narrowing): string | undefined {
  const { base, mergeBase, ahead, behind } = comparison;

  if (
    (narrowing.kind !== "all" && narrowing.kind !== "newOnBase") ||
    base === null ||
    mergeBase === null
  ) {
    return undefined;
  }

  const head = headOf(comparison).name;

  if (narrowing.kind === "newOnBase") {
    return behind === 0
      ? undefined
      : `New on ${base.name} since ${head} \u00B7 ${commitsText(behind)}`;
  }

  return ahead === 0 ? undefined : `${head} since ${base.name} \u00B7 ${commitsText(ahead)}`;
}

// Which of the versions of a file that can be marked as reviewed the committed files' diffs go to,
// as narrowed: the commit HEAD is at's, of all the head's commits while the head is the worktree,
// and the worktree's, of the changes since the last review. None of commits selected, whose files
// newer ones may have changed since, of what's new on the base, or of another head, which aren't the
// workspace's to review file by file.
function markedVersionOf(
  narrowing: Narrowing,
  commentable: boolean,
): "head" | "worktree" | undefined {
  if (narrowing.kind === "sinceReview") {
    return "worktree";
  }

  return narrowing.kind === "all" && commentable ? "head" : undefined;
}

// The committed files, as the sidebar lists them and the view shows their diffs.
export interface Committed {
  title: string;
  // What their view says while there are none.
  empty: string;
  // What their view says above them of the commits they're the files of, while none is selected and
  // there are some.
  range: string | undefined;
  // What their diffs go between, if anything.
  between: Between | undefined;
  // What their view shows, which tells it apart from views of others: the same while the commits
  // their diffs go between move, as HEAD does once an agent commits, so that the view stays where
  // it is as their diffs change.
  view: string;
  // Whether their diffs are read with how the review numbers their lines, so that those HEAD has
  // can be commented on: while the head is the worktree, which an agent in the workspace works on,
  // and they go to one of HEAD's commits, rather than to one of the base's that it hasn't.
  commentable: boolean;
  // Which of the versions of a file that can be marked as reviewed their diffs go to, while they can
  // be.
  markedVersion: "head" | "worktree" | undefined;
  files: readonly CommittedFile[];
  // The commit selected, if one is, whose bar shows above its files.
  commit: SelectedCommit | undefined;
  // The range of commits selected, if one is, whose bar shows above its files.
  commits: SelectedRange | undefined;
  // The worktree reviewed, while they're the files changed since, committed or not, whose bar shows
  // above them, and whose diffs go to the worktree as it is now, so that its lines can be commented
  // on.
  reviewed: ReviewedWorktree | undefined;
  // What's selected in Commits that they're the files of: a commit, a range of them, all that's new
  // on the base, what changed since the last review, or all the head's commits.
  selected: Selected;
}

// What a view of the committed files of the commit with the hash shows.
function commitView(hash: string): string {
  return JSON.stringify(["commit", hash]);
}

// What a view of the committed files shows, as narrowed: the commit selected, by its hash, or the
// range of commits, by its ends', or the changes since the last review, by the worktree reviewed,
// which stays as the worktree changes, or else all the head's commits or all that's new on the base,
// of the base and the head as picked, by their names, which stay as they are while the branches they
// name move.
function viewOf({ picked }: Comparison, narrowing: Narrowing): string {
  if (narrowing.kind === "commit") {
    return commitView(narrowing.commit.hash);
  }

  if (narrowing.kind === "range") {
    const { older, newer } = narrowing.commits;

    return JSON.stringify([narrowing.kind, older.hash, newer.hash]);
  }

  return JSON.stringify([
    narrowing.kind,
    narrowing.kind === "sinceReview" ? narrowing.reviewed : picked,
  ]);
}

// What's selected in Commits that the committed files are the files of, as narrowed.
function selectionOf(narrowing: Narrowing): Selected {
  if (narrowing.kind === "commit") {
    return { group: narrowing.group, hash: narrowing.commit.hash };
  }

  if (narrowing.kind === "range") {
    return narrowing.selected;
  }

  return narrowing.kind === "all" ? "commits" : narrowing.kind;
}

// Whether the committed files' diffs, as narrowed, go to one of the head's commits: all of its own,
// or one of them selected, or a range of them.
function goesToHeads(narrowing: Narrowing): boolean {
  if (narrowing.kind === "range") {
    return narrowing.selected.group === "commits";
  }

  return narrowing.kind === "commit" ? narrowing.group === "commits" : narrowing.kind === "all";
}

export function committedOf(
  comparison: Comparison,
  narrowing: Narrowing,
  files: readonly CommittedFile[],
): Committed {
  const between = betweenOf(comparison, narrowing);
  const commentable = comparison.head === null && goesToHeads(narrowing);

  return {
    title: committedTitle(narrowing),
    empty: emptyCommitted(comparison, narrowing),
    range: rangeOf(comparison, narrowing),
    between,
    view: viewOf(comparison, narrowing),
    commentable,
    markedVersion: markedVersionOf(narrowing, commentable),
    files,
    commit: narrowing.commit,
    commits: narrowing.commits,
    reviewed: narrowing.reviewed,
    selected: selectionOf(narrowing),
  };
}

// What a view of files of the group shows, as what's selected in Commits that lists them: the
// uncommitted changes, for one of the worktree's groups, and for the committed files, what they're
// the files of, once they're read.
export function viewShows(group: GroupName, committed?: Committed): Selected | undefined {
  return group === "committed" ? committed?.selected : "uncommitted";
}

// The committed files a view shows, and how many it leaves out.
interface Viewed {
  shown: CommittedFile[];
  left: number;
}

function viewed(files: readonly CommittedFile[], most: number): Viewed {
  return { shown: files.slice(0, most), left: Math.max(0, files.length - most) };
}

// The committed files whose diffs a view shows: those selected, at the paths, whatever the filter,
// or else those the sidebar lists under the filter, the first so many, in the order it lists them,
// and how many it leaves out.
export function committedView(
  committed: Pick<Committed, "files"> | undefined,
  selected: readonly string[] | undefined,
  filter: string,
): Viewed {
  const files = committed?.files ?? [];

  const listed =
    selected === undefined
      ? underFilter(files, filter)
      : files.filter(({ path }) => selected.includes(path));

  return viewed(listed, mostCommittedFiles);
}

// What a view says of the files it leaves out, and where they are.
export function leftOutText(left: number): string {
  return left === 1
    ? "1 more file: open it from the file list"
    : `${left} more files: open them from the file list`;
}

// What a view of committed files has above them: the bar of the commit selected, or of the range of
// them, if either is, or of the worktree reviewed that they changed since, or else what says which
// commits they're the files of, while there are some.
export type Above = Pick<Committed, "commit" | "commits" | "reviewed" | "range">;

const nothingAbove: Above = {
  commit: undefined,
  commits: undefined,
  reviewed: undefined,
  range: undefined,
};

// What a file's bar has above it, opened on its own: for a committed file, what the view of the
// committed files it's one of has, and else nothing.
export function aboveFile(group: GroupName, committed: Committed | undefined): Above {
  return (group === "committed" ? committed : undefined) ?? nothingAbove;
}

// What tells a view of one file apart from the views of others: its group and its path, and for a
// committed file, what the committed files' view shows, so that it stays as HEAD moves.
export function fileViewKey({ group, path }: OpenFile, committed: Committed | undefined): string {
  return JSON.stringify([group, path, group === "committed" ? committed?.view : undefined]);
}

// What reading the committed files takes: what their diffs go between, once the comparison is read
// and what narrows them is known, where they go between anything.
export function betweenRead(
  comparison: Comparison | undefined,
  narrowing: Narrowing | undefined,
): Between | undefined {
  return comparison === undefined || narrowing === undefined
    ? undefined
    : betweenOf(comparison, narrowing);
}

// What the committed files' diffs go from, if anything: a commit, or the tree of the worktree as it
// was reviewed.
export function diffedFrom(committed: Committed | undefined): string | null | undefined {
  return committed?.between?.from;
}

// What tells the queries of the committed files' diffs apart: the commits the diffs go between.
export function betweenKey(committed: Committed | undefined): string {
  return JSON.stringify(committed?.between ?? null);
}

// What reading the diff of the committed file at the path takes: the commits it goes between, and
// the file as listed. None while the committed files' diffs go between nothing.
export function committedInput(
  committed: Committed | undefined,
  path: string,
): (Between & { file: CommittedFile }) | undefined {
  return committed?.between === undefined
    ? undefined
    : { ...committed.between, file: listedAt(committed.files, path) };
}
