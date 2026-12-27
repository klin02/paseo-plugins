import { useRpc, useWorkspace } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useEffect } from "react";

import { basesIn, keepBaseRpc, sameBases } from "../shared/kept-base";
import type { Bases } from "../shared/kept-base";
import { pullRequestRpc } from "../shared/pull-request";
import type { GivenBases, Picked } from "./comparison";
import { isTold, onceTold } from "./keeping-base";
import type { Keeping } from "./keeping-base";
import { pullRequestAsked, pullRequestQuery } from "./pull-request";

// Changes what a tab picked, from what it has picked then.
type ChangePicked = (change: (picked: Picked) => Picked) => void;

// What the default base of the workspace is worked out by, and what has the workspace keep another
// base or forget one, and once the tab is told that it has, the tab pick what it does then, or says
// why it couldn't.
export interface BasesState {
  given: GivenBases;
  onKeep: (keeping: Keeping, onPicked: ChangePicked) => void;
}

interface WorkspaceBasesProps {
  workspace: string;
  // The worktree's.
  directory: string;
  // What compares with them.
  children: (bases: BasesState) => ReactNode;
}

// Before the workspace is known.
const none: Bases = {};

// The bases kept on the workspace, as the plugin's server keeps them, so that they're the bases in
// its other tabs too, and on the host's other clients, as Paseo tells each of them of the
// workspace's metadata, and the workspace's pull request, as Paseo reads it.
export function WorkspaceBases({ workspace, directory, children }: WorkspaceBasesProps): ReactNode {
  const toast = useToast();
  const keepBase = useRpc(keepBaseRpc);
  const readPullRequest = useRpc(pullRequestRpc);
  const bases = useWorkspace(workspace, (each) => basesIn(each.metadata), sameBases) ?? none;
  const branch = useWorkspace(workspace, (each) => each.branch) ?? null;
  const pullRequest = useQuery(pullRequestQuery(workspace, branch, readPullRequest));

  const { data, mutate, reset } = useMutation({
    mutationFn: async (asked: { keeping: Keeping; onPicked: ChangePicked }) => {
      await keepBase({ workspace, directory, ...asked.keeping.kept });

      return { ...asked, answered: Date.now() };
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  useEffect(() => {
    if (data !== undefined && isTold(data.keeping.kept, data.answered, bases, Date.now())) {
      data.onPicked((picked) => onceTold(picked, data.keeping));
      reset();
    }
  }, [data, bases, reset]);

  return (
    <>
      {children({
        given: { bases, pullRequest: pullRequestAsked(pullRequest) },
        onKeep: (keeping, onPicked) => {
          mutate({ keeping, onPicked });
        },
      })}
    </>
  );
}
