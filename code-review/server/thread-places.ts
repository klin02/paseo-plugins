import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { LineMap } from "../shared/diff";
import type { LineOnSide } from "../shared/placing";
import type { ThreadPlace, threadPlacesRpc } from "../shared/pull-threads";
import type { CommentTarget, MergeBase } from "../shared/review";
import { forward, through } from "../shared/versions";
import { hashOf } from "./commits";
import { localLines } from "./local-files";
import { numberedFiles } from "./numbering";
import type { NumberedFile } from "./numbering";
import { byCommit, findThreads } from "./thread-spots";
import type { FileInCommit, LineInCommit, ThreadSpot } from "./thread-spots";
import { anchorAt, linesAt } from "./version-lines";
import type { Lines } from "./version-lines";

// A version of a file here: how a comment on a line of it is kept, its lines, where they're known, and
// how the diffs to it, in turn, number the lines of a commit GitHub has, each where it does.
interface LocalVersion {
  on: Omit<LineOnSide, "line">;
  lines: Lines | null | undefined;
  diffs: readonly (LineMap | undefined)[];
}

// The number the version has the commit's line at, if it has it, and it's known.
function numberIn({ diffs }: LocalVersion, line: number): number | undefined {
  const steps = diffs.flatMap((hunks) => (hunks === undefined ? [] : [[hunks, forward] as const]));

  return steps.length === diffs.length ? through(steps, line) : undefined;
}

// A file of a commit GitHub has, as it is here: its path, whether HEAD, the uncommitted changes or the
// merge base has it, and its versions, in the order a thread's shown in them.
interface FileHere {
  path: string;
  isHere: boolean;
  versions: readonly LocalVersion[];
}

// The lines files have in HEAD, and in the merge base, or in HEAD where there's none, by their paths
// there.
interface KnownLines {
  inHead: ReadonlyMap<string, Lines | null>;
  inBase: ReadonlyMap<string, Lines | null>;
}

function fileHere(
  { review, headPath, changes, basePath }: NumberedFile,
  { inHead, inBase }: KnownLines,
  base: MergeBase | null,
): FileHere {
  const { path, toHead = [], staged, unstaged, toBase } = review;
  const { head, worktree } = localLines(review, changes, inHead.get(headPath));
  const ofBase = inBase.get(basePath);

  return {
    path,
    isHere:
      inHead.has(headPath) ||
      ofBase !== undefined ||
      changes.staged !== undefined ||
      changes.unstaged !== undefined,
    versions: [
      { on: { side: "new" }, lines: worktree, diffs: [toHead, staged, unstaged] },
      { on: { side: "old" }, lines: head, diffs: [toHead] },
      // Without a merge base, no diff goes to it, so it has none of the commit's lines.
      { on: { side: "old", ...(base && { base }) }, lines: ofBase, diffs: [toBase?.lines] },
    ],
  };
}

// The commit's line in the version, as a comment on it there is kept, with what tells it apart, if the
// version has it.
function lineIn(version: LocalVersion, line: number): LineOnSide | undefined {
  const number = numberIn(version, line) ?? 0;
  const anchor = anchorAt(version.lines, number);

  return anchor && { ...version.on, line: number, anchor };
}

// The line of the commit in each version of its file here that has it, by the version's place among
// them.
function linesHere({ versions }: FileHere, line: number): readonly (LineOnSide | undefined)[] {
  return versions.map((version) => lineIn(version, line));
}

// Whether a line comes after the first there, or isn't there to tell by.
function isAfter(line: LineOnSide | undefined, first: LineOnSide): boolean {
  return line === undefined || line.line > first.line;
}

// What a comment on the thread's lines would be on in each of the versions that has its last line:
// from its first line, if it has one, in the same version, or else in one before that, as a removed
// line is in HEAD where the last is in the worktree. Not from one that comes after the last here, as
// one on the other side of GitHub's diff can.
function targetsOf(
  path: string,
  lasts: readonly (LineOnSide | undefined)[],
  firsts: readonly (LineOnSide | undefined)[] | undefined,
): CommentTarget[] {
  return lasts.flatMap((last, at) => {
    if (last === undefined) {
      return [];
    }

    const start = firsts?.find(
      (first, version) => version >= at && first !== undefined && isAfter(lasts[version], first),
    );

    return start === undefined ? [{ path, ...last }] : [{ path, ...last, start }];
  });
}

// Gives the file of a commit GitHub has as it is here, if the review numbers its lines.
type FileOf = (file: FileInCommit) => FileHere | undefined;

function placeOf(
  { position, last, first, isMissing, files }: ThreadSpot,
  fileOf: FileOf,
): ThreadPlace {
  const here = files.map(fileOf).find((file) => file?.isHere === true);
  const path = here?.path ?? null;

  function nowhere(why: Extract<ThreadPlace, { kind: "nowhere" }>["why"]): ThreadPlace {
    return { kind: "nowhere", why, path };
  }

  function hereOf({ file, line }: LineInCommit) {
    const its = fileOf(file);

    return its && { path: its.path, lines: linesHere(its, line) };
  }

  if (position.isFile) {
    return nowhere("file");
  }

  const gone = path === null ? "noFile" : "gone";

  if (last === undefined && isMissing) {
    return nowhere("missing");
  }

  if (last === undefined) {
    return nowhere(files.some(({ lines }) => lines === null) ? "unread" : gone);
  }

  const lasts = hereOf(last);

  if (lasts === undefined) {
    return nowhere("unread");
  }

  const firsts = first && hereOf(first);

  const on = targetsOf(
    lasts.path,
    lasts.lines,
    firsts?.path === lasts.path ? firsts.lines : undefined,
  );

  return on.length === 0 ? nowhere(gone) : { kind: "lines", on };
}

function filesOf(named: ReadonlyMap<string, NumberedFile>): NumberedFile[] {
  return [...named.values()];
}

export async function placeThreads({
  directory,
  head: pull,
  base,
  threads,
  reviewBase,
  hideWhitespace,
}: RpcInput<typeof threadPlacesRpc>): Promise<RpcOutput<typeof threadPlacesRpc>> {
  const head = await hashOf(directory, "HEAD");

  if (head === undefined) {
    return {
      places: threads.map(({ id }) => [id, { kind: "nowhere", why: "unread", path: null }]),
    };
  }

  const spots = await findThreads(directory, { pull, base }, threads);

  const files = spots.flatMap(({ files: all, last, first }) => [...all, last?.file, first?.file]);

  const numbered = await numberedFiles(directory, byCommit(files), {
    head,
    base: reviewBase?.commit,
    hideWhitespace,
  });

  const every = [...numbered.values()].flatMap(filesOf);

  const [inHead, inBase] = await Promise.all([
    linesAt(
      directory,
      head,
      every.map(({ headPath }) => headPath),
    ),
    linesAt(
      directory,
      reviewBase?.commit ?? head,
      every.map(({ basePath }) => basePath),
    ),
  ]);

  const known = { inHead, inBase };

  // By the commit GitHub has each in, and its path there.
  const here = new Map(
    [...numbered].flatMap(([commit, named]) =>
      [...named].map(([path, file]) => [`${commit}:${path}`, fileHere(file, known, reviewBase)]),
    ),
  );

  return {
    places: spots.map((spot) => [
      spot.id,
      placeOf(spot, ({ commit, path }) => here.get(`${commit}:${path}`)),
    ]),
  };
}
