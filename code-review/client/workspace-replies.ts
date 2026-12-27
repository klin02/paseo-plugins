import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import { repliesChangedBy } from "../shared/kept-replies";
import type { ToldReplies } from "../shared/kept-replies";
import { replyChange } from "../shared/replies";
import type { Reply, ReplyChange, replyChangeRpc } from "../shared/replies";
import type { LeftWrites } from "./left-writes";
import { newWriter, writing } from "./writing";
import type { Changing, Writing } from "./writing";

// A view's replies pending on the workspace, as the plugin's server has the workspace keep them.
export interface WrittenReplies extends Omit<Writing<readonly Reply[], ReplyChange>, "told"> {
  told: (told?: ToldReplies) => void;
}

// How replies are changed: each change is of what one says, or whether it's there, so all those made
// are sent, and stand however long after they were made they reach the server.
const changingReplies: Changing<readonly Reply[], ReplyChange> = {
  none: [],
  changedBy: repliesChangedBy,
  read: (change) => replyChange.parse(change),
  shownNext: (next) => next,
  joined: (unsent, made) => [...unsent, ...made],
  leaving: (change) => change,
};

// What a view sends its writes to the plugin's server with, and hears that a change couldn't be
// kept with.
export interface SendingReplies {
  change: (input: RpcInput<typeof replyChangeRpc>) => Promise<RpcOutput<typeof replyChangeRpc>>;
  failed: () => void;
}

// A view's replies pending on the workspace, of a writer of its own, sending its writes, and hearing
// those that couldn't be kept, with the latest of what does each, and leaving writes to the
// workspace's next view as `left` keeps them.
export function repliesThrough(
  workspace: string,
  latest: { readonly current: SendingReplies },
  left: LeftWrites<ReplyChange>,
): WrittenReplies {
  const replies = writing(changingReplies, {
    writer: newWriter(),
    send: async (sent) => {
      await latest.current.change({ workspace, ...sent });
    },
    failed: () => {
      latest.current.failed();
    },
    left,
  });

  return {
    ...replies,
    told: (told) => {
      replies.told(told === undefined ? undefined : { taken: told.taken, value: told.replies });
    },
  };
}
