import type { RpcInput } from "@getpaseo/plugin";

import { keeping, keptIn } from "../shared/kept-review";
import type { Kept } from "../shared/kept-review";
import { unmadeOf } from "../shared/kept-writes";
import { changedBy } from "../shared/review";
import type { ReviewChange, reviewChangeRpc } from "../shared/review";
import { keptByViews } from "./kept";
import type { KeptOnWorkspaces } from "./kept";
import type { InTurn } from "./workspace-metadata";

type Sent = RpcInput<typeof reviewChangeRpc>;

// What the workspace keeps of its review once a view's writes are made in it, but for those it keeps
// already: undefined where it keeps them all, as where they're sent again.
function writtenBy(before: Kept, sent: Sent): Kept | undefined {
  const unmade = unmadeOf<ReviewChange>(before, sent);

  return unmade && { review: changedBy(before.review, unmade.changes), taken: unmade.taken };
}

// The reviews of the host's workspaces, changed in turn with whatever else changes them.
export function reviewsKept(inTurn?: InTurn): KeptOnWorkspaces<Sent> {
  return keptByViews<Kept, Sent>({ keptIn, keeping, writtenBy, name: "review" }, inTurn);
}
