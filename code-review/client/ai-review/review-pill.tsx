import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useMemo } from "react";

import {
  aiReviewListRpc,
  aiReviewWatchRpc,
  type AiReviewDocument,
} from "../../shared/ai-review";
import { Subscribed } from "../subscribed";
import { draftItemsOf } from "./review-helpers";

export function makeReviewPill(onOpenPanel: (workspaceId: string) => void) {
  return function AiReviewComposerPill({
    workspaceId,
    agentId,
  }: PluginComposerPillItemProps): ReactElement | null {
    const queryClient = useQueryClient();
    const listReviews = useRpc(aiReviewListRpc);
    const hasWorkspace = workspaceId !== undefined && workspaceId.length > 0;

    const { data } = useQuery({
      queryKey: ["ai-code-review", "list", workspaceId ?? ""],
      queryFn: () => listReviews({ workspaceId: workspaceId ?? "" }),
      enabled: hasWorkspace,
    });

    const active = useMemo<AiReviewDocument | undefined>(() => {
      const reviews = data?.reviews ?? [];

      if (reviews.length === 0) {
        return undefined;
      }

      if (agentId !== undefined) {
        const own = reviews.find((item) => item.sourceAgentId === agentId);

        if (own !== undefined) {
          return own;
        }
      }

      return reviews[0];
    }, [data?.reviews, agentId]);

    if (!hasWorkspace) {
      return null;
    }

    const drafts = active === undefined ? 0 : draftItemsOf(active).length;
    const label =
      active === undefined
        ? undefined
        : drafts > 0
          ? `Code Review · ${String(active.sections.length)}目录 · ${String(active.annotations.length)}解释 · ${String(drafts)}待发`
          : `Code Review · ${String(active.sections.length)}目录 · ${String(active.annotations.length)}解释`;

    return (
      <>
        <Subscribed
          contract={aiReviewWatchRpc}
          input={{ workspaceId }}
          onEvent={(event) => {
            queryClient.setQueryData(["ai-code-review", "list", workspaceId], {
              reviews: event.reviews,
            });
          }}
        />
        {label === undefined ? null : (
          <ComposerPill
            icon="MessageSquare"
            label={label}
            title={`打开 Code Review：${active?.title ?? ""}`}
            onPress={() => {
              onOpenPanel(workspaceId);
            }}
          />
        )}
      </>
    );
  };
}
