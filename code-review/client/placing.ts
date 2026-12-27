import type { RpcOutput } from "@getpaseo/plugin";

import type { diffRpc } from "../shared/diff";
import { isRead, placedIn } from "../shared/placing";
import type { Versions } from "../shared/placing";
import { versionsOf } from "./anchors";
import { mergeBaseLines } from "./branch-review";
import type { Branch } from "./branch-review";
import type { Editing, ReviewComment } from "./comments";
import type { CommentedFile } from "./numbering";
import { pullThreadsOf, threadsOf } from "./under-line";
import type { FileComments, ThreadOnLines } from "./under-line";

type Diff = RpcOutput<typeof diffRpc>;

// The paths of the files the comments are on, and the one being written is, if any, each once.
export function commentedPaths(comments: readonly ReviewComment[], editing?: Editing): string[] {
  const targets = [...comments, ...(editing === undefined ? [] : [editing.target])];

  return [...new Set(targets.map(({ path }) => path))];
}

// The paths kept, while the paths now are the same ones, in whatever order, and else the paths now,
// each of them once in each, so that what's read of their files, and found of it, stays the same
// while they do, as while comments are started and saved on files already commented on.
export function keptPaths(kept: readonly string[], now: readonly string[]): readonly string[] {
  return kept.length === now.length && now.every((path) => kept.includes(path)) ? kept : now;
}

// A file's diff, as read with every line of its version, and how the review numbers its lines, if
// it is.
type DiffOf = (
  file: CommentedFile,
) => (Pick<Diff, "hunks" | "review"> & Partial<Pick<Diff, "contents">>) | undefined;

// The versions of the file at the path that the review numbers lines in, as both its uncommitted
// diffs, read with every line of their versions, have them, and how the branch changes it, as far as
// each is read.
export function fileVersions(
  diffOf: DiffOf,
  branch: Branch | null | undefined,
  path: string,
): Versions {
  return {
    ...versionsOf(diffOf({ diff: "unstaged", path }), diffOf({ diff: "staged", path })),
    mergeBase: mergeBaseLines(branch, path),
  };
}

// The versions of each of the files at the paths, as fileVersions has them, by path.
export function versionsByPath(
  paths: readonly string[],
  diffOf: DiffOf,
  branch?: Branch | null,
): ReadonlyMap<string, Versions> {
  return new Map(paths.map((path) => [path, fileVersions(diffOf, branch, path)]));
}

// The comments pending on a file on the lines theirs are in its versions, by the key of the line each
// is on.
type Threads = ReadonlyMap<string, readonly ReviewComment[]>;

// What's found of each file, by its path, found once for each, so that it's the same each time it's
// asked for.
function onceEach<Found extends object>(find: (path: string) => Found): (path: string) => Found {
  const found = new Map<string, Found>();

  return (path) => {
    const each = found.get(path) ?? find(path);

    found.set(path, each);

    return each;
  };
}

function editingOn(
  editing: Editing | undefined,
  path: string,
  versions: Versions | undefined,
): Editing | undefined {
  if (editing?.target.path !== path) {
    return undefined;
  }

  const target = isRead(editing.target, versions)
    ? placedIn(editing.target, versions)
    : editing.target;

  if (target === undefined) {
    return undefined;
  }

  return target === editing.target ? editing : { ...editing, target };
}

// What's being written under a line while it shows under none: a new comment, or an edit of one
// saved, which stays pending as it was saved.
export type WrittenNowhere = "comment" | "edit" | "reply" | "replyEdit";

// What's being written under a line, if anything, while it shows under none, as while its line is
// changed or removed, by what shows under the lines of each file's diffs.
export function writtenNowhere(
  editing: Editing | undefined,
  commentsIn: (path: string) => FileComments,
): WrittenNowhere | undefined {
  if (editing?.where !== "line" || commentsIn(editing.target.path).editing !== undefined) {
    return undefined;
  }

  return editing.id === undefined ? "comment" : "edit";
}

// The comments pending on each file, by its path, as Threads has them, as they're placed in the
// versions of their files, by path, found once for each file, so that they're the same each time
// they're asked for, whatever's being written.
export function threadsByPath(
  comments: readonly ReviewComment[],
  versions: ReadonlyMap<string, Versions>,
): (path: string) => Threads {
  return onceEach((path) =>
    threadsOf(
      comments.flatMap((comment) =>
        comment.path === path ? (placedIn(comment, versions.get(path)) ?? []) : [],
      ),
    ),
  );
}

// What shows under the lines of each file's diffs, by its path, of the pull request's threads, as
// they're on its lines, the comments pending, as threadsIn has them, and the one being written, as
// it's placed in the versions of its file, by path, found once for each file, so that it's the same
// each time it's asked for.
export function commentsByPath(
  pullThreads: readonly ThreadOnLines[],
  threadsIn: (path: string) => Threads,
  editing: Editing | undefined,
  versions: ReadonlyMap<string, Versions>,
): (path: string) => FileComments {
  const onEachLine = pullThreadsOf(pullThreads);

  return onceEach((path) => ({
    pullThreads: onEachLine,
    threads: threadsIn(path),
    editing: editingOn(editing, path, versions.get(path)),
  }));
}
