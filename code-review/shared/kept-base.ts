import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

import type { Metadata } from "./kept-review";

// The key of a workspace's metadata the bases are kept under.
const key = "better-diff.bases";

// The full name of a branch a base is kept for, which a worktree can have checked out, and of one
// kept as a base, a local one or a remote's, as `refs/remotes/origin/main`.
const checkedOut = z.string().regex(/^refs\/heads\/./u);
const base = z.string().regex(/^refs\/(?:heads|remotes)\/./u);

// The bases kept on a workspace, by the branch each is kept for.
export const bases = z.record(checkedOut, base);

export type Bases = Readonly<z.infer<typeof bases>>;

const stored = z.record(z.string(), z.unknown());
const kept = z.tuple([checkedOut, base]);

// The bases a workspace's metadata keeps, but for those the plugin can't read, or none where the
// workspace has no metadata.
export function basesIn(metadata: Metadata | undefined): Bases {
  const { data = {} } = stored.safeParse(metadata?.[key]);

  return Object.fromEntries(
    Object.entries(data).flatMap((each) => {
      const read = kept.safeParse(each);

      return read.success ? [read.data] : [];
    }),
  );
}

type Keeping = Readonly<Record<typeof key, Bases | null>>;

// What of a workspace's metadata keeps the bases, as the workspace's metadata is set: nothing,
// once there are none.
export function keepingBases(now: Bases): Keeping {
  return { [key]: Object.keys(now).length === 0 ? null : now };
}

// Whether the two are the same bases, as each is read anew from the workspace's metadata: null
// until it's known.
export function sameBases(one: Bases | null, other: Bases | null): boolean {
  return JSON.stringify(one) === JSON.stringify(other);
}

export const keepBaseRpc = defineRpc({
  name: "base.keep",
  // The base to keep on the workspace for the branch, of the repository the directory is a worktree
  // of, or null to forget the one kept for it.
  input: z.object({
    workspace: z.string(),
    directory: z.string(),
    branch: checkedOut,
    base: base.nullable(),
  }),
  output: z.object({}),
});
