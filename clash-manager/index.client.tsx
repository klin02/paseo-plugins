import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { MainScreen } from "./client/MainScreen.tsx";
import { SettingsScreen } from "./client/SettingsScreen.tsx";

function ClashSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Network"
      label="Clash / Mihomo"
      active={currentScreen?.screenId === "main"}
      onPress={() => openScreen({ screenId: "main" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const stopScreen = client.addScreen({
    id: "main",
    title: "Clash / Mihomo",
    Component: MainScreen,
  });
  const stopSidebar = client.addSidebarHeaderItem({
    id: "main",
    title: "Clash / Mihomo",
    Component: ClashSidebarItem,
  });
  const stopSettings = client.addSettingsScreen({
    id: "connection",
    title: "Clash / Mihomo",
    icon: "Network",
    Component: SettingsScreen,
  });
  const stopCommand = client.addCommandCenterItem({
    id: "open-clash-manager",
    title: "打开 Clash / Mihomo 代理管理",
    icon: "Network",
    context: "global",
    keywords: ["clash", "mihomo", "proxy", "vpn", "代理", "分流", "订阅", "家宽"],
    onSelect({ openScreen }) {
      openScreen({ screenId: "main" });
    },
  });

  return () => {
    stopCommand();
    stopSettings();
    stopSidebar();
    stopScreen();
  };
}
