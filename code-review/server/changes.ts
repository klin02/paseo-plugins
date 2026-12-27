import { existsSync } from "node:fs";
import { copyFile, lstat, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { changesRpc } from "../shared/changes";
import type { RepositoryKind } from "../shared/diff";
import { git } from "./git";
import { groupsOf, repositoriesOf } from "./grouping";
import { askedOnce, gitPathOf } from "./repository";
import { branchOf, headOf, unmergedOf } from "./status-fields";
import { versionOf } from "./version";

// A file git status lists.
export interface Entry {
  path: string;
  // Not in the index. One git status pairs with a deleted file is also modified, as renamed.
  untracked: boolean;
  // Where it's a submodule, or a repository inside the worktree, what its diff in the worktree is
  // of.
  repository: RepositoryKind | undefined;
  // In the index intent-to-add, as `git add -N` leaves a file new in the worktree.
  intentToAdd: boolean;
  staged: boolean;
  modified: boolean;
  deleted: boolean;
  // The path git status names as the one the file was renamed or copied from, on either side. Its
  // diff on a side tells whether it's renamed there.
  original: string | undefined;
  // The blob the index has the file as, as git status names it, in full: all zeros where the index
  // hasn't the file, or has it intent-to-add. None for an untracked file.
  indexBlob: string | undefined;
}

function untrackedEntry(path: string): Entry {
  return {
    path,
    untracked: true,
    // With --untracked-files=all, git status lists an untracked directory, rather than each file in
    // it, only where it's a repository.
    repository: path.endsWith("/") ? "repository" : undefined,
    intentToAdd: false,
    staged: false,
    modified: false,
    // Stryker disable next-line BooleanLiteral: an untracked file is never the one a new file is renamed from, so taking it for deleted only has git status asked again where it pairs nothing.
    deleted: false,
    original: undefined,
    indexBlob: undefined,
  };
}

// What a submodule's diff in the worktree is of, by the field after git status's: it starts with S
// for a submodule, in any of its versions, then has C where the worktree has another commit checked
// out. A submodule the worktree modifies at the same commit has only its files changed.
function submoduleOf(field: string): RepositoryKind | undefined {
  if (field.charAt(5) !== "S") {
    return undefined;
  }

  return field.charAt(3) === "M" && field.charAt(6) !== "C" ? "submodule files" : "submodule";
}

// The files git status's fields list.
export function* entriesOf(fields: ArrayIterator<string>): Generator<Entry> {
  for (const field of fields) {
    const type = field.charAt(0);

    if (type === "?") {
      yield untrackedEntry(field.slice(2));
    } else if (type === "1" || type === "2") {
      // A changed file's path follows eight fields, a renamed or copied one's nine, and the next
      // field is its original path. The eighth names the index's blob.
      const parts = field.split(" ");
      const path = parts.slice(type === "1" ? 8 : 9).join(" ");
      const original = type === "2" ? fields.next().value : undefined;

      yield {
        path,
        untracked: false,
        repository: submoduleOf(field),
        // The worktree adds, renames or copies only a file the index has intent-to-add.
        intentToAdd: ["A", "R", "C"].includes(field.charAt(3)),
        staged: field.charAt(2) !== ".",
        modified: field.charAt(3) !== ".",
        deleted: field.charAt(3) === "D",
        original,
        indexBlob: parts[7],
      };
    }
  }
}

// The index file of each directory's repository, as git names it, which it's asked for once.
const indexes = askedOnce(async (directory) => {
  const index = await gitPathOf(directory, "index");

  return index;
});

export const indexOf = indexes.of;

// Copies the index with its modification time, to the second it's in, never a later one: rounded up
// to the next, git would take a file changed in what's left of the second for unchanged.
async function copyIndex(index: string, copy: string): Promise<void> {
  const { mtimeMs } = await stat(index, { bigint: true });
  const written = Number(mtimeMs / 1000n);

  await copyFile(index, copy);
  await utimes(copy, written, written);
}

// Runs `act` with an index of its own, as `start` writes it, or else empty. The index sits in a
// temporary directory, not the repository, where one left by a process that was stopped would stay,
// and goes once `act` is done.
export async function inOwnIndex<T>(
  start: (index: string) => Promise<void>,
  act: (index: string) => Promise<T>,
): Promise<T> {
  // Stryker disable next-line StringLiteral: the name only tells a person what the directory is for.
  const temporary = await mkdtemp(join(tmpdir(), "better-diff-index-"));
  const index = join(temporary, "index");

  try {
    await start(index);

    const result = await act(index);

    return result;
  } finally {
    await rm(temporary, { recursive: true });
  }
}

// Runs `act` with a copy of the index, which keeps the index's modification time, by which git tells
// that a file changed as the index was written may look unchanged, or with an empty one, in a
// repository that has none yet. Where the index git named before is gone, as once the repository's
// git directory has moved, git is asked again.
export async function withIndexCopy<T>(
  directory: string,
  act: (index: string) => Promise<T>,
): Promise<T> {
  const result = await inOwnIndex(async (copy) => {
    await copyIndex(await indexOf(directory), copy).catch(async () => {
      indexes.forget(directory);

      const index = await indexOf(directory);

      if (existsSync(index)) {
        await copyIndex(index, copy);
      }
    });
  }, act);

  return result;
}

// Adds the files to the index intent-to-add, as `git add -N` would: git then diffs them as new
// files. A file outside a sparse checkout is added too.
async function intendToAdd(
  directory: string,
  paths: readonly string[],
  index: string,
): Promise<void> {
  await git(directory, "add", ["--intent-to-add", "--sparse"], paths, { index });
}

// Runs `act` with a copy of the index in which the files are intent-to-add, as they would be in the
// index itself, where git pairs one with a deleted file as a rename.
export async function withIntentToAdd<T>(
  directory: string,
  paths: readonly string[],
  act: (index: string) => Promise<T>,
): Promise<T> {
  const result = await withIndexCopy(directory, async (index) => {
    await intendToAdd(directory, paths, index);

    const done = await act(index);

    return done;
  });

  return result;
}

// Runs `act` with an index that has only the files, intent-to-add, whether or not the repository
// has an index yet.
export async function aloneIntentToAdd<T>(
  directory: string,
  paths: readonly string[],
  act: (index: string) => Promise<T>,
): Promise<T> {
  const result = await inOwnIndex(async (index) => {
    await intendToAdd(directory, paths, index);
  }, act);

  return result;
}

export interface Status {
  // What git status prints.
  output: string;
  entries: Entry[];
  // The branch HEAD names, as its header names it, and the commit HEAD is at: none while it has
  // none.
  branch: string;
  head: string | null;
  // The files with merge conflicts, which entries leaves out, by path.
  unmerged: string[];
}

export async function statusOf(
  directory: string,
  index?: string,
  signal?: AbortSignal,
): Promise<Status> {
  // With the branch checked out and the commit HEAD is at, which the version changes with, and
  // without how far the branch is from its upstream, which takes git long to count.
  const status = await git(
    directory,
    "status",
    ["--porcelain=v2", "--untracked-files=all", "--branch", "--no-ahead-behind"],
    [],
    { index, signal },
  );

  const output = status.toString();
  const fields = output.split("\0");

  return {
    output,
    entries: [...entriesOf(fields.values())],
    branch: branchOf(fields),
    head: headOf(fields),
    unmerged: unmergedOf(fields),
  };
}

function pathsOf(entries: readonly Entry[], isListed: (entry: Entry) => boolean): string[] {
  return entries.flatMap((entry) => (isListed(entry) ? [entry.path] : []));
}

// The untracked files git status pairs with deleted ones once they're intent-to-add: each one's
// path, with its deleted file's. Only that is taken from what git status then says, as the rest can
// differ: adding a file `a/b` takes a file `a` out of the index, a nested repository becomes a
// submodule, and a file added intent-to-add before can be paired with another deleted file. A file
// deleted from the index but not the worktree, which git lists twice, as deleted and as untracked,
// is left out and stays untracked, though git would pair it too.
async function pairsOf(directory: string, entries: readonly Entry[]): Promise<Map<string, string>> {
  const tracked = new Set(pathsOf(entries, (entry) => !entry.untracked));

  const untracked = new Set(
    pathsOf(entries, (entry) => entry.untracked && !tracked.has(entry.path)),
  );

  const paired = await withIntentToAdd(directory, [...untracked], async (index) => {
    const { entries: status } = await statusOf(directory, index);

    return status;
  });

  // The untracked file each deleted file is paired with. Of several, git takes the last for the one
  // it's renamed to, and the others for copies.
  const renamedTo = new Map(
    paired
      .filter(({ path }) => untracked.has(path))
      .map(({ path, original }) => [original, path] as const),
  );

  const renames = new Map<string, string>();

  // Only a file listed as deleted: not one paired with a file added intent-to-add before.
  for (const { path, deleted } of entries) {
    const renamed = renamedTo.get(path);

    if (deleted && renamed !== undefined) {
      renames.set(renamed, path);
    }
  }

  return renames;
}

// The inode, size and times of each of the files, which change with the file's content. A file gone
// from the worktree has none.
export async function statsOf(
  directory: string,
  paths: readonly string[],
): Promise<(number[] | null)[]> {
  const files = await Promise.all(
    paths.map(async (path) => {
      const stats = await lstat(join(directory, path)).catch(() => null);

      return stats === null ? null : [stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs];
    }),
  );

  return files;
}

// What git status says, and what statsOf has of each file it lists that `isStated` picks.
async function sourcesOf(
  directory: string,
  { output, entries }: Status,
  isStated: (entry: Entry) => boolean,
): Promise<string> {
  const files = await statsOf(directory, pathsOf(entries, isStated));

  return JSON.stringify([output, files]);
}

// The renames last found in each repository, and what they were found from.
const found = new Map<string, { sources: string; renames: Map<string, string> }>();

// The renames git status finds with the untracked files intent-to-add, found again only once what
// they depend on changes: finding them hashes each untracked file, and runs a filter such as Git
// LFS's on it. What they depend on is what git status says, and each file new in the worktree.
async function renamesOf(directory: string, status: Status): Promise<Map<string, string>> {
  const sources = await sourcesOf(
    directory,
    status,
    (entry) => entry.untracked || entry.intentToAdd,
  );

  const last = found.get(directory);

  if (last?.sources === sources) {
    return last.renames;
  }

  const renames = await pairsOf(directory, status.entries);

  found.set(directory, { sources, renames });

  return renames;
}

// git status pairs a file deleted from the worktree with a new one as a rename, as it does in the
// index, but only where the new one is in the index. So with a file deleted, it's asked again with
// the untracked files intent-to-add: those it pairs are modified, as renamed, and the files they're
// paired with no longer are. Where that fails, as where a file is gone by then, or git won't have
// its path in the index, what git status said first stands.
async function renamedIn(directory: string, status: Status): Promise<Entry[]> {
  const { entries } = status;

  const renames = entries.some(({ deleted }) => deleted)
    ? await renamesOf(directory, status).catch(() => new Map<string, string>())
    : new Map<string, string>();

  const originals = new Set(renames.values());

  for (const entry of entries) {
    const original = renames.get(entry.path);

    if (original !== undefined) {
      entry.modified = true;
      entry.original = original;
    }

    if (originals.has(entry.path)) {
      entry.modified = false;
    }
  }

  return entries;
}

// The files git status lists, with the commit HEAD is at as it lists them, none while it has none,
// and the paths of those with merge conflicts.
export async function statusAtHead(
  directory: string,
): Promise<{ entries: Entry[]; head: string | null; unmerged: string[] }> {
  const status = await statusOf(directory);
  const entries = await renamedIn(directory, status);

  return { entries, head: status.head, unmerged: status.unmerged };
}

export async function readStatus(directory: string): Promise<Entry[]> {
  const { entries } = await statusAtHead(directory);

  return entries;
}

// The version of the files listed and their diffs, as git status has them: changes whenever they
// could have, with what git status says, or the content of a file it lists. Not with the config,
// such as diff.algorithm.
export async function changesVersion(directory: string, status: Status): Promise<string> {
  return versionOf(await sourcesOf(directory, status, () => true));
}

export async function listChanges({
  directory,
}: RpcInput<typeof changesRpc>): Promise<RpcOutput<typeof changesRpc>> {
  const status = await statusOf(directory);
  const version = await changesVersion(directory, status);
  const entries = await renamedIn(directory, status);

  return {
    ...groupsOf(entries),
    repositories: repositoriesOf(entries),
    head: status.head,
    version,
  };
}
