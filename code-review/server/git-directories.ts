import { lstatSync, readdirSync } from "node:fs";
import type { FSWatcher } from "node:fs";
import { dirname, join } from "node:path";

import { branchesIn, isAtOrIn, isIn, paseoWorktreeFile } from "./repository";
import type { Repository } from "./repository";
import { watchDirectory } from "./watcher";
import type { WatchPath } from "./watcher";

// The directories in the directory, or none where it's gone.
function directoriesIn(directory: string): string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => join(directory, name));
  } catch {
    // Stryker disable next-line ArrayDeclaration: where the directory is gone, so is any in it.
    return [];
  }
}

// Whether a directory is at the path now.
function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    // Nothing's there now.
  }

  // Stryker disable next-line BooleanLiteral: what isn't there isn't watched, whichever it says.
  return false;
}

// Watches the directories that hold what git status or a comparison reads in a repository's git
// directories, on a platform such as Linux, where each directory is watched on its own: the git
// directories themselves, which hold the index, HEAD, the packed refs and the configs, the excludes'
// directory, the one Paseo keeps the worktree's base in, the reftables' directories, and those of
// the branches, the remotes' too, each with every directory in it. It watches each as it appears,
// and anew where it went or was replaced. Calls `changed` with the path of what changes in them, and
// `heard` with the index's, or with that of what says which files git ignores, after a change to
// which git can list other files.
export class GitDirectories {
  readonly index: string;
  // What says which files git ignores, besides the .gitignore files: the excludes, and the configs,
  // which can name another excludes file, as core.excludesFile does.
  readonly ignores: ReadonlySet<string>;
  // The directories it watches without the directories in them, and those of the branches.
  readonly #directories: readonly string[];
  readonly #branches: readonly string[];
  // The files it tells of in a directory it starts to watch late, as they could have changed before.
  readonly #files: readonly string[];
  readonly #watchPath: WatchPath;
  readonly #changed: (path: string) => void;
  readonly #heard: (path: string) => void;
  readonly #failed: () => void;
  readonly #watchers = new Map<string, FSWatcher>();

  constructor(
    repository: Repository,
    watchPath: WatchPath,
    { changed, heard }: { changed: (path: string) => void; heard: (path: string) => void },
    failed: () => void,
  ) {
    const { git: gitDirectory, common } = repository;
    const paseoWorktree = join(gitDirectory, paseoWorktreeFile);

    this.index = join(gitDirectory, "index");

    this.ignores = new Set([
      join(common, "info", "exclude"),
      join(common, "config"),
      join(gitDirectory, "config.worktree"),
    ]);

    this.#directories = [
      gitDirectory,
      common,
      join(common, "info"),
      dirname(paseoWorktree),
      join(gitDirectory, "reftable"),
      join(common, "reftable"),
      join(common, "refs"),
    ];

    this.#branches = branchesIn(repository);
    this.#files = [this.index, ...this.ignores, paseoWorktree];
    this.#watchPath = watchPath;
    this.#changed = changed;
    this.#heard = heard;
    this.#failed = failed;
  }

  start(): void {
    this.#watch(false);
  }

  stop(): void {
    for (const watcher of this.#watchers.values()) {
      watcher.close();
    }
  }

  // Watches the directories it should that it doesn't yet. Where `tell`, tells of what it tells of
  // in each it starts to watch, as it could have changed before.
  #watch(tell: boolean): void {
    for (const directory of this.#directories) {
      if (this.#started(directory) && tell) {
        for (const path of this.#files.filter((file) => dirname(file) === directory)) {
          this.#told(path);
        }
      }
    }

    for (const directory of this.#branches) {
      if (this.#startedBranches(directory) && tell) {
        this.#told(directory);
      }
    }
  }

  // Starts to watch the directory of branches and each in it, unless it does already, and says
  // whether it did. It looks for others in one only once it watches it, so that it's told of those
  // that appear after.
  #startedBranches(directory: string): boolean {
    const started = this.#started(directory);

    // Stryker disable next-line ConditionalExpression: it watches each directory in one it watched already, so looking for them finds none to watch, and only takes longer.
    if (started) {
      for (const deeper of directoriesIn(directory)) {
        this.#startedBranches(deeper);
      }
    }

    return started;
  }

  // Starts to watch the directory, unless it does already, and says whether it did.
  #started(directory: string): boolean {
    if (this.#watchers.has(directory)) {
      return false;
    }

    const watcher = watchDirectory(
      directory,
      false,
      this.#watchPath,
      (path) => {
        this.#changedIn(path);
      },
      this.#failed,
    );

    if (watcher !== undefined) {
      this.#watchers.set(directory, watcher);
    }

    return watcher !== undefined;
  }

  #told(path: string): void {
    this.#changed(path);

    if (path === this.index || this.ignores.has(path)) {
      this.#heard(path);
    }
  }

  // A directory it watches that changed could be a new one where one went, with those in it, and
  // one that appears among the branches holds others.
  #changedIn(path: string): void {
    this.#told(path);

    for (const [directory, watcher] of this.#watchers) {
      if (isAtOrIn(directory, path)) {
        watcher.close();
        this.#watchers.delete(directory);
      }
    }

    try {
      this.#watch(true);

      if (this.#branches.some((branches) => isIn(path, branches)) && isDirectory(path)) {
        this.#startedBranches(path);
      }
    } catch {
      this.#failed();
    }
  }
}
