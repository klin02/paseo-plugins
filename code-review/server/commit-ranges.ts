import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { rangeRpc } from "../shared/comparison";
import { commitAt, hashOf, logOf, mergeBaseOf, reaches } from "./commits";
import { git } from "./git";

type Ends = RpcInput<typeof rangeRpc>["ends"];

// The two ends, the one the other has in its history first: none where neither has the other, or
// the repository no longer has one of them.
async function inOrder(directory: string, [one, other]: Ends): Promise<Ends | undefined> {
  const found = await Promise.all([hashOf(directory, one), hashOf(directory, other)]);
  const shared = found.includes(undefined) ? null : await mergeBaseOf(directory, one, other);

  if (shared === one) {
    return [one, other];
  }

  return shared === other ? [other, one] : undefined;
}

// What has git leave out the commits the one has in its history, if there is one.
function without(hash: string | null): string[] {
  return hash === null ? [] : [`^${hash}`];
}

// How many commits `git log` lists of the revisions.
async function countOf(directory: string, revisions: readonly string[]): Promise<number> {
  const output = await git(directory, "rev-list", ["--count", ...revisions]);

  return Number(output.toString());
}

// A commit's hash, in full and as git abbreviates it.
interface Named {
  hash: string;
  short: string;
}

function namesOf({ hash, short }: Named): Named {
  return { hash, short };
}

export async function readRange({
  directory,
  ends,
  to,
  not,
}: RpcInput<typeof rangeRpc>): Promise<RpcOutput<typeof rangeRpc>> {
  const ordered = await inOrder(directory, ends);

  if (ordered === undefined) {
    return { range: null };
  }

  const [older, newer] = await Promise.all([
    commitAt(directory, ordered[0]),
    commitAt(directory, ordered[1]),
  ]);

  const revisions = [newer.hash, ...without(older.parent)];

  const [parent, commits, own, reached] = await Promise.all([
    older.parent === null ? null : commitAt(directory, older.parent),
    logOf(directory, revisions, -1, 0),
    countOf(directory, [...revisions, ...without(not)]),
    reaches(directory, to, newer.hash),
  ]);

  if (!reached || own < commits.length) {
    return { range: null };
  }

  return {
    range: {
      older: namesOf(older),
      newer: namesOf(newer),
      parent: parent === null ? null : namesOf(parent),
      commits: commits.map(({ hash, short, subject }) => ({ hash, short, subject })),
    },
  };
}
