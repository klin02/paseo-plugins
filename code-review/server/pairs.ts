import type { LineMap } from "../shared/diff";
import { betweenOf, listCommittedFiles, readOfEach } from "./committed";
import { lineMapOf } from "./line-map";

// A file that differs between two commits: its path in the one the diff goes from and in the other,
// the same one where either hasn't the file, and how the diff numbers its lines, where it does, and
// can be read.
export interface Pair {
  from: string;
  to: string;
  lines: LineMap | undefined;
}

// How the diff between the two commits numbers the lines of a file, by the pair it differs as: none
// of them moves where it doesn't.
export function numberedBy(pair: Pair | undefined): LineMap | undefined {
  return pair === undefined ? [] : pair.lines;
}

// Which of the two commits files are looked up in, by their paths there.
type End = "from" | "to";

// The files at the paths, at that end, that differ between the two commits, or trees, or with none to
// go from, all there are: none for a path both have the same file at. Each is read by the one diff,
// whichever end it's looked up at, as git can pair the lines of a file that repeats some otherwise the
// other way round.
export async function pairsAt(
  directory: string,
  { from, to }: { from: string | null; to: string },
  end: End,
  paths: readonly string[],
  hideWhitespace: boolean | undefined,
): Promise<(path: string) => Pair | undefined> {
  const { files } = await listCommittedFiles({ directory, from, to });

  const changed = files.flatMap((file) => {
    const ends = { from: file.renamedFrom ?? file.path, to: file.path };

    // Stryker disable next-line ConditionalExpression: only saves reading the changes of files at other paths, which are looked up by none of these.
    return paths.includes(ends[end]) ? [{ file, ends }] : [];
  });

  const read = await readOfEach(
    directory,
    await betweenOf(directory, from, to),
    changed.map(({ file }) => file),
    hideWhitespace,
    lineMapOf,
  );

  const linesOf = new Map(read.map((file) => [file.path, file.read]));

  const pairs = new Map(
    changed.map(({ ends }) => [ends[end], { ...ends, lines: linesOf.get(ends.to) }]),
  );

  return (path) => pairs.get(path);
}
