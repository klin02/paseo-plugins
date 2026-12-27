import { join, resolve, sep } from "node:path";

import { git } from "./git";

// A worktree, the git directory of its own, which holds its index and HEAD, and the one its
// repository's worktrees share, which holds the refs and the excludes. Each is absolute, with
// symbolic links resolved, as the paths of what changes in them are.
export interface Repository {
  top: string;
  git: string;
  common: string;
}

export async function repositoryOf(directory: string): Promise<Repository> {
  const output = await git(directory, "rev-parse", [
    "--path-format=absolute",
    "--show-toplevel",
    "--git-dir",
    "--git-common-dir",
  ]);

  // git prints each path on a line, and then the `--` that ends the options. It separates the
  // directories in a path with `/` on Windows too, where the paths of what changes have `\`.
  const [top = directory, gitDirectory = top, common = gitDirectory] = output
    .toString()
    .split("\n")
    .map((path) => resolve(path));

  return { top, git: gitDirectory, common };
}

// What's asked of each directory once, for what stays the same while the directory's repository
// does.
interface AskedOnce<Answer> {
  // The directory's answer, the one answer for those that ask at once, or after, in the order they
  // asked. One that failed is forgotten, so that it's asked for again.
  of: (directory: string) => Promise<Answer>;
  // Forgets the directory's answer, so that it's asked for again, as once it no longer holds.
  forget: (directory: string) => void;
}

export function askedOnce<Answer>(ask: (directory: string) => Promise<Answer>): AskedOnce<Answer> {
  const answers = new Map<string, Promise<Answer>>();

  return {
    of: async (directory) => {
      const answer = answers.get(directory) ?? ask(directory);

      answers.set(directory, answer);

      try {
        return await answer;
      } catch (error) {
        answers.delete(directory);

        throw error;
      }
    },
    forget: (directory) => {
      answers.delete(directory);
    },
  };
}

// The path of what the name names in the worktree's git directory, or the one its repository's
// worktrees share, as git has it.
export async function gitPathOf(directory: string, name: string): Promise<string> {
  // git prints the path, and then the `--` that ends the options.
  const output = await git(directory, "rev-parse", ["--git-path", name]);
  const printed = output.toString();

  return resolve(directory, printed.slice(0, printed.indexOf("\n")));
}

// Whether the path is in the directory, and isn't the directory itself. Of directories, the root
// alone ends in a separator, as `/` does.
export function isIn(path: string, directory: string): boolean {
  const start = directory.endsWith(sep) ? directory : `${directory}${sep}`;

  return path.length > start.length && path.startsWith(start);
}

// Whether the path is the directory, or in it.
export function isAtOrIn(path: string, directory: string): boolean {
  return path === directory || isIn(path, directory);
}

// The directories that hold the refs of the repository's branches, its own and its remotes'.
export function branchesIn({ common }: Repository): string[] {
  return ["heads", "remotes"].map((branches) => join(common, "refs", branches));
}

// The file Paseo keeps a worktree it made in, with its base, in the worktree's git directory.
export const paseoWorktreeFile = "paseo/worktree.json";

// The tree a diff goes from where it goes from no commit, the empty one, which every file the other
// has is new to, by its hash in the repository's hash algorithm, which git is asked for once.
export const emptyTree = askedOnce(async (directory) => {
  const output = await git(directory, "hash-object", ["-t", "tree", "--stdin"]);

  return output.toString().trim();
}).of;
