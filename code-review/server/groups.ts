import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { applyGroupRpc, groupRpc } from "../shared/diff";
import { batchedChanges, readEach } from "./batches";
import { readStatus } from "./changes";
import type { Entry } from "./changes";
import { collapsed, generatedPaths } from "./collapse";
import { applyChanges, diffOf, inTurn } from "./diff";
import type { ChangedFile } from "./diff";
import { changesIn } from "./file-changes";
import type { Changes } from "./file-changes";
import { groupSides, groupsOf, listingsOf } from "./grouping";
import { highlightedTogether } from "./highlight";
import type { UnhighlightedDiff } from "./highlight";
import { reviewIn } from "./review";
import { readOtherSide } from "./uncommitted";

type Group = RpcInput<typeof groupRpc>["group"];

type GroupFile =
  | { shown: UnhighlightedDiff & { path: string }; changed: ChangedFile }
  // Where the changes can't be read.
  | { shown: { path: string; error: string }; changed: undefined };

// The file, with its changes, as a diff of several read them, or else as its own diff reads them,
// or why they can't be read, which leaves the group's other files to be read: git can't open a file
// it has no permission to read, and diffs a file replaced by a directory together with what's in
// the directory.
async function readFile(
  directory: string,
  listed: readonly Entry[],
  path: string,
  group: Group,
  batched: Changes | undefined,
  hideWhitespace: boolean | undefined,
): Promise<GroupFile> {
  try {
    const changes =
      batched ?? (await changesIn(directory, listed, path, groupSides[group], hideWhitespace));

    const diff = diffOf(changes);

    return { shown: Object.assign(diff, { path }), changed: { path, changes } };
  } catch (error) {
    return { shown: { path, error: String(error) }, changed: undefined };
  }
}

// The group's files, or those of them at the paths, in the order git status lists them.
function groupPaths(
  entries: readonly Entry[],
  group: Group,
  paths: readonly string[] | undefined,
): string[] {
  const { [group]: grouped } = groupsOf(entries);

  if (paths === undefined) {
    return grouped;
  }

  const wanted = new Set(paths);

  return grouped.filter((path) => wanted.has(path));
}

// The group's files, as git status lists them, each by the entries that list it, with whitespace
// changes hidden where they're to be hidden.
async function filesOf(
  directory: string,
  listings: ReadonlyMap<string, readonly Entry[]>,
  group: Group,
  hideWhitespace?: boolean,
): Promise<GroupFile[]> {
  const batched = await batchedChanges(directory, listings, groupSides[group], hideWhitespace);

  const files = await readEach([...listings], async ([path, listed]) => {
    const file = await readFile(directory, listed, path, group, batched.get(path), hideWhitespace);

    return file;
  });

  return files;
}

export async function readGroup({
  directory,
  group,
  paths,
  hideWhitespace,
}: RpcInput<typeof groupRpc>): Promise<RpcOutput<typeof groupRpc>> {
  const entries = await readStatus(directory);
  const listings = listingsOf(entries, groupPaths(entries, group, paths));

  const side = groupSides[group];

  const [files, onBothSides] = await Promise.all([
    filesOf(directory, listings, group, hideWhitespace),
    readOtherSide(directory, entries, [...listings.keys()], side, hideWhitespace),
  ]);

  const generated = await generatedPaths(
    directory,
    files.map(({ shown }) => shown.path),
  );

  const shown = await highlightedTogether((highlight) =>
    files.map(async (groupFile) => {
      if (groupFile.changed === undefined) {
        return groupFile.shown;
      }

      const { shown: file, changed } = groupFile;
      const { listed, changes } = onBothSides(changed.path, changed.changes);
      const review = reviewIn(changed.path, listed, changes);
      const reviewed = review === undefined ? file : { ...file, review };
      const read = await highlight(collapsed(reviewed, generated.has(file.path)), file.path, false);

      return read;
    }),
  );

  return { files: shown };
}

export async function applyGroup({
  directory,
  group,
  operation,
  paths,
  selected,
}: RpcInput<typeof applyGroupRpc>): Promise<RpcOutput<typeof applyGroupRpc>> {
  const status = await inTurn(directory, async () => {
    const entries = await readStatus(directory);
    const read = groupPaths(entries, group, selected === true ? paths : undefined);
    const listed = new Set(paths);

    if (read.length !== listed.size || read.some((path) => !listed.has(path))) {
      return { status: "stale" } as const;
    }

    const files = await filesOf(directory, listingsOf(entries, read), group);

    await applyChanges(
      directory,
      operation,
      files.flatMap(({ changed }) => changed ?? []),
    );

    return { status: "applied" } as const;
  });

  return status;
}
