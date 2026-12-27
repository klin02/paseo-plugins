import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";

import { agentItems } from "./agent-items";
import type { AgentsShown } from "./agent-items";
import type { Destination } from "./feedback";
import { menuEndingAt } from "./menu";
import type { MenuSection } from "./menu";
import { Menu } from "./popup";

interface AgentMenuProps {
  // Undefined while it's closed.
  shown: AgentsShown | undefined;
  // What else there is to choose, after the agents.
  others: readonly MenuSection[];
  onChoose: (to: Destination) => void;
  onClose: () => void;
  theme: PluginTheme;
}

// The agents something can be sent to, to choose one from, each cut short where it's long, and last,
// what else there is to choose.
export function AgentMenu({
  shown,
  others,
  onChoose,
  onClose,
  theme,
}: AgentMenuProps): ReactElement | null {
  return shown === undefined ? null : (
    <Menu
      label="Choose an agent"
      point={shown.point}
      place={menuEndingAt}
      maxWidth={others.length === 0 ? 400 : 520}
      sections={[...agentItems(shown, onChoose), ...others]}
      onClose={onClose}
      theme={theme}
    />
  );
}
