import { debounced } from "./debounce";
import type { LeftWrites, Sent } from "./left-writes";

// What tells a view from every other, on this client and the host's others.
export function newWriter(): string {
  return `${Date.now()}-${Math.random()}`;
}

// What a view's told the workspace keeps, and how many of the view's own writes are made in it.
interface Told<Value> {
  taken: number;
  value: Value;
}

// What a view shows of what the workspace keeps, as the plugin's server has it kept, and what changes
// it.
export interface Writing<Value, Change> {
  // What tells the view's writes from others'.
  writer: string;
  // What the view shows, the same until it changes, and what hears that it has, until the function it
  // gives is called.
  value: () => Value;
  subscribe: (listener: () => void) => () => void;
  // Makes the changes, which show at once, and resolves once the workspace keeps them.
  change: (...changes: Change[]) => Promise<void>;
  // Sends at once, as the page goes away, as once Paseo reloads, what would otherwise wait its
  // turn: the writes the workspace hasn't kept yet, the one under way too, as it may never reach
  // the server, and the changes made since, all together. The server makes each once, and the view
  // sends them again in turn, should the page stay. What's sent then can be lost, so they're left for
  // the next view of the workspace to send too.
  leave: () => void;
  // Sends the writes that the workspace's views left as their pages went away, before any of its own.
  resend: () => void;
  // Hears what the workspace keeps: where that can't be read, the view goes on showing what it did.
  told: (told?: Told<Value>) => void;
}

// How changes are made of what's kept.
export interface Changing<Value, Change> {
  // What a workspace that keeps none has.
  none: Value;
  changedBy: (value: Value, changes: readonly Change[]) => Value;
  // The change as the server reads it, so that the view shows what it will.
  read: (change: Change) => Change;
  // What shows next, with what's the same in it as what showed before the same as it was.
  shownNext: (next: Value, shown: Value) => Value;
  // The changes not sent yet, once those are made after them, without any they take the place of.
  joined: (unsent: readonly Change[], made: readonly Change[]) => Change[];
  // The change as the view leaves it, made of what was kept before it, as it may reach the server long
  // after it was made.
  leaving: (change: Change, before: Value) => Change;
}

export interface Keeping<Change> {
  writer: string;
  // Sends writes to the server, which answers once the workspace keeps them.
  send: (sent: Sent<Change>) => Promise<void>;
  // Hears that a change couldn't be kept.
  failed: () => void;
  // The writes that the workspace's views left.
  left: LeftWrites<Change>;
}

// How many milliseconds after a write couldn't be kept it's tried again.
const retryAfter = 5000;

interface Written<Change> {
  write: number;
  changes: Change[];
  kept: (() => void)[];
}

// What the workspace keeps, as the view was last told, with the view's own changes it hasn't been
// told of yet made after it, in the order the view made them. The view's told only of what the
// workspace keeps, with how many of the view's writes are made in it, so what it's told of is never
// taken back, and a write shows over it until the view's told of it, whether the server's answer or
// what the view's told reaches it first. The view sends its changes to the server one write at a
// time, in turn, the changes made while one is under way together in the next, so that the server
// makes them in the order the view made them. Whatever it sends has every write it hasn't heard is
// kept, from the first, as what it sends at once as the page goes away has the one under way with
// the one after it, so that the workspace keeps a write only with those before it, whichever of
// what's sent the host can't keep. The server makes each view's write after those that reached it
// before, so a change of another view's shows, under this view's own, once the view's told of it,
// and once it's told of this view's too, they're as the workspace keeps them, as on every other
// view. A write that can't be kept still shows, says so, and is tried again every five seconds,
// without saying so again, until it's kept, or at once with the next change, which says so again
// where it fails.
export function writing<Value, Change>(
  { none, changedBy, read, shownNext, joined, leaving }: Changing<Value, Change>,
  { writer, send, failed, left }: Keeping<Change>,
): Writing<Value, Change> {
  const listeners = new Set<() => void>();
  let heard = none;
  // The writes not yet kept, in turn, and those the view hasn't been told of yet.
  const unkept: Written<Change>[] = [];
  let unseen: Written<Change>[] = [];
  // The changes made since the last write started, and what hears that they're kept.
  let unsent: Change[] = [];
  let unsentKept: (() => void)[] = [];
  // What other views left that isn't kept yet.
  let resending: readonly Sent<Change>[] = [];
  let written = 0;
  let sending = false;
  const retrying = debounced(retryAfter);
  let shown = none;

  function show(): void {
    const next = changedBy(heard, [...unseen.flatMap(({ changes }) => changes), ...unsent]);

    if (JSON.stringify(next) !== JSON.stringify(shown)) {
      shown = shownNext(next, shown);

      for (const listener of listeners) {
        listener();
      }
    }
  }

  // Has the changes made since the last write started make the next write, if there are any.
  function writeUnsent(): void {
    if (unsent.length === 0) {
      return;
    }

    written += 1;

    const next = { write: written, changes: unsent, kept: unsentKept };

    unsent = [];
    unsentKept = [];
    unkept.push(next);
    unseen.push(next);
  }

  // The writes not yet kept, in turn, or else one of the changes made since.
  function nextWrites(): Written<Change>[] {
    if (unkept.length === 0) {
      writeUnsent();
    }

    return [...unkept];
  }

  // The view's writes as it leaves them.
  function writesLeft(): Sent<Change>["writes"] {
    let before = heard;

    return unseen.map(({ write, changes }) => ({
      write,
      changes: changes.map((change) => {
        const asLeft = leaving(change, before);

        before = changedBy(before, [change]);

        return asLeft;
      }),
    }));
  }

  async function sendLeft(): Promise<void> {
    await Promise.all(
      resending.map(async (sent) => {
        await send(sent);
        left.forget(sent.writer);
      }),
    );
    resending = [];
  }

  async function sendWrites(writes: readonly Written<Change>[]): Promise<void> {
    await send({ writer, writes: writes.map(({ write, changes }) => ({ write, changes })) });
  }

  // Sends the writes without hearing whether they're kept, as the page goes away.
  async function sendLeaving(writes: readonly Written<Change>[]): Promise<void> {
    try {
      await sendWrites(writes);
    } catch {
      // Sent again in turn, should the page stay.
    }
  }

  async function sendNext(again: boolean): Promise<void> {
    if (sending) {
      return;
    }

    const next = nextWrites();

    if (next.length === 0 && resending.length === 0) {
      return;
    }

    sending = true;

    try {
      if (resending.length > 0) {
        await sendLeft();
      }

      if (next.length > 0) {
        await sendWrites(next);
      }

      unkept.splice(0, next.length);
      sending = false;

      if (unkept.length === 0) {
        left.forget(writer);
      }

      for (const kept of next.flatMap((write) => write.kept)) {
        kept();
      }

      void sendNext(false);
    } catch {
      sending = false;

      if (!again) {
        failed();
      }

      retrying.set(() => {
        void sendNext(true);
      });
    }
  }

  return {
    writer,
    value: () => shown,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    change: async (...changes) => {
      if (changes.length === 0) {
        return;
      }

      unsent = joined(unsent, changes.map(read));
      show();

      await new Promise<void>((resolve) => {
        unsentKept.push(resolve);
        void sendNext(false);
      });
    },
    told: (told) => {
      if (told !== undefined) {
        heard = told.value;
        unseen = unseen.filter(({ write }) => write > told.taken);
        show();
      }
    },
    leave: () => {
      writeUnsent();

      if (unkept.length > 0) {
        void sendLeaving(unkept);
        left.keep({ writer, writes: writesLeft() });
      }
    },
    resend: () => {
      resending = left.read();
      void sendNext(false);
    },
  };
}
