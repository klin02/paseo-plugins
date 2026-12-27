import { z } from "zod";

// Why GitHub didn't do what it was asked, or isn't known to have, which is an answer rather than an
// error, for the client to say what to do about each.
export const gitHubFailure = z.discriminatedUnion("kind", [
  // The host has no `gh`.
  z.object({ kind: z.literal("missing") }),
  // `gh` isn't signed in to the pull request's host, or is no longer.
  z.object({ kind: z.literal("signedOut") }),
  // GitHub refused, and why, as it says.
  z.object({ kind: z.literal("refused"), reason: z.string() }),
  // No answer came, or not all of one, as offline, and why.
  z.object({ kind: z.literal("unanswered"), reason: z.string() }),
]);

export type GitHubFailure = z.infer<typeof gitHubFailure>;

// The side of a pull request's diff a line is on: of the merge base, or of the pull request's commit.
export const pullSide = z.enum(["LEFT", "RIGHT"]);

export type PullSide = z.infer<typeof pullSide>;
