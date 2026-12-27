import type { PullThread, ThreadComment } from "../shared/pull-threads";

// Who GitHub says wrote what an account that's gone did.
const gone = "ghost";

export function authorOf({ author }: Pick<ThreadComment, "author">): string {
  return author ?? gone;
}

// What shows of a comment hidden on GitHub, in place of what it says.
export function hiddenSaid(reason: string): string {
  return `Hidden as ${reason}`;
}

// That a thread's resolved, and by whom, where GitHub says.
export function resolvedSaid({ resolvedBy }: Pick<PullThread, "resolvedBy">): string {
  return resolvedBy === null ? "Resolved" : `Resolved by ${resolvedBy}`;
}

// How much of what a comment says is worth showing on one line.
const startShown = 200;

// The start of what a comment says, on one line, or of one hidden on GitHub, that it is.
function startOf({ body, hidden }: Pick<ThreadComment, "body" | "hidden">): string {
  return hidden === null
    ? body.trim().slice(0, startShown).replaceAll(/\s+/gu, " ")
    : hiddenSaid(hidden);
}

type Commented = Pick<PullThread, "comments">;

// The start of what a thread's first comment says.
export function threadStart({ comments: [first] }: Commented): string {
  return first === undefined ? "" : startOf(first);
}

// Who started a thread.
export function starterOf({ comments: [first] }: Commented): string {
  return first === undefined ? gone : authorOf(first);
}

// The thread's page on GitHub, which is its first comment's.
export function pageOf({ comments: [first] }: Commented): string {
  return first?.url ?? "";
}

// Whether a thread's marked Outdated: where GitHub says it is, and has it on no line of the pull
// request any more.
export function isGone({
  isOutdated,
  position,
}: Pick<PullThread, "isOutdated" | "position">): boolean {
  return isOutdated && position.now === null;
}

// What a thread's called, by who started it.
export function threadLabel(thread: Commented): string {
  return `Review thread by ${starterOf(thread)}`;
}

// What the button that resolves a thread, or unresolves it, says.
export function resolveLabel({ isResolved }: Pick<PullThread, "isResolved">): string {
  return isResolved ? "Unresolve" : "Resolve";
}

// What the same shows, where it's an icon.
export function resolveIcon({ isResolved }: Pick<PullThread, "isResolved">): string {
  return isResolved ? "CircleDot" : "CircleCheck";
}
