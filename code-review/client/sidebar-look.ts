import { createContext } from "react";

import type { SidebarTab } from "./tab-state";

// The button that hides the sidebar, or shows it again: its name, and its icon, Lucide's, which say
// what pressing it does.
export interface SidebarButton {
  name: string;
  icon: string;
}

// What shows of the sidebar, shown or hidden.
export interface SidebarLook {
  // Its own width while it shows, and while it's hidden, over the diff's top left corner, as wide as
  // its button, so that it takes no width from the diff.
  column: { width: number } | typeof overDiff;
  // Whether what it lists shows, beside the separator that resizes it.
  listed: boolean;
  // The tab its bar shows, while it shows and has tabs.
  tab: SidebarTab | undefined;
  button: SidebarButton;
}

const overDiff = { position: "absolute", top: 0, left: 0, zIndex: 2 } as const;

const hiding: SidebarButton = { name: "Hide sidebar", icon: "PanelLeftClose" };
const showing: SidebarButton = { name: "Show sidebar", icon: "PanelLeftOpen" };

// What shows of the sidebar, hidden or not, of the width it has while it shows, and the tab that
// shows in it, while it has tabs: while it shows, all of it, and while it's hidden, only the button
// that shows it again.
export function sidebarLook(
  hidden: boolean,
  width: number,
  tab: SidebarTab | undefined,
): SidebarLook {
  return hidden
    ? { column: overDiff, listed: false, tab: undefined, button: showing }
    : { column: { width }, listed: true, tab, button: hiding };
}

// How much further in than usual what shows at the diff's top starts, so that the sidebar's button,
// as large as this, covers none of it while the sidebar is hidden: 8 past the button, which is 6 in
// from the edge, rather than 12 in from the edge itself.
export function roomForButton(hidden: boolean, button: number): number {
  return hidden ? button + 2 : 0;
}

// The room that what shows at the diff's top leaves for the sidebar's button.
export const ButtonRoomContext = createContext(0);
