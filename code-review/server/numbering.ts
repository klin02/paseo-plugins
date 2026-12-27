import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import { listedAt } from "../shared/comparison";
import type { CommittedFile, committedNumberingRpc } from "../shared/comparison";
import { readEach } from "./batches";
import { hashOf } from "./commits";
import { listCommittedFiles } from "./committed";
import { numberedBy, pairsAt } from "./pairs";
import type { Pair } from "./pairs";
import type { BothSides } from "./review";
import { uncommittedOf, uncommittedSince } from "./uncommitted";
import type { UncommittedRead } from "./uncommitted";

type Numbering = RpcOutput<typeof committedNumberingRpc>["numbered"][number][1];

// Files of a commit, by their paths in it.
export interface CommitFiles {
  commit: string;
  paths: readonly string[];
}

// A file of a commit as the review has it: how it numbers the file's lines, the path HEAD has it at,
// and the uncommitted changes to it there, and the path the merge base has it at, or where that isn't
// given, HEAD.
export interface NumberedFile {
  review: Numbering;
  headPath: string;
  changes: BothSides;
  basePath: string;
}

// The merge base, with the files that differ between it and HEAD, and how it has a commit's files, by
// their paths in that.
interface InBase {
  commit: string;
  files: readonly CommittedFile[];
  pairOf: (path: string) => Pair | undefined;
}

// How the merge base numbers the lines of the file the commit has at the path, where it has the file
// as the one the branch changes to what HEAD has.
function toBaseOf(path: string, basePath: string, { commit, pairOf }: InBase): Numbering["toBase"] {
  const pair = pairOf(path);
  const lines = numberedBy(pair);

  return lines === undefined || (pair?.to ?? path) !== basePath ? undefined : { commit, lines };
}

// A file of a commit, by its path there: how HEAD has it, and at which path.
interface InHead {
  path: string;
  pair: Pair | undefined;
  headPath: string;
}

// The file the commit has at the path, with the path HEAD has it at: the one the diff to HEAD pairs it
// with, or where the branch moved the merge base's file from there, that it's moved to, as git can take
// a file for moved from the one's and not from the other's, where they differ.
function inHeadOf(path: string, pair: Pair | undefined, inBase: InBase | undefined): InHead {
  const to = pair?.to ?? path;
  const moved = inBase?.files.find(({ renamedFrom }) => renamedFrom === to);

  return { path, pair, headPath: moved?.path ?? to };
}

// The file the commit has at the path, as the review has it: its lines that HEAD still has by the diff
// from the commit to HEAD, and then as uncommittedOf has it, by the file's uncommitted changes, with
// the path HEAD has it at where they rename it, and by the diff from the commit to the merge base,
// where that's given. Undefined where the diff to HEAD numbers no lines, or it or the uncommitted
// changes can't be read.
function numberedFile(
  { path, pair, headPath }: InHead,
  read: UncommittedRead,
  inBase: InBase | undefined,
): NumberedFile | undefined {
  const uncommitted = uncommittedOf(read, headPath);

  if (numberedBy(pair) === undefined || uncommitted === undefined) {
    return undefined;
  }

  const { changes } = uncommitted;
  const review: Numbering = { ...uncommitted.review };

  if (review.path !== headPath) {
    review.headPath = headPath;
  }

  if (pair?.lines !== undefined) {
    review.toHead = pair.lines;
  }

  if (inBase === undefined) {
    return { review, headPath, changes, basePath: headPath };
  }

  const basePath = listedAt(inBase.files, headPath).renamedFrom ?? headPath;
  const toBase = toBaseOf(path, basePath, inBase);

  return { review: { ...review, ...(toBase && { toBase }) }, headPath, changes, basePath };
}

// What the review numbers a commit's lines in: the commit HEAD is at, with the worktree's changes
// since, with whitespace changes hidden where they're to be hidden, and the merge base, if one's
// given.
interface Local {
  head: string;
  base?: string | undefined;
  hideWhitespace: boolean | undefined;
}

// The files of each of the commits, by the commit and their paths there, as the review has them, as
// numberedFile has it, but for those it hasn't. The uncommitted changes are read once for them all.
// None of the files where HEAD is at another commit once they're read.
export async function numberedFiles(
  directory: string,
  commits: readonly CommitFiles[],
  { head, base, hideWhitespace }: Local,
): Promise<ReadonlyMap<string, ReadonlyMap<string, NumberedFile>>> {
  // How the other commit has the files of the one at the paths, by those.
  async function pairsIn(to: string, { commit: from, paths }: CommitFiles) {
    const pairs = await pairsAt(directory, { from, to }, "from", paths, hideWhitespace);

    return pairs;
  }

  const branch =
    base === undefined
      ? undefined
      : { commit: base, ...(await listCommittedFiles({ directory, from: base, to: head })) };

  async function readInBase(files: CommitFiles): Promise<InBase | undefined> {
    const inBase = branch && { ...branch, pairOf: await pairsIn(branch.commit, files) };

    return inBase;
  }

  const inOthers = await readEach(commits, async (files) => {
    const [pairOf, inBase] = await Promise.all([pairsIn(head, files), readInBase(files)]);

    const named = files.paths.map((path) => inHeadOf(path, pairOf(path), inBase));

    return { commit: files.commit, inBase, named };
  });

  const headPaths = inOthers.flatMap(({ named }) => named.map(({ headPath }) => headPath));

  const read = await uncommittedSince(directory, head, headPaths, hideWhitespace);

  return new Map(
    inOthers.map(({ commit, inBase, named }) => {
      const files = named.flatMap((each): [string, NumberedFile][] => {
        const file = read && numberedFile(each, read, inBase);

        return file === undefined ? [] : [[each.path, file]];
      });

      return [commit, new Map(files)];
    }),
  );
}

// How the review numbers the lines of the committed diffs of the files at the paths, which go to the
// commit, by path, as numberedFile has them: of none while HEAD has no commit, or where it moves as
// they're read.
export async function readNumbering({
  directory,
  to,
  paths,
  hideWhitespace,
  base,
}: RpcInput<typeof committedNumberingRpc>): Promise<RpcOutput<typeof committedNumberingRpc>> {
  const head = await hashOf(directory, "HEAD");

  if (head === undefined) {
    return { numbered: [] };
  }

  const local = { head, base, hideWhitespace };
  const numbered = await numberedFiles(directory, [{ commit: to, paths }], local);

  return {
    numbered: [...numbered.values()].flatMap((files) =>
      [...files].map(([path, { review }]): [string, Numbering] => [path, review]),
    ),
  };
}
