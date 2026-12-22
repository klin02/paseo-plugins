import { ProxySettings } from "./client/ProxySettings";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AntigravityStatusBar } from "./client/SwitcherBar";

export default function contribute(client: PluginClientContext) {
  client.addSidebarFooterItem({
    id: "agy-status-switcher",
    title: "Antigravity 余额与切号",
    Component: AntigravityStatusBar,
  });
  return client.addSettingsScreen({ id: "proxy", title: "代理", icon: "Network", Component: ProxySettings });
}
