import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { changesRpc } from "../shared/changes";
import { ChangesView } from "./changes-panel";
import type { ChangesProps } from "./changes-panel";
import { KeptPanel } from "./kept-panel";
import { PullRequestRead } from "./pull-read";
import { ReadReviewed } from "./reviewed-read";
import { WorkspaceBases } from "./workspace-bases";

// The workspace's changed files, uncommitted and committed, and the diff of the one opened, as the
// tab kept what it shows and compares.
export function Changes({ tab, ...panel }: ChangesProps): ReactElement {
  const listChanges = useRpc(changesRpc);
  const { workspace, directory } = panel;

  const changes = useQuery({
    queryKey: [directory, "changes"],
    queryFn: async () => {
      const listed = await listChanges({ directory });

      return listed;
    },
  });

  return (
    <ReadReviewed
      directory={directory}
      reviewed={panel.review.reviewed}
      marks={panel.review.marks}
      listed={changes.data !== undefined}
    >
      {(sinceReview, marked) => (
        <WorkspaceBases workspace={workspace} directory={directory}>
          {(bases) => (
            <KeptPanel
              tab={tab}
              directory={directory}
              changes={changes.data}
              sinceReview={sinceReview}
              bases={bases}
            >
              {(kept) => (
                <PullRequestRead directory={directory} pullRequest={null}>
                  <ChangesView {...panel} changes={changes} kept={kept} marked={marked} />
                </PullRequestRead>
              )}
            </KeptPanel>
          )}
        </WorkspaceBases>
      )}
    </ReadReviewed>
  );
}
