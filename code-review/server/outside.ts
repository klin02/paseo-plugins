import { git } from "./git";

// Commits by their hashes, each with its own and those of its parents, and after them all in turn.
type Walked = ReadonlyMap<string, readonly string[]>;

// The commits `git rev-list` walks of the revisions, and after the newline that ends the last, an
// empty one, which no other follows.
async function walked(directory: string, revisions: readonly string[]): Promise<Walked> {
  const output = await git(directory, "rev-list", [
    "--parents",
    "--topo-order",
    "--reverse",
    ...revisions,
  ]);

  return new Map(
    output
      .toString()
      .split("\n")
      .map((line) => [line.replace(/ .*/u, ""), line.split(" ")]),
  );
}

// The parents of the commits that aren't among them, each once.
function parentsLeftOut(commits: Walked): string[] {
  return [...new Set([...commits.values()].flat())].filter((parent) => !commits.has(parent));
}

// The histories of the commits, back to the best commit they all have in common, if they have one,
// before which none of them is.
async function historiesOf(directory: string, commits: readonly string[]): Promise<Walked> {
  if (commits.length < 2) {
    return new Map();
  }

  const output = await git(directory, "merge-base", ["--octopus", ...commits]);
  const shared = output.toString().split("\n").slice(0, -1);
  const histories = await walked(directory, [...commits, "--not", ...shared]);

  return histories;
}

// The bits either has.
function either(one: bigint, other: bigint): bigint {
  return one | other;
}

// How many bits it has.
function countOf(bits: bigint): number {
  return bits.toString(2).replaceAll("0", "").length;
}

// How much a commit, by its hash, has in its history of what a group of commits leaves out: those
// the one has that the other hasn't, or without another, all the one has, which leaves out none.
// What counts is how many it has of the commits left out that those listed come right after, which
// all it has of the rest are in the histories of. So of two commits, one of which has the other in
// its history, both have as many only where they have the same of what's left out. The hash is of a
// commit listed, or of a parent of one, or null for none.
export async function outsideOf(
  directory: string,
  to: string,
  not: string | null,
): Promise<(hash: string | null) => number> {
  const listed: Walked = not === null ? new Map() : await walked(directory, [to, `^${not}`]);
  const leftOut = parentsLeftOut(listed);
  const histories = await historiesOf(directory, leftOut);

  const bits = new Map<string | null, bigint>(
    leftOut.map((hash, index) => [hash, 1n << BigInt(index)]),
  );

  // Which of the commits left out each commit has in its history, itself included, by their bits:
  // none without a commit.
  const has = new Map<string | null, bigint>();

  function hasOf(hash: string | null): bigint {
    return has.get(hash) ?? bits.get(hash) ?? 0n;
  }

  for (const [hash, each] of [...histories, ...listed]) {
    let all = 0n;

    for (const one of each) {
      all = either(all, hasOf(one));
    }

    has.set(hash, all);
  }

  return (hash) => countOf(hasOf(hash));
}
