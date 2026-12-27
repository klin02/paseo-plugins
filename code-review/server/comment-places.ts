import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import { isRead, placedIn } from "../shared/placing";
import type { CommentPlace, commentPlacesRpc } from "../shared/posting";
import type { ReviewComment } from "../shared/review";
import { readLocalFiles } from "./local-files";
import { pullBaseOf } from "./pull-commits";
import { listPullFiles, readPullRows } from "./pull-diff";
import type { Row } from "./pull-diff";
import { readPulledFiles } from "./pull-lines";
import type { Found, PullLine, PulledFile } from "./pull-lines";

// Where GitHub has a comment's last line, and of one on several, its first.
interface Ends {
  last: Found;
  first: Found | undefined;
}

// Where GitHub has the lines a comment's lines are in the versions of its file now, or why that can't
// be told.
function endsOf(comment: ReviewComment, { versions, find }: PulledFile): Ends {
  const target = placedIn(comment, versions);

  if (target === undefined) {
    return { last: { why: isRead(comment, versions) ? "gone" : "unread" }, first: undefined };
  }

  return { last: find(target), first: target.start && find(target.start) };
}

// Where a comment goes, by where GitHub has its lines, and the rows its diff shows of the file: on all
// of them, where it shows both the first and the last, in that order, and else on the last alone. It
// can't go anywhere where GitHub hasn't its first line or its last, or doesn't show the last.
function placeOf({ last, first }: Ends, rows: ReadonlyMap<string, readonly Row[]>): CommentPlace {
  function rowOf({ path, side, line }: PullLine): number {
    return rows.get(path)?.findIndex((row) => row[side] === line) ?? -1;
  }

  if ("why" in last) {
    return { kind: "not", why: last.why };
  }

  const lastRow = rowOf(last);

  if (lastRow === -1) {
    return { kind: "not", why: "outside" };
  }

  if (first === undefined) {
    return { kind: "postable", place: last, isWhole: true };
  }

  if ("why" in first) {
    return { kind: "not", why: first.why };
  }

  const { path, side, line } = first;
  const firstRow = rowOf(first);

  return path === last.path && firstRow !== -1 && firstRow < lastRow
    ? { kind: "postable", place: { ...last, start: { side, line } }, isWhole: true }
    : { kind: "postable", place: last, isWhole: false };
}

export async function placeComments({
  directory,
  head: pull,
  base,
  reviewBase,
  hideWhitespace,
  comments,
}: RpcInput<typeof commentPlacesRpc>): Promise<RpcOutput<typeof commentPlacesRpc>> {
  const pullBase = await pullBaseOf(directory, { head: pull, base });

  if (pullBase === null) {
    return { places: null };
  }

  const paths = [...new Set(comments.map(({ path }) => path))];

  const [files, local] = await Promise.all([
    listPullFiles(directory, { from: pullBase, to: pull }),
    readLocalFiles(directory, paths, hideWhitespace),
  ]);

  if (local === undefined) {
    return { places: comments.map(({ id }) => [id, { kind: "not", why: "unread" }]) };
  }

  const compared = { pull, pullBase, files };
  const pulled = await readPulledFiles(directory, compared, local, reviewBase, hideWhitespace);

  const placed = pulled.flatMap((file) =>
    comments
      .filter(({ path }) => path === file.path)
      .map((comment) => ({ id: comment.id, ends: endsOf(comment, file) })),
  );

  const shown = new Set(
    placed.map(({ ends }) => ("path" in ends.last ? ends.last.path : undefined)),
  );

  const rows = await readPullRows(
    directory,
    { from: pullBase, to: pull },
    // Stryker disable next-line MethodExpression: only saves reading the diffs of files no comment's on.
    files.filter(({ path }) => shown.has(path)),
  );

  return {
    places: placed.map(({ id, ends }) => [id, placeOf(ends, rows)]),
  };
}
