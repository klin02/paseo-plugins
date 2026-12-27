import type { RpcOutput } from "@getpaseo/plugin";

import type { LineMap, diffRpc } from "../shared/diff";
import type { Entry } from "./changes";
import { shownDiffOf } from "./file-changes";
import type { Changes, Side } from "./file-changes";
import { blobOf } from "./index-blob";
import { lineMapOf } from "./line-map";

type Review = NonNullable<RpcOutput<typeof diffRpc>["review"]>;

// A file's changes on each side, as read: none on a side it has none on, and null where they can't
// be read.
export type BothSides = Record<Side, Changes | undefined | null>;

// Which side of each side's diff the index is on: the unstaged diff goes from it, and the staged
// diff to it.
const indexSides = { unstaged: "old", staged: "new" } as const;

// Whether the ids name the same blob, as far as each goes: git status names a blob in full, and a
// diff as git abbreviates it.
function sameBlob(id: string, other: string): boolean {
  return id.startsWith(other) || other.startsWith(id);
}

// Whether the diffs of a file's changes on each side it has some on, as shown, were read of the
// lines of the index git status listed the file with: whether the blobs named for the index are all
// the same, the one git status names in the entries it lists the file in, and the one each diff
// names, of those that name one. git status names none for an untracked file, and a diff that names
// none changes none of its lines.
function sameIndex(listed: readonly Entry[], changes: Record<Side, Changes | undefined>): boolean {
  const named = [
    ...listed.map(({ indexBlob }) => indexBlob),
    ...(["staged", "unstaged"] as const).map((side) => {
      const each = changes[side];

      return each === undefined ? undefined : blobOf(shownDiffOf(each), indexSides[side]);
    }),
  ].flatMap((blob) => blob ?? []);

  return named.every((blob) => named.every((each) => sameBlob(blob, each)));
}

// The file's changes on each side, unless those on one of them can't be read.
function readOnBoth({
  staged,
  unstaged,
}: BothSides): Record<Side, Changes | undefined> | undefined {
  return staged === null || unstaged === null ? undefined : { staged, unstaged };
}

// Whether the file's changes on each side were read of other lines of the index than git status
// listed the file with, in the entries, as while another program stages and unstages, so that
// reading them again may read them of the same. Not where those on a side can't be read, which
// reading them again doesn't change.
export function indexChanged(listed: readonly Entry[], changes: BothSides): boolean {
  const read = readOnBoth(changes);

  return read !== undefined && !sameIndex(listed, read);
}

// How a file's changes on a side number lines, as lineMapOf has it, by its changes there, or where
// it has none there, as a diff of them would: as one that changes nothing does, unless git status
// lists it in the entries as a repository, whose diffs on either side number none.
function lineMapOn(listed: readonly Entry[], changes: Changes | undefined): LineMap | undefined {
  if (changes !== undefined) {
    return lineMapOf(changes);
  }

  return listed.some(({ repository }) => repository !== undefined) ? undefined : [];
}

// How the review numbers the lines of the diffs of the file the uncommitted changes have at the
// path, by its changes on each side, as shown, which git status listed it in the entries with: by
// how the diff of each numbers lines, where it does. Undefined where they weren't read of the lines
// of the index git status listed the file with, or those on a side can't be read or parsed.
export function reviewIn(
  path: string,
  listed: readonly Entry[],
  changes: BothSides,
): Review | undefined {
  const read = readOnBoth(changes);

  if (read === undefined || !sameIndex(listed, read)) {
    return undefined;
  }

  try {
    const review: Review = { path };
    const staged = lineMapOn(listed, read.staged);
    const unstaged = lineMapOn(listed, read.unstaged);

    if (staged !== undefined) {
      review.staged = staged;
    }

    if (unstaged !== undefined) {
      review.unstaged = unstaged;
    }

    return review;
  }
  // Stryker disable next-line BlockStatement: an empty catch has it return undefined all the same.
  catch {
    return undefined;
  }
}

// The file's changes on the side, and on the other, as read, by side.
export function onSides(side: Side, own: BothSides[Side], other: BothSides[Side]): BothSides {
  return side === "staged" ? { staged: own, unstaged: other } : { staged: other, unstaged: own };
}
