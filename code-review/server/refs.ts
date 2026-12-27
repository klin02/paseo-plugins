import { basename } from "node:path";

import { z } from "zod";

import { git } from "./git";
import { recordsOf } from "./records";

// A branch, local or remote, as `git for-each-ref` lists it without reading the commit it names.
export interface Tip {
  // Its full name, as `refs/remotes/origin/main`.
  ref: string;
  // The ref it only names, as a remote's `HEAD` names the remote's default branch, or empty.
  names: string;
  // The path of the worktree that has it checked out, or empty.
  worktree: string;
  // The branch `git push` pushes it to, as `@{push}` names it, by its full name, whether or not the
  // repository has it, as before the first push. Empty where git finds none.
  push: string;
  // Its upstream, by its full name, where that's on the remote `git push` pushes it to. Empty where
  // it has none.
  tracked: string | undefined;
  // The hash it names, whether or not the repository has the commit.
  commit: string;
}

// What `git for-each-ref` prints of each branch, each after a NUL, so that the newline it ends each
// branch with ends the last, a hash, which has none of its own.
const tipFields = [
  "refname",
  "symref",
  "worktreepath",
  "push",
  "push:remotename",
  "upstream",
  "upstream:remotename",
  "objectname",
] as const;

const tipFormat = tipFields.map((field) => `%00%(${field})`).join("");

const printedTip = z
  .tuple([
    z.string(),
    z.string(),
    z.string(),
    z.string(),
    z.string(),
    z.string(),
    z.string(),
    z.string(),
  ])
  .transform(([ref, names, worktree, push, pushRemote, upstream, upstreamRemote, commit]) => ({
    ref,
    names,
    worktree,
    push,
    tracked: upstreamRemote === pushRemote ? upstream : undefined,
    commit: commit.trimEnd(),
  }));

// The repository's branches, local and remote ones, by name, as they are though one names a commit
// the repository hasn't: none of what's printed is read from a commit.
export async function tipsOf(directory: string): Promise<Tip[]> {
  const output = await git(directory, "for-each-ref", [
    `--format=${tipFormat}`,
    "refs/heads",
    "refs/remotes",
  ]);

  // Before the first NUL is nothing.
  return recordsOf(output.toString().split("\0").slice(1), tipFields.length, printedTip);
}

// What a branch's last commit says of it: its subject, and when it was committed, in seconds since
// 1970.
interface Last {
  subject: string;
  committed: number;
}

// What `git log` prints of each commit, each ended with a NUL, as the commit is.
const lastFields = ["%H", "%s", "%ct"];

const printedLast = z
  .tuple([z.string(), z.string(), z.coerce.number()])
  .transform(([hash, subject, committed]): [string, Last] => [hash, { subject, committed }]);

// What each of the commits says of a branch at it, by its hash: of those the repository has, as
// git leaves out the others, rather than failing on them.
async function lastOf(directory: string, hashes: readonly string[]): Promise<Map<string, Last>> {
  // Without a commit to log, git logs HEAD's.
  if (hashes.length === 0) {
    return new Map();
  }

  const output = await git(
    directory,
    "log",
    ["--no-walk=unsorted", "--ignore-missing", "--stdin", `--format=${lastFields.join("%x00")}`],
    [],
    { input: Buffer.from(hashes.map((hash) => `${hash}\n`).join("")) },
  );

  return new Map(recordsOf(output.toString().split("\0"), lastFields.length, printedLast));
}

// A branch, with what its last commit says of it.
export interface Ref extends Pick<Tip, "ref" | "names" | "worktree"> {
  // The commit it's at, or none where the repository hasn't the commit it names.
  commit: string | null;
  // Its last commit's subject, and when it was committed: nothing, and never, without a commit.
  subject: string;
  committed: number | null;
}

// Before every time a commit was committed: git has none be before 1970.
const never = -1;

// The branch with what its last commit says of it, if the repository has the commit.
function withLast({ ref, names, worktree, commit }: Tip, last: Last | undefined): Ref {
  return {
    ref,
    names,
    worktree,
    commit: last === undefined ? null : commit,
    subject: last?.subject ?? "",
    committed: last?.committed ?? null,
  };
}

// The branches, with what their last commits say of them, the most recently committed to first, and
// those committed to at once by name, as git sorts them. One that names a commit the repository
// hasn't is listed last, without one, as Magit lists it by name.
export async function refsAt(directory: string, tips: readonly Tip[]): Promise<Ref[]> {
  const last = await lastOf(
    directory,
    tips.map(({ commit }) => commit),
  );

  return tips
    .map((tip) => withLast(tip, last.get(tip.commit)))
    .toSorted((one, other) => (other.committed ?? never) - (one.committed ?? never));
}

const prefixes = ["refs/heads/", "refs/remotes/"];

// The repository's branches, local and remote ones, as refsAt has them.
export async function refsOf(directory: string): Promise<Ref[]> {
  const refs = await refsAt(directory, await tipsOf(directory));

  return refs;
}

// A branch's name, from its full one: a remote one's with its remote, as `origin/main`.
export function nameOf(ref: string): string {
  const prefix = prefixes.find((start) => ref.startsWith(start));

  return prefix === undefined ? ref : ref.slice(prefix.length);
}

// What names each of the branches, from its full name: as nameOf does, unless another of them has
// that name too, as a local branch `origin/main` has a remote's `main`'s. Those are named with what
// tells them apart, as `heads/origin/main` and `remotes/origin/main`, as git names them.
export function namesAmong(refs: readonly Pick<Tip, "ref">[]): (ref: string) => string {
  const named = new Map<string, number>();

  for (const { ref } of refs) {
    named.set(nameOf(ref), (named.get(nameOf(ref)) ?? 0) + 1);
  }

  return (ref) => (named.get(nameOf(ref)) === 1 ? nameOf(ref) : ref.slice("refs/".length));
}

// The name of the directory of the worktree that has the branch checked out, if one has.
export function worktreeOf({ worktree }: Pick<Tip, "worktree">): string | null {
  return worktree === "" ? null : basename(worktree);
}

// The remote branch the branch is pushed to, if the repository can have one, by its full name: its
// `@{push}`, or where git finds none, its upstream, where that's on the remote it's pushed to, as
// of the branch Paseo checks out for a fork's pull request, which it has pushed as `HEAD`, a name
// git finds no `@{push}` by. Not an upstream that's one of the bases, which the branch came off, as
// git has it track the remote branch it's made from.
export function pushedTo(
  tips: readonly Tip[],
  branch: string | null,
  bases: readonly (string | undefined)[],
): string | undefined {
  const tip = tips.find(({ ref }) => ref === branch);
  const target = tip?.push === "" && !bases.includes(tip.tracked) ? tip.tracked : tip?.push;

  return target?.startsWith("refs/remotes/") === true ? target : undefined;
}
