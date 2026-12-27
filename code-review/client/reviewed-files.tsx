import type { RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import type { ReactElement, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import type { diffRpc } from "../shared/diff";
import { markRpc } from "../shared/snapshots";
import type { Where } from "./apply";
import type { Committed } from "./committed-files";
import type { GroupName, Repositories } from "./groups";
import { markedFiles, markingFiles, MarksContext, pressReviewed } from "./marks";
import type { MarkedRead } from "./reviewed-query";
import { shownFileKey } from "./shown-diffs";
import { treeReviewed } from "./since-review";
import { useLatest } from "./web";
import type { ReviewState } from "./workspace-review";

type Diff = RpcOutput<typeof diffRpc>;

interface ReviewedFilesProps extends Where {
  review: ReviewState;
  read: MarkedRead;
  // The committed files, as the comparison has them, if it has any.
  committed: Committed | undefined;
  // The uncommitted files that are submodules, or repositories inside the worktree, once they're
  // listed.
  repositories: Repositories | undefined;
  // The diffs the panel shows, by shownFileKey.
  shownDiffs: ReadonlyMap<string, Diff>;
  // Shows the changes as they are now, as once a file isn't as it was shown.
  refresh: () => Promise<void>;
  children: ReactNode;
}

// The files marked as reviewed, for the sidebar and the diffs to show, and what marks them, as their
// diffs show them.
export function ReviewedFiles({ children, ...props }: ReviewedFilesProps): ReactElement {
  const { read, review, committed } = props;
  const marking = useMemo(() => markingFiles(), []);
  const files = useSyncExternalStore(marking.subscribe, marking.files);

  const marked = useMemo(
    () => markedFiles({ marked: read.marked, marks: review.marks, marking: files }, committed),
    [read.marked, review.marks, files, committed],
  );

  const latest = useLatest({ ...props, marked, toast: useToast(), mark: useRpc(markRpc) });

  useEffect(() => {
    if (read.latest) {
      marking.read();
    }
  });

  const toggle = useCallback(
    (group: GroupName, paths: readonly string[]) => {
      const now = latest.current;
      const { directory, shownDiffs, toast } = now;
      const kept = treeReviewed(now.review.reviewed);

      void pressReviewed(group, paths, {
        ...now,
        shownDiff: (file) => shownDiffs.get(shownFileKey(file)),
        marking,
        mark: async (input) => {
          const made = await now.mark({ directory, kept, ...input });

          return made;
        },
        onChange: (change) => {
          latest.current.review.onChange(change);
        },
        onStale: (message) => {
          toast.show(message, { variant: "warning" });
          void latest.current.refresh();
        },
        failed: toast.error,
      });
    },
    [latest, marking],
  );

  const marks = useMemo(() => ({ marked, toggle }), [marked, toggle]);

  return <MarksContext value={marks}>{children}</MarksContext>;
}
