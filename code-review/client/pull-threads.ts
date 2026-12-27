import type { PullThread, ThreadPlace } from "../shared/pull-threads";
import type { CommentTarget } from "./comments";
import type { CommentKey } from "./focus-into";
import type { GroupName, OpenFile } from "./groups";
import { versionOf } from "./numbering";
import type { Version } from "./numbering";
import type { Visitable } from "./review-keys";
import type { Opens } from "./review-list";
import { startedAt } from "./under-line";
import type { ThreadOnLines } from "./under-line";

// A thread of the pull request, as the review lists it: the path of its file here, or where that
// isn't here, on GitHub, where it's placed here, once it is, the lines it's listed at, if it's on any,
// and the file whose diff shows it, as a group lists it, if one does.
export interface ListedThread {
  thread: PullThread;
  path: string;
  place: ThreadPlace | undefined;
  target: CommentTarget | undefined;
  file: OpenFile | undefined;
}

// What the thread takes focus as, and is shown as.
export function threadKey({ id }: Pick<PullThread, "id">): CommentKey {
  return `thread:${id}`;
}

// The versions of a file a thread's listed at a line of, the first that has it.
const versions: readonly Version[] = ["worktree", "head", "mergeBase"];

// The groups whose diffs of a file have a line of each version, the first that lists it first: one of
// the worktree is in what's unstaged, or where all of the file is staged, in that, one that's only
// in HEAD, as uncommitted changes remove it, in what's staged, or else unstaged, and either in the
// branch's, where the uncommitted changes leave the file as it is, and one only the merge base has,
// in that alone.
const groupsOf: Record<Version, readonly GroupName[]> = {
  worktree: ["modified", "untracked", "staged", "committed"],
  head: ["staged", "modified", "committed"],
  mergeBase: ["committed"],
};

// The file whose diff has the line, as a group lists it, if one does: for one of the merge base, only
// where the branch's diffs go from that.
function fileOf(target: CommentTarget, opens: Opens): OpenFile | undefined {
  if (target.base !== undefined && target.base.commit !== opens.from) {
    return undefined;
  }

  const { path } = target;
  const group = groupsOf[versionOf(target)].find((name) => opens[name].includes(path));

  return group === undefined ? undefined : { group, path };
}

function listedAt(
  thread: PullThread,
  place: ThreadPlace | undefined,
  opens: Opens | undefined,
): ListedThread {
  const elsewhere = place?.kind === "nowhere" ? place.path : null;

  const targets =
    place?.kind === "lines"
      ? versions.flatMap((version) => place.on.filter((target) => versionOf(target) === version))
      : [];

  const files = targets.flatMap((target) =>
    opens === undefined ? [] : (fileOf(target, opens) ?? []),
  );

  const [target] = targets;

  return {
    thread,
    path: target?.path ?? elsewhere ?? thread.position.path,
    place,
    target,
    file: files[0],
  };
}

function byText(one: string, other: string): number {
  return Number(one > other) - Number(one < other);
}

// Where the thread is among those of its file: by the line it's listed at, and after them all where
// it's on none.
function lineOf({ target }: ListedThread): number {
  return target?.line ?? Number.MAX_SAFE_INTEGER;
}

// The pull request's threads, as the review lists them, by where each is here, by its ID, and the
// files the groups list, once they are: those that aren't resolved first, then the others, each by
// file, by its path, and by line, those on none last, and on one line in the order they were
// started.
export function listedThreads(
  threads: readonly PullThread[],
  places: ReadonlyMap<string, ThreadPlace>,
  opens?: Opens,
): ListedThread[] {
  return threads
    .map((thread) => listedAt(thread, places.get(thread.id), opens))
    .toSorted(
      (one, other) =>
        Number(one.thread.isResolved) - Number(other.thread.isResolved) ||
        byText(one.path, other.path) ||
        lineOf(one) - lineOf(other) ||
        startedAt(one.thread) - startedAt(other.thread),
    );
}

// Whether keys have a thread to visit.
export function hasVisits(visits: readonly Visitable[]): boolean {
  return visits.some(({ file }) => file !== undefined);
}

// How many of the threads aren't resolved.
export function unresolvedOf(listed: readonly ListedThread[]): number {
  return listed.filter(({ thread }) => !thread.isResolved).length;
}

// The threads that keys visit, those that aren't resolved, each where a diff shows it.
export function visitableThreads(listed: readonly ListedThread[]): Visitable[] {
  return listed.flatMap(({ thread, file }) =>
    thread.isResolved ? [] : [{ key: threadKey(thread), file }],
  );
}

// The IDs of the threads that are folded: the resolved ones, but for those a reply is pending to, or
// as each was last folded or unfolded, by its ID.
export function foldedOf(
  listed: readonly ListedThread[],
  folds: ReadonlyMap<string, boolean>,
  replied: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(
    listed.flatMap(({ thread: { id, isResolved } }) =>
      isResolved && (folds.get(id) ?? !replied.has(id)) ? [id] : [],
    ),
  );
}

// The threads on each of the lines here they show under. Those that aren't resolved have their lines
// show, though they're unchanged ones outside the hunks, and of the resolved ones, only those held,
// by their IDs.
export function threadsOnLines(
  listed: readonly ListedThread[],
  held: ReadonlySet<string>,
): ThreadOnLines[] {
  return listed.flatMap(({ thread, place }) =>
    place?.kind === "lines"
      ? place.on.map((target) => ({
          thread,
          target,
          holdsLines: !thread.isResolved || held.has(thread.id),
        }))
      : [],
  );
}

// Whether one of the threads has the unchanged lines it's on show in the file at the path.
export function holdsLinesOf(threads: readonly ThreadOnLines[], path: string): boolean {
  return threads.some(({ target, holdsLines }) => holdsLines && target.path === path);
}
