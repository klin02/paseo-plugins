import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import { basesIn, keepingBases } from "../shared/kept-base";
import type { keepBaseRpc } from "../shared/kept-base";
import { tipsOf } from "./refs";
import { inTurns, metadataOn } from "./workspace-metadata";
import type { Host } from "./workspace-metadata";

type Keep = (
  input: RpcInput<typeof keepBaseRpc>,
  context: { paseo: Host },
) => Promise<RpcOutput<typeof keepBaseRpc>>;

// What keeps bases on the host's workspaces.
interface KeptBases {
  // Has the workspace keep the base for the branch, or none, beside those it keeps for the
  // repository's other branches, and forget those of branches the repository no longer has, as a
  // branch renamed or deleted. Fails where the host hasn't the workspace.
  keep: Keep;
}

export function basesKept(): KeptBases {
  const inTurn = inTurns();

  return {
    keep: async ({ workspace, directory, branch, base }, { paseo }) => {
      await inTurn(workspace, async () => {
        const [metadata, tips] = await Promise.all([
          metadataOn(paseo, workspace),
          tipsOf(directory),
        ]);

        const branches = new Set(tips.map(({ ref }) => ref));

        const others = Object.entries(basesIn(metadata)).filter(
          ([each]) => each !== branch && branches.has(each),
        );

        const now = Object.fromEntries(base === null ? others : [...others, [branch, base]]);

        await paseo.workspaces.ref(workspace).setMetadata(keepingBases(now));
      });

      return {};
    },
  };
}
