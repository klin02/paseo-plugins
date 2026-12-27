import { usePaseo } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement, ReactNode, RefObject } from "react";
import { useMemo, useState } from "react";
import type { View } from "react-native";

import { keepsShut, nothingOffered, offeredBy } from "./agent-items";
import type { AgentsShown, MenuFor } from "./agent-items";
import { agentsIn, agentsPage, configOf } from "./feedback";
import type { Agents, AgentServer } from "./feedback";

// What opens the menu of agents to send something to, and the menu while it's open.
export interface AgentChoice {
  server: AgentServer;
  // The workspace's, as listed, if they are.
  agents: UseQueryResult<Agents>;
  shown: AgentsShown | undefined;
  // Whether it can't be opened: while what it's for can't be done, or there's nothing to choose.
  unsendable: boolean;
  // Opens it above the button, unless it can't be.
  choose: (button: RefObject<View | null>) => Promise<void>;
  close: () => void;
}

// What reaches agents through the daemon: the host's, those active most recently first, what one's
// doing, as the daemon has it now, one sent a message, once the turn it's taking ends or in it, as
// the delivery says, and a new one in the workspace, which starts with it.
function useAgentServer(workspace: string): AgentServer {
  const paseo = usePaseo();

  return useMemo(
    () => ({
      listAgents: async (cursor) => {
        const page = await paseo.agents.list({
          page: agentsPage(cursor),
          sort: [{ key: "updated_at", direction: "desc" }],
        });

        return page;
      },
      readAgent: async (agent) => {
        const read = await paseo.agents.ref(agent).refresh();

        return read?.agent ?? null;
      },
      send: async (agent, prompt, attachments, delivery) => {
        await paseo.agents.ref(agent).send(prompt, { activeTurnBehavior: delivery, attachments });
      },
      start: async (template, prompt, attachments) => {
        await paseo.workspaces
          .ref(workspace)
          .agents.create({ config: configOf(template), prompt, attachments });
      },
    }),
    [paseo, workspace],
  );
}

interface AgentChoosingProps extends MenuFor {
  // The workspace's ID, whose agents they are.
  workspace: string;
  // Whether they're listed before the menu's opened, so that it can't be while there's none.
  listsFirst: boolean;
  // Whether nothing can be chosen now, as while something's being sent.
  disabled: boolean;
  // What sends to the one chosen.
  children: (choice: AgentChoice) => ReactNode;
}

// The menu of the workspace's agents, which lists them again as it's opened, so that it says which are
// at work now, and where there's nothing to choose then, says so instead.
export function AgentChoosing({
  workspace,
  listsFirst,
  disabled,
  children,
  ...menu
}: AgentChoosingProps): ReactElement {
  const toast = useToast();
  const server = useAgentServer(workspace);
  const [shown, setShown] = useState<AgentsShown>();

  const agents = useQuery({
    queryKey: ["better-diff agents", workspace],
    queryFn: async () => {
      const listed = await agentsIn(server, workspace);

      return listed;
    },
    enabled: listsFirst,
  });

  const unsendable = keepsShut({ disabled, listsFirst }, offeredBy(menu, agents.data));

  // Opens the menu above the button, its right edge at the button's, with the agents as they are.
  async function open(button: RefObject<View | null>): Promise<void> {
    const { data, error } = await agents.refetch();
    const offered = offeredBy(menu, data);
    const nothing = nothingOffered(offered, error);

    if (nothing !== undefined) {
      toast.show(nothing, { variant: "warning" });

      return;
    }

    button.current?.measureInWindow((x, y, width) => {
      setShown({ point: { x: x + width, y }, now: Date.now(), ...offered });
    });
  }

  return (
    <>
      {children({
        server,
        agents,
        shown,
        unsendable,
        choose: async (button) => {
          if (!unsendable) {
            await open(button);
          }
        },
        close: () => {
          setShown(undefined);
        },
      })}
    </>
  );
}
