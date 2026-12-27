import { replyChangeRpc } from "../shared/replies";
import type { ReplyChange } from "../shared/replies";
import { reviewChangeRpc } from "../shared/review";
import type { ReviewChange } from "../shared/review";

// What a view sends the server at once: writes of its own, in turn.
export interface Sent<Change> {
  writer: string;
  writes: { write: number; changes: Change[] }[];
}

// What keeps text by key though the page goes away, as a browser's localStorage does.
export interface PageStorage {
  readonly length: number;
  key: (index: number) => string | null;
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

// The writes that the workspace's views left as their pages went away, before they heard that the
// workspace keeps them.
export interface LeftWrites<Change> {
  read: () => Sent<Change>[];
  // Keeps the writer's writes, in place of those it left before.
  keep: (sent: Sent<Change>) => void;
  forget: (writer: string) => void;
}

// What a kind of write is left under, before its writer, and what reads the text of those left,
// failing where it can't.
interface Leaving<Change> {
  prefix: string;
  read: (text: string) => Sent<Change> & { workspace: string };
}

// The writes a view left, from what the storage keeps of them, if they're of the workspace and can be
// read.
function writesIn<Change>(
  text: string,
  workspace: string,
  read: Leaving<Change>["read"],
): Sent<Change>[] {
  try {
    const { workspace: of, ...sent } = read(text);

    return of === workspace ? [sent] : [];
  } catch {
    return [];
  }
}

// The writes that the workspace's views left, as the storage keeps each view's under a key of its
// own, so that no window of Paseo takes another's. One it can't read, as of another version of
// Better Diff, is none.
function leftBy<Change>(
  { prefix, read }: Leaving<Change>,
  workspace: string,
  storage: PageStorage,
): LeftWrites<Change> {
  return {
    read: () =>
      Array.from({ length: storage.length }, (_, index) => String(storage.key(index)))
        .filter((key) => key.startsWith(prefix))
        .flatMap((key) => writesIn(String(storage.getItem(key)), workspace, read)),
    keep: (sent) => {
      storage.setItem(`${prefix}${sent.writer}`, JSON.stringify({ workspace, ...sent }));
    },
    forget: (writer) => {
      storage.removeItem(`${prefix}${writer}`);
    },
  };
}

// Those of the workspace's review.
export function leftWrites(workspace: string, storage: PageStorage): LeftWrites<ReviewChange> {
  return leftBy(
    {
      prefix: "better-diff.left-writes.",
      read: (text) => reviewChangeRpc.input.parse(JSON.parse(text)),
    },
    workspace,
    storage,
  );
}

// Those of the workspace's replies pending.
export function leftReplies(workspace: string, storage: PageStorage): LeftWrites<ReplyChange> {
  return leftBy(
    {
      prefix: "better-diff.left-replies.",
      read: (text) => replyChangeRpc.input.parse(JSON.parse(text)),
    },
    workspace,
    storage,
  );
}
