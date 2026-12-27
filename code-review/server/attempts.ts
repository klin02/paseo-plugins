import { z } from "zod";

import { hash } from "../shared/comparison";
import { keepingReplies, repliesKeptIn } from "../shared/kept-replies";
import type { KeptReplies } from "../shared/kept-replies";
import { keeping, keptIn } from "../shared/kept-review";
import type { Kept, Metadata } from "../shared/kept-review";
import { pullRequest } from "../shared/pull-request";
import type { Reply } from "../shared/replies";
import type { ReviewComment } from "../shared/review";
import { hashOf, item } from "./attempt-contents";
import type { Contents } from "./attempt-contents";
import { readable } from "./kept";
import { metadataOn } from "./workspace-metadata";
import type { Host, InTurn, MetadataPatch } from "./workspace-metadata";

// What the keys of a workspace's metadata that attempts to post its review are kept under start with,
// each before the attempt's ID: under a key of its own, two copies of the plugin on a host never keep
// one of them in place of another's.
const prefix = "better-diff.posting.";

// How many attempts that posted something a workspace keeps, the latest.
const postedKept = 16;

// One that has started, and isn't known to be over.
const started = z.object({
  state: z.literal("started"),
  // When, in milliseconds since 1970.
  at: z.int(),
  pullRequest: pullRequest.pick({ host: true, repository: true, number: true }),
  commit: hash,
  // The last review the viewer had posted to the pull request before it, by GitHub's ID, if any.
  last: z.string().nullable(),
  // The review it made on GitHub, once that's known.
  review: z.string().nullable(),
  comments: z.array(item),
  replies: z.array(item),
  message: item,
});

export type Started = z.infer<typeof started>;

// One that posted something, by what the workspace kept of it, so that where that pends again, as
// where another copy of the plugin set what it had read just before over what's kept since, it isn't
// posted again.
const posted = z.object({
  state: z.literal("posted"),
  at: z.int(),
  items: z.array(z.string()),
  message: z.string().nullable(),
});

const attempt = z.discriminatedUnion("state", [started, posted]);

type Attempt = z.infer<typeof attempt>;

export type Attempts = ReadonlyMap<string, Attempt>;

// The attempts to post its review that a workspace's metadata keeps, by their IDs, or `unreadable`
// where this version of the plugin can't read one, as one a later version kept.
function attemptsIn(metadata: Metadata = {}): Attempts | "unreadable" {
  const read = z.array(z.tuple([z.string(), attempt])).safeParse(
    Object.entries(metadata)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, keeps]) => [key.slice(prefix.length), keeps]),
  );

  return read.success ? new Map(read.data) : "unreadable";
}

// Those that have started, and aren't known to be over, each with its ID.
export function startedIn(attempts: Attempts): [string, Started][] {
  return [...attempts].flatMap(([id, each]) => (each.state === "started" ? [[id, each]] : []));
}

// What of a workspace's metadata keeps the attempt, or forgets it.
function keepingAttempt(id: string, now: Attempt | null): MetadataPatch {
  return { [`${prefix}${id}`]: now };
}

// What a workspace keeps that's posted, and the attempts to.
export interface Postable {
  kept: Kept;
  replies: KeptReplies;
  attempts: Attempts;
}

// Whether any of the attempts posted what the workspace keeps, as it keeps it.
export function isPosted(attempts: Attempts, kept: ReviewComment | Reply): boolean {
  const one = hashOf(kept);

  return [...attempts.values()].some((each) => each.state === "posted" && each.items.includes(one));
}

// Whether any of the attempts posted the message with any of what the workspace keeps.
export function isPostedWith(
  attempts: Attempts,
  message: string,
  kept: readonly (ReviewComment | Reply)[],
): boolean {
  const said = hashOf(message);
  const items = new Set(kept.map(hashOf));

  return [...attempts.values()].some(
    (each) =>
      each.state === "posted" && each.items.some((one) => items.has(one)) && each.message === said,
  );
}

// What of a review pends.
interface Pending {
  comments: ReviewComment[];
  replies: Reply[];
  message: string;
}

// What pends that none of the attempts posted.
function leftOf(
  { kept: { review }, replies: { replies } }: Pick<Postable, "kept" | "replies">,
  attempts: Attempts,
): Pending {
  const { comments, message } = review;

  return {
    comments: comments.filter((comment) => !isPosted(attempts, comment)),
    replies: replies.filter((reply) => !isPosted(attempts, reply)),
    message: isPostedWith(attempts, message, [...comments, ...replies]) ? "" : message,
  };
}

function keepingLeft({ kept, replies }: Postable, left: Pending): MetadataPatch {
  const { comments, message } = left;

  return {
    ...keeping({ ...kept, review: { ...kept.review, comments, message } }),
    ...keepingReplies({ ...replies, replies: left.replies }),
  };
}

// Whether something pends that's been posted, as where another copy of the plugin set what it had read
// before over what's kept since.
export function hasPosted({ kept, replies, attempts }: Postable): boolean {
  const left = leftOf({ kept, replies }, attempts);

  return (
    left.comments.length < kept.review.comments.length ||
    left.replies.length < replies.replies.length
  );
}

// What of a workspace's metadata has what an attempt posted no longer pend, nor what any before it did,
// but for what's changed since, and keeps that it's posted, and as many of those before it as a
// workspace keeps. All at once, so that nothing's cleared that isn't known to be posted, or the other
// way round.
function keepingPosted(
  now: Postable,
  id: string,
  { at }: Started,
  { comments, replies, message }: Contents,
): MetadataPatch {
  const items = [...comments, ...replies].map((each) => each.kept);
  const said = message?.kept ?? null;
  const own = { state: "posted", at, items, message: said } as const;
  const left = leftOf(now, new Map([...now.attempts, [id, own]]));

  const forgotten = [...now.attempts]
    .filter(([, each]) => each.state === "posted")
    .toSorted(([, one], [, other]) => other.at - one.at)
    .slice(postedKept - 1);

  return {
    ...Object.fromEntries(forgotten.map(([each]) => [`${prefix}${each}`, null])),
    ...keepingLeft(now, {
      ...left,
      message: said === hashOf(left.message) ? "" : left.message,
    }),
    ...keepingAttempt(id, own),
  };
}

// What posting a workspace's review reads and keeps on it. Each fails where the host hasn't the
// workspace, or can't be reached, and all but the second where another version of the plugin keeps
// what this one can't read.
export interface PostingOn {
  read: () => Promise<Postable>;
  // Keeps the attempt, or with none, forgets it.
  keep: (id: string, now: Started | null) => Promise<void>;
  // Has what the attempt posted no longer pend.
  clear: (id: string, now: Started, posted: Contents) => Promise<void>;
  // Has what any of the attempts posted no longer pend.
  clearAll: () => Promise<void>;
}

export function postingOn(host: Host, workspace: string, inTurn: InTurn): PostingOn {
  async function read(): Promise<Postable> {
    const metadata = await metadataOn(host, workspace);

    return {
      kept: readable(keptIn(metadata), "review", workspace),
      replies: readable(repliesKeptIn(metadata), "replies", workspace),
      attempts: readable(attemptsIn(metadata), "attempts to post the review", workspace),
    };
  }

  const { setMetadata } = host.workspaces.ref(workspace);

  return {
    read,
    keep: async (id, now) => {
      await setMetadata(keepingAttempt(id, now));
    },
    clear: async (id, now, done) => {
      await inTurn(workspace, async () => {
        await setMetadata(keepingPosted(await read(), id, now, done));
      });
    },
    clearAll: async () => {
      await inTurn(workspace, async () => {
        const now = await read();

        await setMetadata(keepingLeft(now, leftOf(now, now.attempts)));
      });
    },
  };
}
