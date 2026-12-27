import type { ReactElement, ReactNode } from "react";
import { useContext } from "react";
import { View } from "react-native";

import { FontSizesContext } from "./fonts";
import { ButtonRoomContext, roomForButton } from "./sidebar-look";

interface BesideSidebarProps {
  // Whether the sidebar is hidden.
  hidden: boolean;
  children: ReactNode;
}

// What's beside the sidebar, or while it's hidden, in all of the panel, with the sidebar's button
// over its top left corner, which what shows at its top leaves room for.
export function BesideSidebar({ hidden, children }: BesideSidebarProps): ReactElement {
  const fonts = useContext(FontSizesContext);

  return (
    <View style={{ flex: 1 }}>
      <ButtonRoomContext value={roomForButton(hidden, fonts.button)}>{children}</ButtonRoomContext>
    </View>
  );
}
