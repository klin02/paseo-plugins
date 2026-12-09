import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { AccountsScreen } from "./client/accounts";

function Item({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarRow icon="Repeat" active={currentScreen?.screenId === "accounts"}
    onPress={() => openScreen({ screenId: "accounts" })} />;
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "accounts", title: "Antigravity 账号", Component: AccountsScreen });
  client.addSidebarHeaderItem({ id: "accounts", title: "Antigravity 账号", Component: Item });
  return () => {};
}
