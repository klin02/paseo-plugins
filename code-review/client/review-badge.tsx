import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { useWorkspace } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";

import { repliesPendingIn } from "../shared/kept-replies";
import { pendingIn } from "../shared/kept-review";
import { pendingSaid } from "./review-text";

// On a workspace's row in Paseo's sidebar, how many review comments the workspace has pending, and
// replies to its pull request's threads, while it has any, so that a review isn't left unsent in a
// workspace that's been left. Read from the workspace's metadata, which Paseo keeps up to date on
// every client, so that a row costs the plugin's server nothing.
export function ReviewBadge({
  workspaceId,
}: PluginWorkspaceRowBadgeItemProps): ReactElement | null {
  const said = useWorkspace(workspaceId, ({ metadata }) =>
    pendingSaid(pendingIn(metadata), repliesPendingIn(metadata)),
  );

  return said === null || said === "" ? null : (
    <WorkspaceRowBadge
      icon="MessageSquare"
      label={said}
      tone="info"
      accessibilityLabel={`Pending review: ${said}`}
    />
  );
}
