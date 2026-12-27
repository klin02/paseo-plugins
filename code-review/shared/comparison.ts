import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

import { diff, hideWhitespace, numbering } from "./diff";
import { bases } from "./kept-base";
import { pullRequest } from "./pull-request";

// A commit's name, in full, which names nothing else to git, as an option would.
export const hash = z.string().regex(/^[0-9a-f]+$/u);

// What a tab picks as either of the two: the worktree, the default base, a branch, by its full
// name, as `refs/remotes/origin/main`, or a commit, by its hash. Each is the same whichever of the
// two it's picked as, so swapping the two swaps what's picked, and swapping them back picks each
// as it was: as the base, the worktree is HEAD as committed, and as the head, the default base is
// whichever it is then.
export const pickable = z.union([
  z.literal("worktree"),
  z.literal("default"),
  z.string().regex(/^refs\/./u),
  hash,
]);

export type Pickable = z.infer<typeof pickable>;

const picked = z.object({ base: pickable, head: pickable });

// One of the two a comparison is of.
export const compared = z.object({
  // As the bar names it: a branch by its name, a remote one with its remote, as `origin/main`, and
  // a commit by its hash as git abbreviates it.
  name: z.string(),
  // A branch's full name. None for a commit, as a detached HEAD is at.
  ref: z.string().nullable(),
  // None while it has none, as HEAD has in a new repository or on an orphan branch.
  commit: hash.nullable(),
});

export type Compared = z.infer<typeof compared>;

export const comparisonRpc = defineRpc({
  name: "comparison.read",
  // What the tab picked of each, the bases its workspace keeps, by the branches they're kept for,
  // and its pull request, if Paseo has read one.
  input: picked.extend({
    directory: z.string(),
    bases,
    pullRequest: pullRequest.nullable(),
  }),
  output: z.object({
    // The worktree's HEAD: the branch checked out, or the commit it's detached at.
    worktree: compared,
    // The head, or none where it's the worktree: it's picked, or the branch checked out is, or
    // what's picked is forgotten.
    head: compared.nullable(),
    // The base, or else the default one, where what's picked is forgotten, or none where the
    // repository has neither.
    base: compared.nullable(),
    // What the tab is to keep picked, as compared: what it picked, but for what the repository
    // hasn't, which is forgotten, for the default base as the base and the worktree as the head, as
    // are the default base while there's none, and the worktree as the base while HEAD has no
    // commit, and but for the branch checked out as the head, which is the worktree.
    picked,
    // The default base: the first of those the repository has, other than the branch checked
    // out, of the one the workspace keeps for that branch, the base of that branch's pull request,
    // one with that base's name that isn't known to be it, the one Paseo keeps for the worktree, the
    // remote's default branch, and `origin/main`, `origin/master`, `main` and `master`.
    defaultBase: compared.nullable(),
    // Which of those it is, the last four of them all as `usual`: none without a default base.
    defaultFrom: z.enum(["kept", "pullRequest", "namesake", "paseo", "remote", "usual"]).nullable(),
    // The pull request of the branch checked out, if it has one.
    pullRequest: pullRequest.nullable(),
    // The remote branch the head is pushed to, where it's a branch: the one `@{push}` names, or
    // where git finds none, its upstream, where that's on the remote it's pushed to and isn't one
    // of those the default base can be. None before it's first pushed, or where that's the base.
    pushed: compared.nullable(),
    // Where the comparison starts from, as `git diff base...head` does: none without a base, while
    // the head has no commit, or where the two have no common history.
    mergeBase: hash.nullable(),
    // How many commits the head has that the base hasn't, and the base that the head hasn't. Both 0
    // without a base, or while the head has no commit.
    ahead: z.int().nonnegative(),
    behind: z.int().nonnegative(),
    // The version changes.watch tells of for commits while they're as read here, and no file git
    // reads commits by has changes.
    version: z.string(),
  }),
});

const commit = z.object({
  hash,
  // As git abbreviates it.
  short: z.string(),
  subject: z.string(),
  // The author's name, as the repository's mailmap has it.
  author: z.string(),
  // When its author wrote it, in seconds since 1970, which `git log` dates a commit by: a commit
  // rebased or amended keeps it.
  authored: z.int(),
});

export type Commit = z.infer<typeof commit>;

// A commit as a group lists it, with whether the remote branch hasn't it that commits.list is given,
// and what tells which of the others a range of commits can be selected from it to: one of the two
// has to have the other in its history, and as much as the other's first parent of what the group
// leaves out, so that the range's diff has no changes but its commits'.
const listedCommit = commit.extend({
  // Its parents' hashes, the first first.
  follows: z.array(hash),
  // How much of what the group leaves out it has in its history, as a number that's the same for two
  // commits, one of which has the other in its history, only where they have the same of it.
  outside: z.int().nonnegative(),
  // How much of it its first parent has: none for a commit without one.
  outsideBefore: z.int().nonnegative(),
  unpushed: z.boolean(),
});

export type ListedCommit = z.infer<typeof listedCommit>;

// The commits a group lists: those the one has that the other hasn't, as `git log other..one` lists
// them, or all the one has, without another.
const range = { to: hash, not: hash.nullable() };

// A page of a range's commits.
const page = z.object({
  directory: z.string(),
  ...range,
  // How many to list at most, from the newest, after as many of the newest as it leaves out: none
  // unless it's told to, as for all but the first of the pages a group's commits are read by.
  limit: z.int().positive(),
  skip: z.int().nonnegative().optional(),
});

export const commitsRpc = defineRpc({
  name: "commits.list",
  // With the commit at the remote branch the head is pushed to, where there's one.
  input: page.extend({ pushed: hash.nullable() }),
  output: z.object({
    commits: z.array(listedCommit),
    // Whether the range has more after those listed.
    more: z.boolean(),
  }),
});

export const changedRpc = defineRpc({
  name: "commits.changed",
  input: page,
  // How many files each of the commits commits.list lists of the page changes, by its hash, as
  // commits.files lists them from its first parent: none of a commit that changes none.
  output: z.object({ changed: z.array(z.object({ hash, files: z.int().positive() })) }),
});

export const commitRpc = defineRpc({
  name: "commits.read",
  input: z.object({ directory: z.string(), hash, ...range }),
  output: z.object({
    // None where the range hasn't the commit, as once it's amended or rebased, or the repository
    // no longer has it.
    commit: commit
      .extend({
        // All of its message, without the newlines it ends with.
        message: z.string(),
        // The block of trailers git finds at the message's end, as `Co-Authored-By: …`, as the
        // message has it, or nothing where it ends with none.
        trailers: z.string(),
        // When it was committed, in seconds since 1970.
        committed: z.int(),
        // Its first parent, which its files' diffs go from: none for a commit without one, whose
        // files are all new.
        parent: hash.nullable(),
        // All of its parents, as git abbreviates them, the first first.
        parents: z.array(z.string()),
      })
      .nullable(),
  }),
});

const namedCommit = commit.pick({ hash: true, short: true });

export const rangeRpc = defineRpc({
  name: "commits.range",
  // The two ends of a range of commits, whichever way round, and the commits their group lists.
  input: z.object({ directory: z.string(), ends: z.tuple([hash, hash]), ...range }),
  output: z.object({
    // None where neither end has the other in its history, where the group doesn't list both, or
    // where its diff would have the changes of a commit the group doesn't list, as across a merge of
    // the base.
    range: z
      .object({
        // The end that the other has in its history, and the other.
        older: namedCommit,
        newer: namedCommit,
        // The older end's first parent, which the range's files' diffs go from: none for a commit
        // without one, from which every file is new.
        parent: namedCommit.nullable(),
        // Its commits, the newest first: every one whose changes its files' diffs have.
        commits: z.array(namedCommit.extend({ subject: z.string() })),
      })
      .nullable(),
  }),
});

// The commits a committed diff goes between: from none, every file the other has is new.
const between = { from: hash.nullable(), to: hash };

const committedFile = z.object({
  path: z.string(),
  // The path it was renamed from, where git finds the rename.
  renamedFrom: z.string().nullable(),
  // Whether it's a submodule in either of the two, whose change is of the commit it's at.
  submodule: z.boolean(),
});

export type CommittedFile = z.infer<typeof committedFile>;

// The file at the path, as the committed files list it, or else as one that's neither renamed nor
// a submodule.
export function listedAt(files: readonly CommittedFile[], path: string): CommittedFile {
  return files.find((file) => file.path === path) ?? { path, renamedFrom: null, submodule: false };
}

export const committedFilesRpc = defineRpc({
  name: "commits.files",
  input: z.object({ directory: z.string(), ...between }),
  // The files that differ between the two, as `git diff` lists them, a renamed one once, by its new
  // path.
  output: z.object({ files: z.array(committedFile) }),
});

export const committedCountsRpc = defineRpc({
  name: "commits.counts",
  input: z.object({ directory: z.string(), ...between }),
  // How many files differ between the two, as commits.files lists them, and how many lines their
  // diffs add and remove, as `git diff --numstat` counts them: none of a binary file's.
  output: z.object({
    files: z.int().nonnegative(),
    added: z.int().nonnegative(),
    removed: z.int().nonnegative(),
  }),
});

// A committed file's diff, as diff.read reads an uncommitted one's, without how the review numbers
// its lines, which changes with the worktree, as the diff doesn't.
export const committedDiffRpc = defineRpc({
  name: "commits.diff",
  input: z.object({
    directory: z.string(),
    ...between,
    file: committedFile,
    expand: z.boolean().optional(),
    entire: z.boolean().optional(),
    hideWhitespace,
  }),
  output: diff,
});

// The most committed files whose diffs one view reads.
export const mostCommittedFiles = 100;

// The diffs of the committed files, as diff.read-group reads a group's.
export const committedDiffsRpc = defineRpc({
  name: "commits.diffs",
  input: z.object({
    directory: z.string(),
    ...between,
    files: z.array(committedFile).max(mostCommittedFiles).readonly(),
    hideWhitespace,
  }),
  output: z.object({
    files: z.array(
      z.union([
        diff.extend({ path: z.string() }),
        z.object({ path: z.string(), error: z.string() }),
      ]),
    ),
  }),
});

// How the review numbers the lines of the version the committed diffs of the files at the paths go
// to, the commit, HEAD's or one of those it has, as an uncommitted diff's `review` has it, by path,
// for a view to read with the diffs while the head compared is the worktree, whose lines can be
// commented on. Or of the version the diffs since the last review go from, the tree of the worktree
// reviewed, and then in the merge base too, the commit `base`, if one is given. Not of a file whose
// changes from the commit to HEAD number no lines, as one that's been a binary file since, or can't
// be read, nor of one whose uncommitted changes can't be read as git status listed them. It changes
// with HEAD and the worktree's changes, so it's read apart from the diffs, which don't.
export const committedNumberingRpc = defineRpc({
  name: "commits.numbering",
  input: z.object({
    directory: z.string(),
    to: hash,
    paths: z.array(z.string()).max(mostCommittedFiles).readonly(),
    hideWhitespace,
    base: hash.optional(),
  }),
  output: z.object({ numbered: z.array(z.tuple([z.string(), numbering])) }),
});

const branch = z.object({
  // Its full name, as `refs/remotes/origin/main`.
  ref: z.string(),
  // Its name, a remote one's with its remote, as `origin/main`.
  name: z.string(),
  // The commit it's at, or none where it names a commit the repository hasn't, as one whose
  // objects are lost does: it's listed by name, as Magit lists it, and picking it picks nothing.
  commit: hash.nullable(),
  // Its last commit's subject, and when it was committed, in seconds since 1970: nothing, and
  // never, without a commit.
  subject: z.string(),
  committed: z.int().nullable(),
  // The name of the directory of the worktree that has it checked out, if one has.
  worktree: z.string().nullable(),
});

export type Branch = z.infer<typeof branch>;

export const branchesRpc = defineRpc({
  name: "branches.list",
  input: z.object({ directory: z.string() }),
  // The repository's branches, local and remote ones, but for a remote's `HEAD`, which only names
  // another, the most recently committed to first, and those without a commit last.
  output: z.object({ branches: z.array(branch) }),
});

export const distanceRpc = defineRpc({
  name: "branches.distance",
  input: z.object({ directory: z.string(), of: hash, from: hash }),
  // How many commits the one has that the other hasn't, and the other that the one hasn't.
  output: z.object({ ahead: z.int().nonnegative(), behind: z.int().nonnegative() }),
});

export const fetchedRpc = defineRpc({
  name: "branches.fetched",
  // A remote branch, by its full name.
  input: z.object({ directory: z.string(), ref: z.string() }),
  output: z.object({
    // The branch's remote, by its name, and the last time it's known the branch was fetched from it,
    // in seconds since 1970, which it can have been since: none where nothing says it ever was, nor
    // of a branch of no remote.
    fetched: z.object({ remote: z.string(), at: z.int() }).nullable(),
  }),
});

export const resolveRpc = defineRpc({
  name: "commits.resolve",
  // What's typed in a picker, which can name a commit, as a hash, a tag or `HEAD~3` does.
  input: z.object({ directory: z.string(), text: z.string() }),
  // The commit it names, as `git rev-parse` reads it, if it names one.
  output: z.object({ commit: commit.nullable() }),
});
