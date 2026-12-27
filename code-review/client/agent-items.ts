import { agentSections, agentsNotice, agentState, canSendTo, newAgentLabel } from "./feedback";
import type { Agents, Destination } from "./feedback";
import type { MenuItem, Point } from "./menu";

// What a menu of agents has to choose from: the agents something can be sent to, where there's
// something to send them, and whether it has something else.
interface Offered {
  agents: Agents | undefined;
  others: boolean;
}

// What a menu of agents is opened for: whether there's something to send them, and something else to
// choose.
export interface MenuFor {
  sendable: boolean;
  others: boolean;
}

// What the menu has to choose from, by the agents as listed, if they are.
export function offeredBy({ sendable, others }: MenuFor, agents: Agents | undefined): Offered {
  return { agents: sendable ? agents : undefined, others };
}

// Whether the menu has nothing to choose from.
function offersNothing({ agents, others }: Offered): boolean {
  return !others && !canSendTo(agents);
}

// Whether the menu can't be opened: while nothing can be chosen now, as while something's being sent,
// or where the agents are listed before it is, there's nothing to choose.
export function keepsShut(
  { disabled, listsFirst }: { disabled: boolean; listsFirst: boolean },
  offered: Offered,
): boolean {
  return disabled || (listsFirst && offersNothing(offered));
}

// What's said in place of the menu, once the agents are listed for it, or couldn't be, while it has
// nothing to choose from.
export function nothingOffered(offered: Offered, error: Error | null): string | undefined {
  return offersNothing(offered)
    ? agentsNotice({ pending: false, error, agents: offered.agents })
    : undefined;
}

// A menu of agents, while it's open: where it goes, the agents it lists, as they were when it opened,
// and when that was, in milliseconds since 1970.
export interface AgentsShown extends Offered {
  point: Point;
  now: number;
}

// The items of the menu, in sections, of the agents something can be sent to, to choose one from:
// those not at work, then those at work, and those it can't be sent to, disabled, each by what it's
// called, and what it's doing, or how long ago it was last active, as of when the menu opened. Last,
// a new agent, where one can be started, with its provider and model.
export function agentItems(
  { agents, now }: Pick<AgentsShown, "agents" | "now">,
  onChoose: (to: Destination) => void,
): MenuItem[][] {
  if (agents === undefined) {
    return [];
  }

  const { recipients, template } = agents;

  const listed = agentSections(recipients).map((section) =>
    section.map((agent) => ({
      label: agent.label,
      detail: agentState(agent, now),
      icon: "Bot",
      onPress: () => {
        onChoose({ agent });
      },
      disabled: agent.state === "unavailable",
    })),
  );

  if (template === undefined) {
    return listed;
  }

  const started = {
    label: "New agent",
    detail: newAgentLabel(template),
    icon: "Plus",
    onPress: () => {
      onChoose({ template });
    },
    disabled: false,
  };

  return [...listed, [started]];
}
