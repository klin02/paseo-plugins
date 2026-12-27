import type { QueryClient } from "@tanstack/react-query";

// How many milliseconds to rest at least after a refresh fails, so that one that fails at once
// isn't tried again at once, and at most, however many times running it has failed.
const rest = 1000;
const longestRest = 60_000;

// What's read of a directory, by what it's read again with: its worktree's changes, or its
// repository's commits and branches.
export type Reads = "changes" | "commits";

// What starts the keys of the queries of what's read of a directory's commits and branches, which
// are read again only once those may have changed, apart from those of its worktree's changes,
// whose keys start with the directory alone.
export function commitsOf(directory: string): string[] {
  return ["commits", directory];
}

// What starts the keys of the queries of what's read of both, as a committed diff with how the
// review numbers its lines by the worktree's changes is, which are read again with either.
export function numberedOf(directory: string): string[] {
  return ["numbered", directory];
}

// What the keys of the queries read again with each start with, those of what's read of it alone
// first, so that what's read of both finds it read again.
function startsOf(directory: string, reads: Reads): string[][] {
  return [reads === "changes" ? [directory] : commitsOf(directory), numberedOf(directory)];
}

// Shows the changes as they are once at the version, or later.
type Refresh = (version: string) => Promise<void>;

// Ends no rest, as while none can be ended.
function endNothing(): void {}

// Shows the changes as they are once at the version, or later, where it's known.
type Shows = (version?: string) => Promise<void>;

async function rested(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

// What tells a view's refreshes of the changes.
export interface Following {
  // What's shown was first read at the version.
  read: (version: string) => void;
  // The changes are at the version now, as changes.watch tells of it.
  told: (version: string) => void;
}

// Calls `refresh` whenever the changes are told to be at another version than the one what's shown
// was last refreshed for, or first read at, once that's known, until the signal says to stop, one
// refresh at a time, for the version last told. Once a refresh is done, or fails, it rests twice as
// long as it took, so that while changes keep coming, refreshes take a third of the time at most,
// and a second at least after one that fails, which it then tries again. One that fails again, as
// where what it reads can't be read as it is, is tried again after twice as long as the time
// before, up to a minute, so that it isn't read every second for good, unless the changes are told
// to be at another version meanwhile, which may read: then once it has rested as after one failure.
export function refreshOnChanges(refresh: Refresh, stop: AbortSignal): Following {
  let shown: string | undefined;
  let now: string | undefined;
  let refreshing = false;
  // How many refreshes running have failed, since the changes were last told to be at another
  // version.
  let failures = 0;
  // Ends the rest another version told of ends.
  let wake = endNothing;

  // Rests the milliseconds, if any, or until the changes are told to be at another version, unless
  // they were since the last refresh failed.
  async function restedWhileFailing(milliseconds: number): Promise<void> {
    if (failures === 0 || milliseconds <= 0) {
      return;
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, milliseconds);
      wake = resolve;
    });
  }

  async function keepRefreshing(): Promise<void> {
    if (refreshing || stop.aborted || shown === undefined || now === undefined || now === shown) {
      return;
    }

    const version = now;
    const began = Date.now();

    refreshing = true;

    try {
      await refresh(version);
      shown = version;
      await rested(2 * (Date.now() - began));
    } catch {
      const least = Math.max(rest, 2 * (Date.now() - began));

      failures += 1;

      const longer = Math.min(least * 2 ** (failures - 1), longestRest) - least;

      await rested(least);
      await restedWhileFailing(longer);
    }

    refreshing = false;
    // Not awaited, so that the promises of a panel open for hours don't pile up.
    void keepRefreshing();
  }

  return {
    read: (version) => {
      shown ??= version;
      void keepRefreshing();
    },
    told: (version) => {
      if (version !== now) {
        failures = 0;
        wake();
      }

      now = version;
      void keepRefreshing();
    },
  };
}

// A read of everything again, started once the changes were at the version, where it's known.
interface Read {
  version: string | undefined;
  failed: boolean;
  done: Promise<void>;
}

function started(version: string | undefined, read: () => Promise<void>): Read {
  const reading: Read = { version, failed: false, done: Promise.resolve() };

  async function done(): Promise<void> {
    try {
      await read();
    } catch (error) {
      reading.failed = true;

      throw error;
    }
  }

  reading.done = done();

  return reading;
}

// Shows the changes as they are once at the version given, or later, by reading everything again
// with `read`, unless the last read started once they were at the version and hasn't failed: then
// once that one has. Without a version, it always reads again.
function readOnce(read: () => Promise<void>): Shows {
  let last: Read | undefined;

  return async (version) => {
    if (version === undefined || last?.version !== version || last.failed) {
      last = started(version, read);
    }

    await last.done;
  };
}

// Reads each of the queries whose keys start as one of the starts does that's shown again, from the
// start though it's being read already, as the first read of one is, and rejects if one fails. One
// read again before, still under way, is done once this one is. Those not shown are read again once
// they're asked for, as one a query shown reads through is, by a start before its own.
async function readAgain(client: QueryClient, starts: readonly string[][]): Promise<void> {
  await Promise.all(
    starts.map(async (start) => {
      void client.cancelQueries({ queryKey: start, type: "active" }, { silent: true });
      await client.invalidateQueries({ queryKey: start }, { throwOnError: true });
    }),
  );
}

const refreshes = new WeakMap<QueryClient, Map<string, Shows>>();

// readOnce of readAgain of the client's queries of what's read of the directory with its changes,
// or with its commits, the same for every panel that shows them, so that one read serves them all.
export function refreshOf(client: QueryClient, directory: string, reads: Reads = "changes"): Shows {
  const ofClient = refreshes.get(client) ?? new Map<string, Shows>();
  const starts = startsOf(directory, reads);
  const scope = JSON.stringify(starts);
  const known = ofClient.get(scope);

  if (known !== undefined) {
    return known;
  }

  const refresh = readOnce(async () => {
    await readAgain(client, starts);
  });

  refreshes.set(client, ofClient.set(scope, refresh));

  return refresh;
}

// The version the changes were first read at, as their query has them: undefined until they're
// read, and an empty one, which none is, if they couldn't be.
export function readAt(changes: {
  isPending: boolean;
  data: { version: string } | undefined;
}): string | undefined {
  return changes.isPending ? undefined : (changes.data?.version ?? "");
}
