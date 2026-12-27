import type { Reply } from "../shared/replies";
import { rangeNumbers } from "./comments";
import { afterDeleted } from "./list-focus";
import type { ListPlace } from "./list-focus";
import { threadKey } from "./pull-threads";
import type { ListedThread } from "./pull-threads";
import { replyKey } from "./replying";
import type { Replies } from "./replying";

// The threads the review lists of a file, by its path.
export interface FileThreads {
  path: string;
  threads: ListedThread[];
}

// What the review lists of the pull request: the threads that aren't resolved, by file, those that
// are, and how many, and the replies pending to threads it no longer has, as one deleted on GitHub.
export interface ThreadListing {
  unresolved: FileThreads[];
  resolved: FileThreads[];
  resolvedCount: number;
  strays: readonly Reply[];
}

// The threads by the file each is of, in their order, which has those of a file after one another.
function byFile(listed: readonly ListedThread[]): FileThreads[] {
  const files: FileThreads[] = [];

  for (const thread of listed) {
    const last = files.at(-1);

    if (last?.path === thread.path) {
      last.threads.push(thread);
    } else {
      files.push({ path: thread.path, threads: [thread] });
    }
  }

  return files;
}

// What the review lists of the threads, as they're listed, and of the replies pending.
function threadListing(listed: readonly ListedThread[], pending: readonly Reply[]): ThreadListing {
  const resolved = listed.filter(({ thread }) => thread.isResolved);
  const ids = new Set(listed.map(({ thread }) => thread.id));

  return {
    unresolved: byFile(listed.filter(({ thread }) => !thread.isResolved)),
    resolved: byFile(resolved),
    resolvedCount: resolved.length,
    strays: pending.filter(({ thread }) => !ids.has(thread)),
  };
}

// The places in the review of the files' threads, each before the replies pending to it.
function placesOf(files: readonly FileThreads[], to: Replies["to"]): ListPlace[] {
  const places: ListPlace[] = [];

  for (const { thread } of files.flatMap(({ threads }) => threads)) {
    places.push(threadKey(thread), ...to(thread.id).map(({ id }) => replyKey(id)));
  }

  return places;
}

// The places in the review of all that it lists of the pull request, in its order: the resolved
// threads after what shows them, once they show.
function threadPlaces(
  { unresolved, resolved, resolvedCount, strays }: ThreadListing,
  to: Replies["to"],
  showsResolved: boolean,
): ListPlace[] {
  return [
    ...placesOf(unresolved, to),
    ...strays.map(({ id }) => replyKey(id)),
    ...(resolvedCount === 0 ? [] : ["resolved" as const]),
    ...(showsResolved ? placesOf(resolved, to) : []),
  ];
}

function none(): [] {
  return [];
}

// What the review lists of the pull request, and where in it.
export interface ListingShown {
  listing: ThreadListing;
  places: ListPlace[];
}

// The same, of the threads and the replies pending as the panel has them, which is nothing outside it.
export function listingShown(
  threads: { listed: readonly ListedThread[] } | undefined,
  replies: Pick<Replies, "pending" | "to"> | undefined,
  showsResolved: boolean,
): ListingShown {
  const listing = threadListing(threads?.listed ?? [], replies?.pending ?? []);

  return { listing, places: threadPlaces(listing, replies?.to ?? none, showsResolved) };
}

// Where focus moves in the review, which has those places after its message, as the thread's resolved
// or unresolved there, which takes it, with the replies pending to it, to the others that are.
export function afterResolved(
  order: readonly ListPlace[],
  thread: string,
  to: Replies["to"],
): ListPlace {
  const its = new Set<ListPlace>(to(thread).map(({ id }) => replyKey(id)));

  return afterDeleted(
    order.filter((place) => !its.has(place)),
    threadKey({ id: thread }),
  );
}

// What shows the resolved threads says.
export function resolvedLabel(count: number): string {
  return `${count} resolved`;
}

// Why a thread shows under no line here.
const unplaced = {
  file: "On the file",
  gone: "Its line is gone",
  noFile: "The file isn't here",
  missing: "Its commit couldn't be fetched",
  unread: "Its file couldn't be read",
} as const;

// What the review says of where a thread is, before how it starts: the text of its line, where GitHub
// gives it, or why it's on none here.
export function whereSaid({ thread, place }: Pick<ListedThread, "thread" | "place">): string {
  return place?.kind === "nowhere" ? unplaced[place.why] : (thread.position.text ?? "");
}

// The number of a thread's line, or the numbers of its lines, as the review has them, or until it's
// placed, and where it's on none, none.
export function lineSaid({ target }: Pick<ListedThread, "target">): string {
  return target === undefined ? "" : (rangeNumbers(target) ?? String(target.line));
}

// What the button that shows a thread in its diff is called: by its line, or its lines, once it's known
// where they are.
export function showLabel({ target, path }: Pick<ListedThread, "target" | "path">): string {
  if (target === undefined) {
    return `Show thread on ${path}`;
  }

  const named = target.start === undefined ? "line" : "lines";

  return `Show thread on ${named} ${lineSaid({ target })} of ${path}`;
}

// Whether the review shows all of a thread, rather than how it starts: once it's known that no diff
// here shows it.
export function isWhole({ place, file }: Pick<ListedThread, "place" | "file">): boolean {
  return place !== undefined && file === undefined;
}
