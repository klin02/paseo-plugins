import type { RpcOutput } from "@getpaseo/plugin";
import { createContext } from "react";

import type { diffRpc } from "../shared/diff";
import type { StopGroup } from "./sidebar-stops";

// The diffs the panel shows, by shownFileKey, as it last rendered their bars: an action on a file's
// diff as shown acts on that one.
export const ShownDiffsContext = createContext(new Map<string, RpcOutput<typeof diffRpc>>());

// Tells the file, as opened from its group, apart from the others, or the row of a commit in its
// group, by its hash, or a row of the worktree's changes.
export function shownFileKey({ group, path }: { group: StopGroup; path: string }): string {
  return JSON.stringify([group, path]);
}
