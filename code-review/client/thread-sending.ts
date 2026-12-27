import type { PullThread } from "../shared/pull-threads";
import { sentTo, wentTo } from "./feedback";
import type { AgentServer, Destination } from "./feedback";
import type { PullRead, PullThreads } from "./pull-context";
import type { ListedThread } from "./pull-threads";
import { threadsPrompt } from "./thread-prompt";
import type { SentThread } from "./thread-prompt";

// The pull request's threads, in the order the review lists them, once they're read.
type Listing = Pick<PullThreads, "listed"> | undefined;

// Those that aren't resolved.
export function unresolvedThreads(threads: Listing): ListedThread[] {
  return threads?.listed.filter(({ thread }) => !thread.isResolved) ?? [];
}

// The one thread, with where it is here, as the review lists it.
export function sentAlone(threads: Listing, { id }: Pick<PullThread, "id">): ListedThread[] {
  return threads?.listed.filter(({ thread }) => thread.id === id) ?? [];
}

// The pull request threads are of, by its number, and its page.
interface PullPage {
  number: number;
  url: string;
}

// Threads of a pull request, to send to an agent.
export interface ThreadsToSend {
  pull: PullPage;
  threads: readonly SentThread[];
}

// Threads of the branch's pull request, to send to an agent, once it's read, and while there's one.
export function toSend(
  { pullRequest, read }: Pick<PullRead, "pullRequest" | "read">,
  threads: readonly SentThread[],
): ThreadsToSend | undefined {
  return pullRequest === undefined || read === undefined || threads.length === 0
    ? undefined
    : { pull: { number: pullRequest.number, url: read.url }, threads };
}

// What came of sending threads to an agent, as the panel says it.
interface ThreadsTold {
  message: string;
  variant: "success" | "error";
}

// Asks the agent, or a new one, to address the threads of the pull request, and says what came of it.
export async function threadsTo(
  server: AgentServer,
  { pull, threads }: ThreadsToSend,
  to: Destination,
): Promise<ThreadsTold> {
  try {
    const went = await sentTo(server, to, threadsPrompt(pull, threads), []);
    const what = threads.length === 1 ? "Thread" : `${threads.length} threads`;

    return { message: wentTo(what, to, went), variant: "success" };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const what = threads.length === 1 ? "the thread" : `the ${threads.length} threads`;

    return { message: `Couldn't send ${what}: ${reason}`, variant: "error" };
  }
}
