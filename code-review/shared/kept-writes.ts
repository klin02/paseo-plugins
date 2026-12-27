import { z } from "zod";

// How many views' last writes a workspace keeps the numbers of.
const writersKept = 16;

// The number of the last write a workspace keeps made in something of its own of each of the views
// that wrote it last, the latest last, so that a write sent again isn't made again, though the plugin's
// server started again since. They're kept at once with what's written, so the workspace never keeps a
// write's changes without its number, or the number without them.
export const takenWrites = z.array(z.tuple([z.string(), z.int().positive()]));

type Taken = z.infer<typeof takenWrites>;

// The number of the writer's last write kept: none for a writer that's made none, or that the workspace
// no longer keeps the number of.
export function takenOf({ taken }: { taken: Taken }, writer: string): number {
  return taken.find(([each]) => each === writer)?.[1] ?? 0;
}

// Writes a view sends: every one it hasn't heard is kept, each with its number, and what it changes.
interface Sent<Change> {
  writer: string;
  writes: readonly { write: number; changes: readonly Change[] }[];
}

// The changes of the writes the workspace doesn't keep already, one after another, with the numbers it
// keeps once they're made: without those of the views that wrote longest ago, beyond as many as it
// keeps. Undefined where it keeps every write, as where they're sent again.
export function unmadeOf<Change>(
  before: { taken: Taken },
  { writer, writes }: Sent<Change>,
): { changes: Change[]; taken: Taken } | undefined {
  const kept = takenOf(before, writer);
  const unmade = writes.filter(({ write }) => write > kept);
  const last = unmade.at(-1);

  if (last === undefined) {
    return undefined;
  }

  const others = before.taken.filter(([each]) => each !== writer);
  const latest: Taken[number] = [writer, last.write];

  return {
    changes: unmade.flatMap(({ changes }) => changes),
    taken: [...others, latest].slice(-writersKept),
  };
}
