import { listedAt } from "../shared/comparison";
import type { CommittedFile } from "../shared/comparison";
import type { PullSide } from "../shared/github";
import { squeezed } from "../shared/placing";
import type { LineOnSide, Versions } from "../shared/placing";
import type { Unpostable } from "../shared/posting";
import type { MergeBase } from "../shared/review";
import { backward } from "../shared/versions";
import { mergeBaseOf } from "./commits";
import { listCommittedFiles } from "./committed";
import type { LocalFile, LocalFiles } from "./local-files";
import { numberedBy, pairsAt } from "./pairs";
import type { Pair } from "./pairs";
import { linesAt } from "./version-lines";
import type { Lines } from "./version-lines";

// A line GitHub has: the path the pull request has its file at, and its number on its side.
export interface PullLine {
  path: string;
  side: PullSide;
  line: number;
}

// Where GitHub has a line of the review's, or why it hasn't.
export type Found = PullLine | { why: Unpostable };

// How a commit GitHub has compares with one here, by the paths files have in that.
type Pairs = (path: string) => Pair | undefined;

// How HEAD compares with the pull request's commit, and with the last commit the two have in common,
// or where they have none, with no files at all.
interface ByHead {
  fromPull: Pairs;
  fromCommon: Pairs;
}

async function readByHead(
  directory: string,
  pull: string,
  head: string,
  headPaths: readonly string[],
  hideWhitespace: boolean | undefined,
): Promise<ByHead> {
  async function pairsFrom(from: string | null): Promise<Pairs> {
    const pairs = await pairsAt(directory, { from, to: head }, "to", headPaths, hideWhitespace);

    return pairs;
  }

  const [fromPull, fromCommon] = await Promise.all([
    pairsFrom(pull),
    pairsFrom(await mergeBaseOf(directory, pull, head)),
  ]);

  return { fromPull, fromCommon };
}

// The number HEAD has the line of HEAD's or the worktree's at, if it has it.
function inHead(
  { side, line }: LineOnSide,
  { review: { staged, unstaged } = {} }: LocalFile,
): number | undefined {
  if (side === "old") {
    return line;
  }

  const inIndex = unstaged && backward(unstaged, line);

  return inIndex === undefined ? undefined : staged && backward(staged, inIndex);
}

// Where the pull request's commit has the line of HEAD's or the worktree's, by the line HEAD has it
// at. Where HEAD has it and that hasn't, whether the last commit both have in common has it says
// which of the two changed it since.
function onRight(on: LineOnSide, file: LocalFile, { fromPull, fromCommon }: ByHead): Found {
  const line = inHead(on, file);

  if (line === undefined) {
    return { why: "uncommitted" };
  }

  const pair = fromPull(file.headPath);
  const lines = numberedBy(pair);

  if (lines === undefined) {
    return { why: "unread" };
  }

  const inPull = backward(lines, line);

  if (inPull !== undefined) {
    return { path: pair?.from ?? file.headPath, side: "RIGHT", line: inPull };
  }

  const common = numberedBy(fromCommon(file.headPath));

  return { why: common && backward(common, line) !== undefined ? "changed" : "unpushed" };
}

// The review's merge base, with the path it has a file at that HEAD has at another, and the file's
// lines there, and how it compares with the pull request's.
interface ByBase {
  base: MergeBase;
  pathOf: (path: string) => string;
  linesOf: (path: string) => Lines | null;
  fromPullBase: Pairs;
}

async function readByBase(
  directory: string,
  base: MergeBase,
  pullBase: string,
  head: string,
  paths: readonly string[],
  hideWhitespace: boolean | undefined,
): Promise<ByBase> {
  const { commit } = base;
  const { files } = await listCommittedFiles({ directory, from: commit, to: head });

  function pathOf(path: string): string {
    return listedAt(files, path).renamedFrom ?? path;
  }

  const basePaths = paths.map(pathOf);

  const [lines, fromPullBase] = await Promise.all([
    linesAt(directory, commit, basePaths),
    pairsAt(directory, { from: pullBase, to: commit }, "to", basePaths, hideWhitespace),
  ]);

  return { base, pathOf, linesOf: (path) => lines.get(pathOf(path)) ?? null, fromPullBase };
}

// Where the pull request's merge base has the line of the review's, by the path of the line's file
// there, and the files the pull request changes, which has a file it doesn't change at the same path.
function onLeft(
  line: number,
  basePath: string,
  fromPullBase: Pairs,
  files: readonly CommittedFile[],
): Found {
  const pair = fromPullBase(basePath);
  const lines = numberedBy(pair);

  if (lines === undefined) {
    return { why: "unread" };
  }

  const inPullBase = backward(lines, line);

  if (inPullBase === undefined) {
    return { why: "notInBase" };
  }

  const pullPath = pair?.from ?? basePath;
  const file = files.find((each) => (each.renamedFrom ?? each.path) === pullPath);

  return { path: file?.path ?? pullPath, side: "LEFT", line: inPullBase };
}

// What the pull request is compared by: its commit, the merge base GitHub compares that with, and the
// files that differ between them.
export interface PullCompared {
  pull: string;
  pullBase: string;
  files: readonly CommittedFile[];
}

// A file the uncommitted changes have at a path: its versions that comments are placed in, as the view
// that shows them has them, and where GitHub has a line of one of those.
export interface PulledFile {
  path: string;
  versions: Versions;
  find: (on: LineOnSide) => Found;
}

// A version's lines as comments are placed on them, if they're known.
function squeezedLines(lines: Lines | null | undefined): Versions["head"] {
  return lines ? lines.map(squeezed) : lines;
}

// Reads where GitHub has the lines of the files, in HEAD, in the worktree and in the merge base, if
// there's one, each by the one diff from GitHub's version to the one here, so that a comment posted
// comes back on the line it was made on.
export async function readPulledFiles(
  directory: string,
  { pull, pullBase, files }: PullCompared,
  local: LocalFiles,
  reviewBase: MergeBase | null,
  hideWhitespace: boolean | undefined,
): Promise<PulledFile[]> {
  const { head } = local;
  const paths = local.files.map(({ path }) => path);
  const headPaths = local.files.map(({ headPath }) => headPath);

  const [byHead, byBase] = await Promise.all([
    readByHead(directory, pull, head, headPaths, hideWhitespace),
    reviewBase && readByBase(directory, reviewBase, pullBase, head, paths, hideWhitespace),
  ]);

  return local.files.map((file) => ({
    path: file.path,
    versions: {
      head: squeezedLines(file.lines.head),
      worktree: squeezedLines(file.lines.worktree),
      mergeBase: byBase && {
        base: byBase.base,
        lines: squeezedLines(byBase.linesOf(file.path)),
      },
    },
    find: (on) => {
      const inBase = on.base && byBase;

      return inBase
        ? onLeft(on.line, inBase.pathOf(file.path), inBase.fromPullBase, files)
        : onRight(on, file, byHead);
    },
  }));
}
