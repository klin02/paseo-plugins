import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { GitHubFailure } from "../shared/github";
import type { PullThread, resolveThreadRpc, ThreadsRead } from "../shared/pull-threads";
import { answered } from "./github-answer";

// Which thread's to be resolved, or unresolved, by its ID, and the pull request it's of.
type Request = RpcInput<typeof resolveThreadRpc>;

// What a thread shows as in place of what was read of it: whether it's resolved, and once GitHub said
// so, when, in milliseconds since 1970.
interface Asked {
  isResolved: boolean;
  said: number | undefined;
}

// What threads show as, by their IDs, in place of what was read of them.
export type AskedOf = ReadonlyMap<string, Asked>;

// What resolves the pull request's threads, and unresolves them, each at once as it shows, though
// GitHub answers later, and as GitHub has it where that refuses.
export interface Resolving {
  // Resolves the thread, or unresolves it, and is done once GitHub's answered.
  resolve: (request: Request) => Promise<void>;
  // The same until it changes, and what hears that it has, until the function it gives is called.
  state: () => AskedOf;
  subscribe: (listener: () => void) => () => void;
}

interface Asking {
  // Asks it of GitHub.
  ask: (request: Request) => Promise<RpcOutput<typeof resolveThreadRpc>>;
  // Hears that GitHub's answered, as the threads are then read again, and that it refused.
  onAnswered: () => void;
  onRefused: (request: Request, failure: GitHubFailure) => void;
}

// Asks GitHub in turn for each thread, so that it has it as it was asked to last, however fast it's
// asked again. A thread shows as it was asked to last until that's refused, and then as GitHub last
// said it is.
export function resolving({ ask, onAnswered, onRefused }: Asking): Resolving {
  const listeners = new Set<() => void>();
  const turns = new Map<string, Promise<void>>();
  // How GitHub last said each is.
  const said = new Map<string, Asked>();
  let state: AskedOf = new Map();

  function show(thread: string, now: Asked | undefined): void {
    const others = [...state].filter(([each]) => each !== thread);

    state = new Map(now === undefined ? others : [...others, [thread, now]]);

    for (const listener of listeners) {
      listener();
    }
  }

  async function inTurn(request: Request, asked: Asked): Promise<void> {
    const { thread } = request;

    await turns.get(thread);

    const answer = await answered(async () => {
      const given = await ask(request);

      return given;
    });

    if (answer.kind === "done") {
      said.set(thread, { ...asked, said: Date.now() });
    }

    if (state.get(thread) === asked) {
      show(thread, said.get(thread));
    }

    if (answer.kind !== "done") {
      onRefused(request, answer);
    }

    onAnswered();
  }

  return {
    resolve: async (request) => {
      const { thread, isResolved } = request;
      const asked = { isResolved, said: undefined };
      const turn = inTurn(request, asked);

      show(thread, asked);
      turns.set(thread, turn);
      await turn;
    },
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// The thread as it's asked to be, by who `gh` is signed in as.
function resolvedBy(thread: PullThread, isResolved: boolean, viewer: string): PullThread {
  return { ...thread, isResolved, resolvedBy: isResolved ? viewer : null };
}

// What was read of the pull request, from GitHub as it was at the time, in milliseconds since 1970,
// with each thread as it's been asked to be since, until it's read from GitHub as it was after it
// said that's done.
export function asAsked(read: ThreadsRead, at: number, asked: AskedOf): ThreadsRead {
  function since({ id }: PullThread): Asked | undefined {
    const now = asked.get(id);

    return now?.said === undefined || now.said >= at ? now : undefined;
  }

  return {
    ...read,
    threads: read.threads.map((thread) => {
      const now = since(thread);

      return now === undefined || now.isResolved === thread.isResolved
        ? thread
        : resolvedBy(thread, now.isResolved, read.viewer);
    }),
  };
}
