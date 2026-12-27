import { z } from "zod";

import { takenOf, takenWrites } from "./kept-writes";
import { noReview, review } from "./review";
import type { Review, ReviewedWorktree } from "./review";

// The key of a workspace's metadata its review is kept under.
const key = "better-diff.review";

// A workspace's review as its metadata keeps it, with the numbers of the writes made in it. A version
// of the plugin leaves what it can't read as it is, but what it reads, it keeps without the fields it
// doesn't know. So what an earlier version mustn't take for something else, as a line of another version
// of a file, has to have a value that can't read, as a side of its own, rather than a field it'd drop.
const kept = z.object({ review, taken: takenWrites });

export type Kept = z.infer<typeof kept>;

const nothingKept: Kept = { review: noReview, taken: [] };

// What a workspace keeps for plugins, each under keys of its own.
export type Metadata = Readonly<Record<string, z.core.util.JSONType>>;

// The review a workspace's metadata keeps, or none where it keeps none, or the workspace has no
// metadata. One this version of the plugin can't read, as one a later version kept, is `unreadable`,
// rather than none, as the next change would then be kept in place of it.
export function keptIn(metadata: Metadata | undefined): Kept | "unreadable" {
  const keeps = metadata?.[key];

  if (keeps === undefined) {
    return nothingKept;
  }

  return kept.safeParse(keeps).data ?? "unreadable";
}

// What of a workspace's metadata keeps the review, as the workspace's metadata is set.
export function keeping(now: Kept): Record<typeof key, Kept> {
  return { [key]: now };
}

// Whether a workspace with the metadata keeps a review this version of the plugin can't read.
export function isUnreadable(metadata: Metadata): boolean {
  return keptIn(metadata) === "unreadable";
}

// The review in the metadata, as far as it can be read: none of one that can't.
function readIn(metadata: Metadata | undefined): Review {
  const keeps = keptIn(metadata);

  return keeps === "unreadable" ? noReview : keeps.review;
}

// How many comments are pending on a workspace with the metadata, as far as they can be read.
export function pendingIn(metadata: Metadata): number {
  return readIn(metadata).comments.length;
}

// The worktree as the last review was sent of it from a workspace, or that none is, as before the
// first.
export type LastReviewed = ReviewedWorktree | "none";

export function reviewedIn(metadata?: Metadata): LastReviewed {
  return readIn(metadata).reviewed ?? "none";
}

// Whether the two are the same worktree reviewed, or neither is any, as each is read anew from the
// workspace's metadata: null until it's known.
export function sameReviewed(one: LastReviewed | null, other: LastReviewed | null): boolean {
  return JSON.stringify(one) === JSON.stringify(other);
}

// What a view is told of the review a workspace keeps, as Paseo tells every client of the
// workspace's metadata: the review, and how many of the view's own writes are made in it. Nothing of
// one that can't be read.
export interface Told {
  taken: number;
  review: Review;
}

export function toldIn(metadata: Metadata | undefined, writer: string): Told | undefined {
  const now = keptIn(metadata);

  return now === "unreadable" ? undefined : { taken: takenOf(now, writer), review: now.review };
}
