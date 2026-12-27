import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const replyId = z.int().positive();

// A reply that's pending, kept until it's posted, and edited or deleted until then: to a thread, by
// GitHub's id, of the pull request with the page, as a workspace's branch can come to have another.
export const reply = z.object({
  id: replyId,
  pullRequest: z.string(),
  thread: z.string(),
  body: z.string(),
});

export type Reply = z.infer<typeof reply>;

// A change of a workspace's replies, as one of its views makes it, as a review's is.
export const replyChange = z.discriminatedUnion("kind", [
  // A reply made: pending after those made before it, unless one already has its id.
  z.object({ kind: z.literal("add"), reply }),
  // What a reply edited says, but only while it says what it said as the edit started.
  z.object({ kind: z.literal("edit"), id: replyId, body: z.string(), said: z.string() }),
  z.object({ kind: z.literal("delete"), id: replyId }),
]);

export type ReplyChange = z.infer<typeof replyChange>;

const replyWrite = z.object({ write: z.int().positive(), changes: z.array(replyChange) });

// Makes the changes of a view's writes of its workspace's replies, as review.change does of its
// review.
export const replyChangeRpc = defineRpc({
  name: "replies.change",
  input: z.object({ workspace: z.string(), writer: z.string(), writes: z.array(replyWrite) }),
  output: z.object({}),
});
