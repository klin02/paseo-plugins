import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { fetchedRpc } from "../shared/comparison";
import { git } from "./git";
import { remotesFetched } from "./remotes";
import { repositoryOf } from "./repository";

// A remote branch: its full name, its remote's name, the URL that's fetched from, and its name
// there.
interface RemoteBranch {
  ref: string;
  remote: string;
  url: string;
  name: string;
}

// The remote branch with the full name, of the remote whose name it has, if there's one, or the
// longest of those, as of `a` and `a/b`.
async function remoteBranchOf(directory: string, ref: string): Promise<RemoteBranch | undefined> {
  const remotes = await remotesFetched(directory);

  const [longest] = remotes
    .map(({ remote, url }) => ({ remote, url, start: `refs/remotes/${remote}/` }))
    .filter(({ start }) => ref.startsWith(start))
    .toSorted((one, other) => other.start.length - one.start.length);

  if (longest === undefined) {
    return undefined;
  }

  const { remote, url, start } = longest;

  return { ref, remote, url, name: ref.slice(start.length) };
}

// The URL as git names it in `FETCH_HEAD`: without who it's fetched as, nor the `.git` and the
// slashes it ends with.
function namedInFetchHead(url: string): string {
  return url
    .replace(/^(?<scheme>[a-z+]+:\/\/)?[^/]*@/u, "$<scheme>")
    .replace(/(?:\.git)?\/*$/u, "");
}

// When the `FETCH_HEAD` in the git directory was written, in seconds since 1970, if the last fetch
// in its worktree fetched the branch, which it then has, moved or not.
async function writtenIn(gitDirectory: string, { url, name }: RemoteBranch): Promise<number[]> {
  const path = join(gitDirectory, "FETCH_HEAD");

  try {
    const [written, { mtimeMs }] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    const line = `\tbranch '${name}' of ${namedInFetchHead(url)}`;

    return written.split("\n").some((printed) => printed.endsWith(line))
      ? [Math.floor(mtimeMs / 1000)]
      : [];
  } catch {
    return [];
  }
}

// When each `FETCH_HEAD` of the repository's worktrees that has the branch was written.
async function writtenOf(directory: string, branch: RemoteBranch): Promise<number[]> {
  const { common } = await repositoryOf(directory);
  const records = join(common, "worktrees");
  // Stryker disable next-line ArrayDeclaration: where there are no records, none by any name has one.
  const others = await readdir(records).catch(() => []);

  const written = await Promise.all(
    [common, ...others.map((name) => join(records, name))].map(async (gitDirectory) => {
      const times = await writtenIn(gitDirectory, branch);

      return times;
    }),
  );

  return written.flat();
}

// What a reflog says of a fetch that moved the branch it's of, and of one of all the remote's
// branches, or a clone, which can have moved another alone: a command without a branch after the
// remote, with options before or after it, and what Paseo says after its own, or git after any.
const fetchedAny = "^(fetch|pull)[ :]";

const fetchedAll =
  "^(clone: |(fetch|pull)( -[^ ]+)*( [^- :][^ :]*)?( -[^ ]+)*( \\(paseo background fetch\\))?(:|$))";

// When the newest entry that says so was written in the reflogs git is told to read, in seconds
// since 1970, if one was.
async function loggedIn(directory: string, reflogs: string, says: string): Promise<number[]> {
  const output = await git(directory, "log", [
    "--walk-reflogs",
    "--extended-regexp",
    `--grep-reflog=${says}`,
    "--max-count=1",
    "--date=unix",
    "--format=%gD",
    reflogs,
  ]);

  // As `refs/remotes/origin/main@{1700000000}`.
  return Array.from(output.toString().matchAll(/@\{(?<at>\d+)\}/gu), ([, at]) => Number(at));
}

export async function readFetched({
  directory,
  ref,
}: RpcInput<typeof fetchedRpc>): Promise<RpcOutput<typeof fetchedRpc>> {
  const branch = await remoteBranchOf(directory, ref);

  if (branch === undefined) {
    return { fetched: null };
  }

  const read = await Promise.all([
    writtenOf(directory, branch),
    loggedIn(directory, ref, fetchedAny),
    loggedIn(directory, `--remotes=${branch.remote}`, fetchedAll),
  ]);

  const times = read.flat();

  return {
    fetched: times.length === 0 ? null : { remote: branch.remote, at: Math.max(...times) },
  };
}
