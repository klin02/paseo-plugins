import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";

import type {
  changedRpc,
  commitRpc,
  commitsRpc,
  distanceRpc,
  resolveRpc,
} from "../shared/comparison";
import { git } from "./git";
import { outsideOf } from "./outside";
import { recordsOf } from "./records";

// What `git log` prints of each commit: its hash, in full and abbreviated, its parents', in full and
// abbreviated, its author's name, when it was written and committed, its subject, all of its
// message, and the block of trailers at its end, as the message has it.
const fields = ["%H", "%h", "%P", "%p", "%aN", "%at", "%ct", "%s", "%B", "%(trailers)"];

const format = fields.join("%x00");

// The trailers at the message's end, without the newlines they end with: none where git's block of
// them is followed by more, as by a comment a message kept verbatim has after them.
function trailersAtEnd(message: string, trailers: string): string {
  const block = trailers.trimEnd();

  return message.endsWith(block) ? block : "";
}

const logged = z
  .tuple([
    z.string(),
    z.string(),
    z.string(),
    z.string(),
    z.string(),
    z.coerce.number(),
    z.coerce.number(),
    z.string(),
    z.string(),
    z.string(),
  ])
  .transform(
    ([
      hash,
      short,
      parents,
      shortParents,
      author,
      authored,
      committed,
      subject,
      body,
      trailers,
    ]) => {
      // Without the newlines it ends with.
      const message = body.trimEnd();
      // git separates them with spaces.
      const follows = parents === "" ? [] : parents.split(" ");

      return {
        hash,
        short,
        subject,
        author,
        authored,
        committed,
        message,
        trailers: trailersAtEnd(message, trailers),
        follows,
        parent: follows[0] ?? null,
        parents: shortParents === "" ? [] : shortParents.split(" "),
      };
    },
  );

type Logged = z.infer<typeof logged>;

// The commits `git log` lists of the revisions, the newest first, as many as the limit at most,
// after as many of the newest as it's to leave out, or all of them where the limit is -1.
export async function logOf(
  directory: string,
  revisions: readonly string[],
  limit: number,
  skip: number,
): Promise<Logged[]> {
  const output = await git(directory, "log", [
    `--format=${format}`,
    `--skip=${skip}`,
    `--max-count=${limit}`,
    ...revisions,
  ]);

  return recordsOf(output.toString().split("\0"), fields.length, logged);
}

// A commit as a group's row shows it.
function listed({ hash, short, subject, author, authored }: Logged) {
  return { hash, short, subject, author, authored };
}

// What `git log` takes for the commits the one has that the other hasn't, or all it has.
function revisionsOf(to: string, not: string | null): string[] {
  return not === null ? [to] : [to, `^${not}`];
}

// The hashes of the revisions' commits the remote branch at the commit hasn't, if there's one.
async function unpushedOf(
  directory: string,
  revisions: readonly string[],
  pushed: string | null,
): Promise<ReadonlySet<string>> {
  if (pushed === null) {
    return new Set();
  }

  const output = await git(directory, "rev-list", [...revisions, `^${pushed}`]);

  return new Set(output.toString().split("\n"));
}

export async function listCommits({
  directory,
  to,
  not,
  pushed,
  limit,
  skip = 0,
}: RpcInput<typeof commitsRpc>): Promise<RpcOutput<typeof commitsRpc>> {
  const revisions = revisionsOf(to, not);

  const [commits, outside, unpushed] = await Promise.all([
    // One more than it lists says whether there are more.
    logOf(directory, revisions, limit + 1, skip),
    outsideOf(directory, to, not),
    unpushedOf(directory, revisions, pushed),
  ]);

  return {
    commits: commits.slice(0, limit).map((commit) =>
      Object.assign(listed(commit), {
        follows: commit.follows,
        outside: outside(commit.hash),
        outsideBefore: outside(commit.parent),
        unpushed: unpushed.has(commit.hash),
      }),
    ),
    more: commits.length > limit,
  };
}

// Each of the commits of the page, by its hash, with its first parent, as `git diff-tree --stdin`
// reads a commit to diff from that parent alone: a merge commit's others left out, and none for a
// commit without one. A line each, and after the newline that ends the last, an empty one, which
// diff-tree prints back as it is, after all it prints.
async function firstParentsOf(
  directory: string,
  revisions: readonly string[],
  limit: number,
  skip: number,
): Promise<string> {
  const output = await git(directory, "rev-list", [
    "--parents",
    `--skip=${skip}`,
    `--max-count=${limit}`,
    ...revisions,
  ]);

  return output
    .toString()
    .split("\n")
    .map((line) => `${line.split(" ").slice(0, 2).join(" ")}\n`)
    .join("");
}

// How many files `git diff-tree --stdin` lists for each commit, by its hash: the hash it prints
// before them, then for each its modes, blobs and status, and its path, and for a renamed one,
// whose status starts with R, the path it was renamed from before it. It prints nothing of a
// commit that changes none.
function changedIn(output: string): Map<string, number> {
  const changed = new Map<string, number>();
  const printed = output.split("\0").values();
  // Stryker disable next-line StringLiteral: diff-tree prints a commit's hash before its files, so no file is counted before it names a commit.
  let commit = "";

  for (const field of printed) {
    const status = field.split(" ")[4];

    if (status === undefined) {
      commit = field;
    } else {
      changed.set(commit, (changed.get(commit) ?? 0) + 1);

      if (status.startsWith("R")) {
        printed.next();
      }

      printed.next();
    }
  }

  return changed;
}

export async function countChanged({
  directory,
  to,
  not,
  limit,
  skip = 0,
}: RpcInput<typeof changedRpc>): Promise<RpcOutput<typeof changedRpc>> {
  const commits = await firstParentsOf(directory, revisionsOf(to, not), limit, skip);

  const output = await git(directory, "diff-tree", ["--stdin", "--root"], [], {
    input: Buffer.from(commits),
  });

  return { changed: [...changedIn(output.toString())].map(([hash, files]) => ({ hash, files })) };
}

// The commit both have in common that `git diff one...other` starts from, or none where they have
// no common history.
export async function mergeBaseOf(
  directory: string,
  one: string,
  other: string,
): Promise<string | null> {
  const output = await git(directory, "merge-base", [one, other]);
  const printed = output.toString().trim();

  return printed === "" ? null : printed;
}

// Whether the other has the commit in its history.
export async function reaches(directory: string, other: string, commit: string): Promise<boolean> {
  const common = await mergeBaseOf(directory, other, commit);

  return common === commit;
}

// The hash of the commit the text names, as `git rev-parse` reads it, if it names one: text that
// starts as an option does names what follows the end of the options.
export async function hashOf(directory: string, text: string): Promise<string | undefined> {
  const output = await git(directory, "rev-parse", [
    "--verify",
    "--quiet",
    "--end-of-options",
    `${text}^{commit}`,
  ]);

  // git prints the hash on a line, alone: nothing for what names nothing, more for a range, and
  // `^` before it for what leaves a commit out, as `^main` does.
  const printed = output.toString();

  return /^[0-9a-f]+\n$/u.test(printed) ? printed.trim() : undefined;
}

// The commit with the hash, which the repository has. git prints the NUL that ends it after its
// fields.
export async function commitAt(directory: string, hash: string): Promise<Logged> {
  const output = await git(directory, "log", [`--format=${format}`, "--max-count=1", hash]);

  return logged.parse(output.toString().split("\0").slice(0, -1));
}

// The commit the text names, if it names one.
async function commitNamed(directory: string, text: string): Promise<Logged | undefined> {
  const hash = await hashOf(directory, text);
  const commit = hash === undefined ? undefined : await commitAt(directory, hash);

  return commit;
}

// The commit the text names, as a row shows it, if it names one.
export async function namedCommit(
  directory: string,
  text: string,
): Promise<ReturnType<typeof listed> | undefined> {
  const commit = await commitNamed(directory, text);

  return commit === undefined ? undefined : listed(commit);
}

export async function readCommit({
  directory,
  hash,
  to,
  not,
}: RpcInput<typeof commitRpc>): Promise<RpcOutput<typeof commitRpc>> {
  const commit = await commitNamed(directory, hash);

  if (commit === undefined) {
    return { commit: null };
  }

  const [reached, left] = await Promise.all([
    reaches(directory, to, hash),
    not === null ? false : reaches(directory, not, hash),
  ]);

  return { commit: reached && !left ? commit : null };
}

export async function resolveCommit({
  directory,
  text,
}: RpcInput<typeof resolveRpc>): Promise<RpcOutput<typeof resolveRpc>> {
  const commit = await namedCommit(directory, text);

  return { commit: commit ?? null };
}

// How many commits each of the two has that the other hasn't.
export async function distanceBetween(
  directory: string,
  one: string,
  other: string,
): Promise<{ one: number; other: number }> {
  const output = await git(directory, "rev-list", ["--count", "--left-right", `${one}...${other}`]);

  const [left, right] = output.toString().split("\t").map(Number);

  return { one: Number(left), other: Number(right) };
}

export async function readDistance({
  directory,
  of,
  from,
}: RpcInput<typeof distanceRpc>): Promise<RpcOutput<typeof distanceRpc>> {
  const { one, other } = await distanceBetween(directory, of, from);

  return { ahead: one, behind: other };
}
