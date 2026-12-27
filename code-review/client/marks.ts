import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { createContext } from "react";

import type { diffRpc } from "../shared/diff";
import type { Mark, ReviewChange } from "../shared/review";
import type { markRpc, reviewedRpc } from "../shared/snapshots";
import type { Committed } from "./committed-files";
import { uncommittedSide } from "./groups";
import type { GroupName, OpenFile, Repositories } from "./groups";
import { shownFileKey } from "./shown-diffs";

type Kind = RpcOutput<typeof diffRpc>["kind"];

// The paths of the files that are as they were marked, in each of the versions diffs go to.
export type Marked = RpcOutput<typeof reviewedRpc>["marked"];

// The files of each group that are marked as reviewed. None of a group whose files can't be.
export type MarkedFiles = Readonly<Partial<Record<GroupName, ReadonlySet<string> | undefined>>>;

// What the files marked as reviewed show with, and what marks them.
export interface Marks {
  marked: MarkedFiles;
  // Marks the files at the paths in the group, or if they're all marked, unmarks them.
  toggle: (group: GroupName, paths: readonly string[]) => void;
}

// The panel's.
// Stryker disable next-line ObjectLiteral: all that shows files shows them in the panel, which gives its own.
export const MarksContext = createContext<Marks>({ marked: {}, toggle: () => {} });

// Which of the versions the diffs of the group's files go to, if its files can be marked: the
// index's, for one staged, the worktree's, for another uncommitted one, and for the committed files,
// what theirs do.
function versionIn(
  group: GroupName,
  committed: Pick<Committed, "markedVersion"> | undefined,
): keyof Marked | undefined {
  if (group === "committed") {
    return committed?.markedVersion;
  }

  return group === "staged" ? "index" : "worktree";
}

// Whether a file whose diff is of the kind can be marked: not a submodule whose files alone changed,
// or a repository inside the worktree, as git has no version of what changed in either.
function canBeMarked(kind: Kind | undefined): boolean {
  return kind !== "submodule files" && kind !== "repository";
}

// Whether the file is marked, of its group's, if it can be.
export function isMarked(
  marked: MarkedFiles,
  { group, path }: OpenFile,
  kind?: Kind,
): boolean | undefined {
  return canBeMarked(kind) ? marked[group]?.has(path) : undefined;
}

// How many of the files at the paths in the group are marked.
export function markedCount(
  marked: MarkedFiles,
  group: GroupName,
  paths: readonly string[],
): number {
  return paths.filter((path) => marked[group]?.has(path) === true).length;
}

// What a group's heading is called, with how many of its files are marked, if any are.
export function headingLabel(heading: string, reviewed: number): string {
  return reviewed === 0 ? heading : `${heading}, ${reviewed} reviewed`;
}

interface MarksRead {
  // The files that are as they were marked, as last read, once they have been.
  marked: Marked | undefined;
  // The files marked, however they are now.
  marks: readonly Pick<Mark, "path">[];
  // Those being marked.
  marking: readonly OpenFile[];
}

// The files marked in each group: those read as marked, but for those unmarked since, and those
// being marked.
export function markedFiles(
  { marked, marks, marking }: MarksRead,
  committed: Pick<Committed, "markedVersion"> | undefined,
): MarkedFiles {
  const still = new Set(marks.map(({ path }) => path));

  function markedOf(group: GroupName): ReadonlySet<string> | undefined {
    const version = versionIn(group, committed);

    if (version === undefined) {
      return undefined;
    }

    const read = marked === undefined ? [] : marked[version].filter((path) => still.has(path));

    return new Set([
      ...read,
      ...marking.flatMap((file) => (file.group === group ? [file.path] : [])),
    ]);
  }

  return {
    modified: markedOf("modified"),
    untracked: markedOf("untracked"),
    staged: markedOf("staged"),
    committed: markedOf("committed"),
  };
}

// The files being marked, which show as marked from when they're pressed until what's marked is
// read again with them.
export interface Marking {
  // The files, the same list until it changes, and what hears that it has, until the function it
  // gives is called.
  files: () => readonly OpenFile[];
  subscribe: (listener: () => void) => () => void;
  start: (files: readonly OpenFile[]) => void;
  // Ends marking the files, as once one is unmarked.
  end: (files: readonly OpenFile[]) => void;
  // Has the file wait only for what's marked to be read again, as it's marked now, and says whether
  // it was still being marked.
  marked: (file: OpenFile) => boolean;
  // Ends marking those that only wait for it, once what's marked is read again.
  read: () => void;
}

export function markingFiles(): Marking {
  const listeners = new Set<() => void>();
  let marking = new Map<string, { file: OpenFile; made: boolean }>();
  let files: readonly OpenFile[] = [];

  function change(next: typeof marking): void {
    marking = next;
    files = [...next.values()].map(({ file }) => file);

    for (const listener of listeners) {
      listener();
    }
  }

  return {
    files: () => files,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    start: (started) => {
      change(
        new Map([
          ...marking,
          ...started.map((file) => [shownFileKey(file), { file, made: false }] as const),
        ]),
      );
    },
    end: (ended) => {
      const keys = new Set(ended.map(shownFileKey));

      change(new Map([...marking].filter(([key]) => !keys.has(key))));
    },
    marked: (file) => {
      const key = shownFileKey(file);
      const waiting = marking.has(key);

      if (waiting) {
        change(new Map([...marking, [key, { file, made: true }]]));
      }

      return waiting;
    },
    read: () => {
      if ([...marking.values()].some(({ made }) => made)) {
        change(new Map([...marking].filter(([, { made }]) => !made)));
      }
    },
  };
}

type MarkInput = RpcInput<typeof markRpc>;

// What a mark of the group's files is of: the uncommitted diffs on a side, as they're read with
// whitespace changes hidden or not, or what the committed files' go to. None where those go to
// nothing.
function markedTo(
  group: GroupName,
  committed: Pick<Committed, "between"> | undefined,
  hideWhitespace: boolean,
): MarkInput["to"] | undefined {
  const side = uncommittedSide(group);

  if (side !== undefined) {
    return { side, hideWhitespace };
  }

  return committed?.between === undefined ? undefined : { commit: committed.between.to };
}

// What marking files says of those whose diffs have changed since they were shown: the first, and
// how many there are.
function staleMarks(first: string, count: number): string {
  return count === 1
    ? `${first} changed after it was shown, so it isn't marked as reviewed. It's been reloaded.`
    : `${count} files changed after they were shown, so they aren't marked as reviewed. They've been reloaded.`;
}

// What pressing Reviewed acts with.
export interface Marker {
  marked: MarkedFiles;
  // The uncommitted files that are submodules, or repositories inside the worktree, once they're
  // listed.
  repositories: Partial<Record<GroupName, Repositories[keyof Repositories]>> | undefined;
  committed: Pick<Committed, "between"> | undefined;
  hideWhitespace: boolean;
  // The diff shown of the file, if one is.
  shownDiff: (file: OpenFile) => { kind: Kind; version: string } | undefined;
  marking: Marking;
  // Marks the files as their diffs show them.
  mark: (input: Pick<MarkInput, "to" | "files">) => Promise<RpcOutput<typeof markRpc>>;
  onChange: (change: ReviewChange) => void;
  // Hears why files weren't marked, as their diffs have changed since they were shown.
  onStale: (message: string) => void;
  // Hears why none could be.
  failed: (message: string) => void;
}

// Marks the files at the paths in the group, which show as marked at once, but for those unmarked
// again by the time they are.
async function mark(
  group: GroupName,
  paths: readonly string[],
  to: MarkInput["to"],
  { marking, shownDiff, mark: ask, onChange, onStale, failed }: Marker,
): Promise<void> {
  const files = paths.map((path) => ({ group, path }));

  marking.start(files);

  try {
    const { marks, stale } = await ask({
      to,
      files: files.map((file) => ({ path: file.path, version: shownDiff(file)?.version ?? null })),
    });

    const made = marks.filter(({ path }) => marking.marked({ group, path }));

    marking.end(stale.map((path) => ({ group, path })));

    if (made.length > 0) {
      onChange({ kind: "mark", marks: made });
    }

    const [first] = stale;

    if (first !== undefined) {
      onStale(staleMarks(first, stale.length));
    }
  } catch (error) {
    marking.end(files);
    failed(error instanceof Error ? error.message : String(error));
  }
}

// Marks the files at the paths in the group, of those that can be, as reviewed, or if they all are,
// unmarks them, in every group. Whether one can be is as its diff shows it, if it does, as its
// checkbox has it, which may have been read since the files were listed, as once a submodule whose
// files changed is at another commit.
export async function pressReviewed(
  group: GroupName,
  paths: readonly string[],
  marker: Marker,
): Promise<void> {
  const { marked, repositories, committed, hideWhitespace, shownDiff, marking, onChange } = marker;
  const kinds = new Map(repositories?.[group]);

  const reviewed = new Map(
    paths.map((path) => {
      const file = { group, path };

      return [path, isMarked(marked, file, shownDiff(file)?.kind ?? kinds.get(path))];
    }),
  );

  const already = paths.filter((path) => reviewed.get(path) === true);
  const unmarked = paths.filter((path) => reviewed.get(path) === false);
  const to = markedTo(group, committed, hideWhitespace);

  if (unmarked.length === 0 && already.length > 0) {
    marking.end(marking.files().filter(({ path }) => already.includes(path)));
    onChange({ kind: "unmark", paths: already });
  } else if (to !== undefined && unmarked.length > 0) {
    await mark(group, unmarked, to, marker);
  }
}
