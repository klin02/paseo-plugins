import { listedAt } from "../shared/comparison";
import type { PullSide } from "../shared/github";
import { squeezed } from "../shared/placing";
import type { ThreadPosition } from "../shared/pull-threads";
import { readEach } from "./batches";
import { hashOf } from "./commits";
import type { CommitFiles } from "./numbering";
import { pullBaseOf } from "./pull-commits";
import { listPullFiles } from "./pull-diff";
import { linesAt } from "./version-lines";
import type { Lines } from "./version-lines";

// The commit each side of a diff of GitHub's has, where it's here: on the right, the pull request's,
// or the one a thread was made on, and on the left, the merge base of that and the pull request's
// base.
type SideCommits = Record<PullSide, string | undefined>;

async function sideCommitsOf(
  directory: string,
  commit: string,
  base: string,
): Promise<SideCommits> {
  const [here, mergeBase] = await Promise.all([
    hashOf(directory, commit),
    pullBaseOf(directory, { head: commit, base }),
  ]);

  return { RIGHT: here, LEFT: mergeBase ?? undefined };
}

// The numbers GitHub has a thread's lines at, and the commits they're in.
interface Spot {
  lines: NonNullable<ThreadPosition["now"]>;
  commits: SideCommits;
}

// A file of a commit, by its path, if the commit's here.
interface Wanted {
  commit: string | undefined;
  path: string;
}

// A file in a commit GitHub has: its path there, the one the pull request has it at, and its lines,
// null where they can't be read, or it has none, as a binary file, and undefined where the commit
// hasn't the file.
export interface FileInCommit {
  commit: string;
  path: string;
  pullPath: string;
  lines: Lines | null | undefined;
}

// The files whose commits are here, by those, each once.
export function byCommit(wanted: readonly (Wanted | undefined)[]): CommitFiles[] {
  const paths = new Map<string, Set<string>>();

  for (const file of wanted) {
    if (file?.commit !== undefined) {
      paths.set(file.commit, (paths.get(file.commit) ?? new Set()).add(file.path));
    }
  }

  return [...paths].map(([commit, each]) => ({ commit, paths: [...each] }));
}

// Reads the files wanted, by the paths the pull request has them at: each at the path its commit has it
// at, where the pull request, whose commit is `pull`, where that's here, has renamed it since.
async function readFiles(
  directory: string,
  pull: string | undefined,
  wanted: readonly Wanted[],
): Promise<FileInCommit[]> {
  const read = await readEach(byCommit(wanted), async ({ commit, paths }) => {
    const files = await listPullFiles(directory, { from: commit, to: pull ?? commit });

    const named = paths.map((pullPath) => ({
      pullPath,
      path: listedAt(files, pullPath).renamedFrom ?? pullPath,
    }));

    const linesOf = await linesAt(
      directory,
      commit,
      named.map(({ path }) => path),
    );

    return named.map(({ pullPath, path }) => ({
      commit,
      path,
      pullPath,
      lines: linesOf.get(path),
    }));
  });

  return read.flat();
}

function fileIn(
  files: readonly FileInCommit[],
  commit: string | undefined,
  pullPath: string,
): FileInCommit | undefined {
  return files.find((file) => file.commit === commit && file.pullPath === pullPath);
}

// The files a thread at the lines there is on.
function wantedAt({ side, path }: ThreadPosition, { lines, commits }: Spot): Wanted[] {
  return [side, lines.start?.side ?? side].map((each) => ({ commit: commits[each], path }));
}

// A line's text, but for its whitespace, as `gh` gives it, which writes each control character as two
// that show, as `^[` for the one that starts a colour.
function toldBy(text: string): string {
  return squeezed(text).replaceAll(
    /\p{Cc}/gu,
    (control) => `^${String.fromCodePoint((Number(control.codePointAt(0)) % 128) + 64)}`,
  );
}

// Whether the thread's last line is at the spot: whether its file there has the line, and with the
// text GitHub gives the thread, if it gives any, as for some moments after a push GitHub has threads
// at the numbers of other lines.
function isAt(
  { side, path, text }: ThreadPosition,
  { lines, commits }: Spot,
  files: readonly FileInCommit[],
): boolean {
  const has = fileIn(files, commits[side], path)?.lines?.[lines.line - 1];

  return has !== undefined && (text === null || toldBy(has) === toldBy(text));
}

// A line of a file in a commit GitHub has.
export interface LineInCommit {
  file: FileInCommit;
  line: number;
}

// A thread, by its ID, and where GitHub has it.
interface Thread {
  id: string;
  position: ThreadPosition;
}

// Where a thread is among the commits GitHub has that are here: its last line, and its first where
// it's on several, if it's found, whether a commit it could have been found in isn't here, and its
// file in the pull request's commit and merge base, for the path the file has here.
export interface ThreadSpot extends Thread {
  last?: LineInCommit | undefined;
  first?: LineInCommit | undefined;
  isMissing: boolean;
  files: FileInCommit[];
}

// The lines a thread that's at the spot has there.
function linesAtSpot(
  { side, path }: ThreadPosition,
  { lines: { line, start }, commits }: Spot,
  files: readonly FileInCommit[],
): Pick<ThreadSpot, "last" | "first"> {
  function lineAt(on: PullSide, number: number): LineInCommit | undefined {
    const file = fileIn(files, commits[on], path);

    return file && { file, line: number };
  }

  return { last: lineAt(side, line), first: start ? lineAt(start.side, start.line) : undefined };
}

// Finds each of the threads of the pull request, by its commit and its base's: where GitHub has it now,
// or else where it was made.
export async function findThreads(
  directory: string,
  { pull, base }: { pull: string; base: string },
  threads: readonly Thread[],
): Promise<ThreadSpot[]> {
  const now = await sideCommitsOf(directory, pull, base);

  function nowOf({ now: lines }: ThreadPosition): Spot[] {
    return lines === null ? [] : [{ lines, commits: now }];
  }

  const current = await readFiles(
    directory,
    now.RIGHT,
    threads.flatMap(({ position }) => [
      ...[position.side, "RIGHT" as const].map((side) => ({
        commit: now[side],
        path: position.path,
      })),
      ...nowOf(position).flatMap((spot) => wantedAt(position, spot)),
    ]),
  );

  const madeOn = new Set<string>();

  for (const { position } of threads) {
    // Stryker disable next-line ArrowFunction: only saves reading commits whose lines aren't looked at.
    if (position.made && !nowOf(position).some((spot) => isAt(position, spot, current))) {
      madeOn.add(position.made.commit);
    }
  }

  const made = new Map(
    await readEach([...madeOn], async (commit) => {
      const commits = await sideCommitsOf(directory, commit, base);

      return [commit, commits] as const;
    }),
  );

  function madeOf({ made: lines }: ThreadPosition): Spot[] {
    if (lines === null) {
      return [];
    }

    const commits = made.get(lines.commit);

    return commits === undefined ? [] : [{ lines, commits }];
  }

  const earlier = await readFiles(
    directory,
    now.RIGHT,
    threads.flatMap(({ position }) => madeOf(position).flatMap((spot) => wantedAt(position, spot))),
  );

  const files = [...current, ...earlier];

  return threads.map(({ id, position }): ThreadSpot => {
    const { side, path } = position;
    const spots = [...nowOf(position), ...madeOf(position)];
    const spot = spots.find((each) => isAt(position, each, files));
    const commits = new Set([now[side], now.RIGHT]);

    return {
      id,
      position,
      ...(spot && linesAtSpot(position, spot, files)),
      isMissing: position.made === null || spots.some((each) => each.commits[side] === undefined),
      files: files.filter((file) => file.pullPath === path && commits.has(file.commit)),
    };
  });
}
