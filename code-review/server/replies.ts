import type { RpcInput } from "@getpaseo/plugin";

import { keepingReplies, repliesKeptIn, repliesWrittenBy } from "../shared/kept-replies";
import type { KeptReplies } from "../shared/kept-replies";
import type { replyChangeRpc } from "../shared/replies";
import { keptByViews } from "./kept";
import type { KeptOnWorkspaces } from "./kept";
import type { InTurn } from "./workspace-metadata";

type Sent = RpcInput<typeof replyChangeRpc>;

// The replies pending on the host's workspaces, which each keeps apart from its review, changed in turn
// with whatever else changes them.
export function repliesKept(inTurn?: InTurn): KeptOnWorkspaces<Sent> {
  return keptByViews<KeptReplies, Sent>(
    {
      keptIn: repliesKeptIn,
      keeping: keepingReplies,
      writtenBy: repliesWrittenBy,
      name: "replies",
    },
    inTurn,
  );
}
