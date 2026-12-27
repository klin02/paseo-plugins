import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { useCallback, useMemo } from "react";

import { repliesKeptIn, repliesToldIn } from "../shared/kept-replies";
import type { Metadata } from "../shared/kept-review";
import { replyChangeRpc } from "../shared/replies";
import type { Reply } from "../shared/replies";
import { KeptWrites } from "./kept-writes";
import { leftReplies } from "./left-writes";
import { KeptRepliesContext } from "./replying";
import { useLatest } from "./web";
import { pageStorage } from "./window-events";
import { repliesThrough } from "./workspace-replies";
import type { WrittenReplies } from "./workspace-replies";

const notSaved = "The replies aren't saved on the workspace yet. Better Diff will keep trying.";

const unreadable =
  "Another version of Better Diff saved this workspace's replies, which this one can't read. Reload Paseo or update Better Diff to see them. Until then, replies made here may not be saved.";

interface RepliesShownProps {
  shown: readonly Reply[];
  onChange: WrittenReplies["change"];
  children: ReactNode;
}

// Has what's in it show the replies, the same until they're others.
function RepliesShown({ shown, onChange, children }: RepliesShownProps): ReactNode {
  const state = useMemo(
    () => ({
      replies: shown,
      onChange: (...changes: Parameters<typeof onChange>) => {
        void onChange(...changes);
      },
    }),
    [shown, onChange],
  );

  return <KeptRepliesContext value={state}>{children}</KeptRepliesContext>;
}

interface KeptRepliesProps {
  workspace: string;
  // What shows the replies.
  children: ReactNode;
}

// The replies pending on the workspace, to the threads of its pull requests, with what changes them,
// kept as the review is, and apart from it.
export function KeptReplies({ workspace, children }: KeptRepliesProps): ReactNode {
  const toast = useToast();
  const change = useRpc(replyChangeRpc);

  const latest = useLatest({
    change,
    failed: () => {
      toast.error(notSaved);
    },
  });

  const replies = useMemo(
    () => repliesThrough(workspace, latest, leftReplies(workspace, pageStorage)),
    [workspace, latest],
  );

  const onTold = useCallback(
    (metadata: Metadata) => {
      replies.told(repliesToldIn(metadata, replies.writer));
    },
    [replies],
  );

  return (
    <KeptWrites
      workspace={workspace}
      writing={replies}
      onTold={onTold}
      isUnreadable={(metadata) => repliesKeptIn(metadata) === "unreadable"}
      unreadable={unreadable}
    >
      {(shown) => (
        <RepliesShown shown={shown} onChange={replies.change}>
          {children}
        </RepliesShown>
      )}
    </KeptWrites>
  );
}
