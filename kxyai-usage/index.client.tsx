import type { PluginClientContext } from "@getpaseo/plugin/client";
import { QuotaSidebar } from "./client/sidebar.tsx";

export default function contribute(client: PluginClientContext) {
  return client.addSidebarFooterItem({
    id: "quota",
    title: "KXYAI",
    Component: QuotaSidebar,
  });
}
