import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

import { repositoryKinds } from "./diff";

// A group's files that are submodules, or repositories inside the worktree, each by its path, with
// what its diff on the group's side is of.
const repositories = z.array(z.tuple([z.string(), z.enum(repositoryKinds)]));

export const changesRpc = defineRpc({
  name: "changes.list",
  input: z.object({ directory: z.string() }),
  output: z.object({
    // A file moved in the worktree is listed here by its new path, as renamed, not as a deleted file
    // and an untracked one.
    modified: z.array(z.string()),
    untracked: z.array(z.string()),
    staged: z.array(z.string()),
    // A path can be a submodule in one group and an ordinary file in another, as where a file has
    // replaced a submodule the index no longer has.
    repositories: z.object({
      modified: repositories,
      untracked: repositories,
      staged: repositories,
    }),
    // The commit HEAD is at as they're listed: none while it has none, as in a new repository.
    head: z.string().nullable(),
    // The version changes.watch tells of while the files are as listed.
    version: z.string(),
  }),
});

// The versions of what's read of a directory, each of which changes with what its reads could
// change with, so that a view reads again only what may have changed.
const versions = z.object({
  // Of the files changes.list lists, and their diffs: changes with what git status says, or the
  // content of a file it lists.
  version: z.string(),
  // Of the repository's commits and branches, as comparison.read has it: changes with the branch
  // HEAD names, the commit it's at, a branch, the base Paseo keeps for the worktree, or the content
  // of a changed file git reads commits by, as a `.gitattributes` is.
  commits: z.string(),
});

// Tells of the versions once it has looked at the files, which it does for a new subscriber a second
// at most after it last did, and then each time it finds another of either, as what's read may have
// changed, so a view of it can refresh. It can tell of another when nothing has, as when a file is
// saved unchanged.
export const watchRpc = defineSubscription({
  name: "changes.watch",
  input: z.object({ directory: z.string() }),
  event: versions,
});

// The versions changes.watch tells of while the files are as they are now, found at once.
export const versionRpc = defineRpc({
  name: "changes.version",
  input: z.object({ directory: z.string() }),
  output: versions,
});
