import { readFile } from "node:fs/promises";

import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";

import { compared } from "../shared/comparison";
import type { Compared, Pickable, branchesRpc, comparisonRpc } from "../shared/comparison";
import { distanceBetween, hashOf, mergeBaseOf, namedCommit } from "./commits";
import { git } from "./git";
import { pullRequestBases } from "./pull-requests";
import { nameOf, namesAmong, pushedTo, refsAt, refsOf, tipsOf, worktreeOf } from "./refs";
import type { Ref, Tip } from "./refs";
import { gitPathOf, paseoWorktreeFile } from "./repository";
import { detached } from "./status-fields";
import { versionOf } from "./version";

// What Paseo keeps of a worktree it made, in a file in the worktree's git directory, as its
// versions 1 and 2 have it: the branch it made the worktree from, or the one picked as its base in
// Paseo since, by its full name, and by its name without `refs/heads/`, or a remote's prefix, alone
// where Paseo kept the worktree before it kept the full name. Paseo writes version 1 as it makes a
// worktree, and version 2 once it gives it a port of its own. A branch of a remote other than
// `origin`, as `upstream/main`, it keeps by the name it was picked by, without `refs/remotes/`.
const paseoWorktree = z.object({
  version: z.literal([1, 2]),
  baseRef: z
    .string()
    .transform((ref) => (ref.startsWith("refs/") ? ref : `refs/remotes/${ref}`))
    .optional(),
  baseRefName: z
    .string()
    .transform((name) => `refs/heads/${name}`)
    .optional(),
});

// The base Paseo keeps for the worktree, by its full name, if it keeps one: none for a worktree it
// didn't make, or where the file isn't as versions 1 and 2 have it. Kept by its name alone, it's
// the local branch of that name, as Paseo takes it.
async function paseoBaseOf(directory: string): Promise<string | undefined> {
  try {
    const kept = await readFile(await gitPathOf(directory, paseoWorktreeFile));
    const { baseRef, baseRefName } = paseoWorktree.parse(JSON.parse(kept.toString()));

    return baseRef ?? baseRefName;
  }
  // Stryker disable next-line BlockStatement: an empty catch has it return undefined all the same.
  catch {
    return undefined;
  }
}

// The branch checked out, by its full name, or none while HEAD names a commit.
async function checkedOut(directory: string): Promise<string | null> {
  const output = await git(directory, "symbolic-ref", ["--quiet", "HEAD"]);
  const printed = output.toString().trim();

  return printed === "" ? null : printed;
}

// The repository's branches, with what names each, as namesAmong has it.
interface Branches {
  refs: readonly Ref[];
  name: (ref: string) => string;
}

// A branch, as one of the two compared, by its name among the branches, unless it names a commit
// the repository hasn't, which nothing can be compared with.
function comparedRef({ ref, commit }: Ref, { name }: Branches): Compared | undefined {
  return commit === null ? undefined : { name: name(ref), ref, commit };
}

// The commit with the hash, as one of the two compared, if the repository has it.
async function comparedCommit(directory: string, hash: string): Promise<Compared | undefined> {
  const commit = await namedCommit(directory, hash);

  return commit === undefined ? undefined : { name: commit.short, ref: null, commit: commit.hash };
}

// The worktree's HEAD: the branch checked out, with the commit it's at, if it has one, or the
// commit HEAD names, which it does while it names no branch.
async function worktreeOn(directory: string): Promise<Compared> {
  const ref = await checkedOut(directory);

  if (ref === null) {
    return compared.parse(await comparedCommit(directory, "HEAD"));
  }

  const commit = await hashOf(directory, "HEAD");

  return { name: nameOf(ref), ref, commit: commit ?? null };
}

// What's compared as either of the two, besides a branch or a commit picked: the worktree's HEAD,
// and the default base, if there's one.
interface Usual {
  worktree: Compared;
  defaultBase: Compared | undefined;
}

// What a tab picked, as one of the two compared, if the repository still has it: the worktree's
// HEAD, while it has a commit, the default base, a branch by its full name, with the commit it
// names, or a commit by its hash.
async function pickedOf(
  directory: string,
  branches: Branches,
  { worktree, defaultBase }: Usual,
  picked: Pickable,
): Promise<Compared | undefined> {
  if (picked === "worktree") {
    return worktree.commit === null ? undefined : worktree;
  }

  if (picked === "default") {
    return defaultBase;
  }

  if (!picked.startsWith("refs/")) {
    const commit = await comparedCommit(directory, picked);

    return commit;
  }

  const ref = branches.refs.find((branch) => branch.ref === picked);

  return ref === undefined ? undefined : comparedRef(ref, branches);
}

// The branches the default base is the first of that the repository has, after the one kept for the
// branch checked out, its pull request's, the one Paseo keeps and the one the remote's HEAD names.
const usualBases = [
  "refs/remotes/origin/main",
  "refs/remotes/origin/master",
  "refs/heads/main",
  "refs/heads/master",
];

type DefaultFrom = NonNullable<RpcOutput<typeof comparisonRpc>["defaultFrom"]>;

// What says which base is the default one: the one the workspace keeps for the branch checked out,
// those that are the base of the branch's pull request, or have its name, and which each is, and the
// one Paseo keeps for the worktree.
interface GivenBases {
  kept: string | undefined;
  pullRequest: readonly [DefaultFrom, string][];
  paseo: string | undefined;
}

// The branches that can be the default base, whether or not the repository has them, by their full
// names, and which each is, the first first: the one kept for the branch checked out, its pull
// request's, those with that one's name, the one Paseo keeps for the worktree, the remote's default
// branch, and the usual ones.
function baseCandidates(
  refs: readonly Ref[],
  { kept, pullRequest, paseo }: GivenBases,
): [DefaultFrom, string | undefined][] {
  const remoteHead = refs.find(({ ref }) => ref === "refs/remotes/origin/HEAD");

  return [
    ["kept", kept],
    ...pullRequest,
    ["paseo", paseo],
    ["remote", remoteHead?.names],
    ...usualBases.map((ref): [DefaultFrom, string] => ["usual", ref]),
  ];
}

// The default base, and which it is: the first of the candidates the repository has, with the
// commit it names, other than the branch checked out.
function defaultBaseOf(
  branches: Branches,
  candidates: readonly [DefaultFrom, string | undefined][],
  checkedOutRef: string | null,
): { base: Compared; from: DefaultFrom } | undefined {
  const [first] = candidates.flatMap(([from, candidate]) => {
    const branch = branches.refs.find(({ ref }) => ref === candidate && ref !== checkedOutRef);
    const base = branch === undefined ? undefined : comparedRef(branch, branches);

    return base === undefined ? [] : [{ base, from }];
  });

  return first;
}

// The remote branch the head is pushed to, as one of the two compared, if the repository has it, as
// it does once it's been pushed, and it isn't the base, whose commits the head's are listed without
// already.
function pushTargetOf(
  branches: Branches,
  target: string | undefined,
  base: Compared | null,
): Compared | null {
  const branch = branches.refs.find(({ ref }) => ref === target && ref !== base?.ref);

  return branch === undefined ? null : (comparedRef(branch, branches) ?? null);
}

// Where a comparison of the two starts from, and how many commits each has that the other hasn't:
// none, and no commits, while either has no commit.
async function between(directory: string, base: string | null, head: string | null) {
  if (base === null || head === null) {
    return { mergeBase: null, ahead: 0, behind: 0 };
  }

  const [mergeBase, distance] = await Promise.all([
    mergeBaseOf(directory, base, head),
    distanceBetween(directory, head, base),
  ]);

  return { mergeBase, ahead: distance.one, behind: distance.other };
}

// Whether the one picked is the branch the worktree has checked out.
function isCheckedOut({ ref }: Compared, worktree: Compared): boolean {
  return ref !== null && ref === worktree.ref;
}

// What the commits' groups, the two compared and the branches a picker lists change with, besides
// HEAD: each branch's commit, the worktree that has it checked out, where it's pushed, and the base
// Paseo keeps for the worktree.
interface Sources {
  tips: Tip[];
  paseoBase: string | undefined;
}

export async function comparedSources(directory: string): Promise<Sources> {
  const [tips, paseoBase] = await Promise.all([tipsOf(directory), paseoBaseOf(directory)]);

  return { tips, paseoBase };
}

// What HEAD is on: the branch it names, by its name, or `detached`, and the commit it's at, if any.
interface On {
  branch: string;
  commit: string | null;
}

// The version of what's read of the repository's commits and branches, which changes with what HEAD
// is on, what the comparison's sources are, and what's given of the changed files git reads
// commits by, as git status lists them, where it's asked.
export function commitsVersion(
  on: On,
  { tips, paseoBase }: Sources,
  readBy: readonly unknown[] = [],
): string {
  return versionOf(JSON.stringify([on.branch, on.commit, tips, paseoBase, readBy]));
}

export async function readComparison({
  directory,
  bases,
  pullRequest,
  base: pickedBase,
  head: pickedHead,
}: RpcInput<typeof comparisonRpc>): Promise<RpcOutput<typeof comparisonRpc>> {
  const [sources, worktree] = await Promise.all([
    comparedSources(directory),
    worktreeOn(directory),
  ]);

  const kept = Object.entries(bases).find(([branch]) => branch === worktree.ref)?.[1];
  const refs = await refsAt(directory, sources.tips);
  const branches = { refs, name: namesAmong(refs) };

  // Paseo can have read it before another branch was checked out.
  const ofBranch = worktree.ref === `refs/heads/${pullRequest?.branch}` ? pullRequest : null;

  const candidates = baseCandidates(refs, {
    kept,
    // Stryker disable next-line ArrayDeclaration: no branch has the name that's there instead.
    pullRequest: ofBranch === null ? [] : await pullRequestBases(directory, ofBranch),
    paseo: sources.paseoBase,
  });

  const byDefault = defaultBaseOf(branches, candidates, worktree.ref);
  const defaultBase = byDefault?.base;
  const usual = { worktree, defaultBase };

  const [head, base] = await Promise.all([
    pickedOf(directory, branches, usual, pickedHead),
    pickedOf(directory, branches, usual, pickedBase),
  ]);

  // The worktree as the head is the worktree itself, with its uncommitted changes, as is the
  // branch checked out.
  const otherHead =
    head === undefined || pickedHead === "worktree" || isCheckedOut(head, worktree) ? null : head;

  const comparedWith = base ?? defaultBase ?? null;

  const target = pushedTo(
    sources.tips,
    (otherHead ?? worktree).ref,
    candidates.map(([, ref]) => ref),
  );

  return {
    worktree,
    head: otherHead,
    base: comparedWith,
    picked: {
      base: base === undefined ? "default" : pickedBase,
      head: otherHead === null ? "worktree" : pickedHead,
    },
    defaultBase: defaultBase ?? null,
    defaultFrom: byDefault?.from ?? null,
    pullRequest: ofBranch,
    pushed: pushTargetOf(branches, target, comparedWith),
    ...(await between(directory, comparedWith?.commit ?? null, (otherHead ?? worktree).commit)),
    version: commitsVersion(
      {
        branch: worktree.ref === null ? detached : nameOf(worktree.ref),
        commit: worktree.commit,
      },
      sources,
    ),
  };
}

export async function listBranches({
  directory,
}: RpcInput<typeof branchesRpc>): Promise<RpcOutput<typeof branchesRpc>> {
  const refs = await refsOf(directory);
  const name = namesAmong(refs);

  return {
    // A remote's HEAD only names another branch.
    branches: refs
      .filter((ref) => ref.names === "")
      .map((ref) => ({
        ref: ref.ref,
        name: name(ref.ref),
        commit: ref.commit,
        subject: ref.subject,
        committed: ref.committed,
        worktree: worktreeOf(ref),
      })),
  };
}
