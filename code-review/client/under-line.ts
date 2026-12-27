import type { PullThread } from "../shared/pull-threads";
import type { CommentTarget, Editing, ReviewComment } from "./comments";
import { versionOf } from "./numbering";

// A thread of the pull request on lines here: the thread, the lines it's on, in the version of the
// file that has them, and whether they show for it, where they're unchanged ones outside the hunks.
export interface ThreadOnLines {
  thread: PullThread;
  target: CommentTarget;
  holdsLines: boolean;
}

// Tells the comments on a line of a version apart from those on others.
function targetKey(target: CommentTarget): string {
  return JSON.stringify([target.path, versionOf(target), target.line]);
}

// Each by the key of the line it's on, in their order.
function byLine<Each>(
  each: readonly Each[],
  targetOf: (one: Each) => CommentTarget,
): ReadonlyMap<string, Each[]> {
  const lines = new Map<string, Each[]>();

  for (const one of each) {
    const key = targetKey(targetOf(one));

    lines.set(key, [...(lines.get(key) ?? []), one]);
  }

  return lines;
}

// The comments by the key of the line each is on, in the order they were made.
export function threadsOf(
  comments: readonly ReviewComment[],
): ReadonlyMap<string, ReviewComment[]> {
  return byLine(comments, (comment) => comment);
}

// The pull request's threads by the key of the line each is on.
export function pullThreadsOf(
  threads: readonly ThreadOnLines[],
): ReadonlyMap<string, ThreadOnLines[]> {
  return byLine(threads, ({ target }) => target);
}

// What shows under the lines of a file's diffs: the pull request's threads on them, and the comments
// pending on the file on the lines theirs are in its versions, each by the key of the line it's on,
// and the comment being written on it, if any, on the line its line is, or while the versions its
// lines are in aren't read, as on the line it was started on.
export interface FileComments {
  pullThreads: ReadonlyMap<string, readonly ThreadOnLines[]>;
  threads: ReadonlyMap<string, readonly ReviewComment[]>;
  editing: Editing | undefined;
}

// What shows under a line: the pull request's threads on it, in the order they were started, then the
// comments pending on it, in the order they were made, and the comment being written on it, if any.
export interface Thread {
  pullThreads: readonly ThreadOnLines[];
  comments: readonly ReviewComment[];
  editing: Editing | undefined;
}

function byId(comment: ReviewComment, other: ReviewComment): number {
  return comment.id - other.id;
}

// When the thread was started, in milliseconds since 1970.
export function startedAt({ comments: [first] }: PullThread): number {
  return first?.written ?? 0;
}

function byStart({ thread }: ThreadOnLines, { thread: other }: ThreadOnLines): number {
  return startedAt(thread) - startedAt(other);
}

// The threads, each once, as one on an unchanged line is on it in several versions.
function onceEach(threads: readonly ThreadOnLines[]): ThreadOnLines[] {
  return threads.filter(
    ({ thread }, at) => threads.findIndex((other) => other.thread.id === thread.id) === at,
  );
}

// What's shown, unless it's nothing.
function unlessNothing(shown: Thread): Thread | undefined {
  return shown.pullThreads.length === 0 &&
    shown.comments.length === 0 &&
    shown.editing === undefined
    ? undefined
    : shown;
}

// What shows under the line whose comments are on the targets, of what shows under its file's: each
// of the pull request's threads once, though it's on several of them, and undefined where nothing
// is on any. A comment's id is greater than those of the comments made before it.
export function threadAt(
  { pullThreads, threads, editing }: FileComments,
  targets: readonly CommentTarget[],
): Thread | undefined {
  const keys = targets.map(targetKey);

  return unlessNothing({
    pullThreads: onceEach(keys.flatMap((key) => pullThreads.get(key) ?? [])).toSorted(byStart),
    comments: keys.flatMap((key) => threads.get(key) ?? []).toSorted(byId),
    editing:
      editing?.where === "line" && keys.includes(targetKey(editing.target)) ? editing : undefined,
  });
}

// What shows under a line on the old side, but for the pull request's threads that show level with
// it on the new one, as one on an unchanged line does.
export function besideNew(old: Thread | undefined, beside?: Thread): Thread | undefined {
  if (old === undefined || beside === undefined) {
    return old;
  }

  return unlessNothing({
    ...old,
    pullThreads: old.pullThreads.filter(
      ({ thread }) => !beside.pullThreads.some((other) => other.thread.id === thread.id),
    ),
  });
}

// Whether an unchanged line outside the hunks shows for what shows under it: a comment pending or
// being written, or a thread that has it show.
export function holdsLine(shown: Thread | undefined): boolean {
  return (
    shown !== undefined &&
    (shown.comments.length > 0 ||
      shown.editing !== undefined ||
      shown.pullThreads.some(({ holdsLines }) => holdsLines))
  );
}
