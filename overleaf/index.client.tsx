import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { OverleafLibrary } from "./client/library";

function OverleafSidebar({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarRow icon="Cloud" active={currentScreen?.screenId === "overleaf"}
    onPress={() => openScreen({ screenId: "overleaf" })} />;
}

export default function contribute(client: PluginClientContext) {
  const screen = client.addScreen({ id: "overleaf", title: "Overleaf", Component: props => <OverleafLibrary key={props.host.id} {...props} /> });
  const sidebar = client.addSidebarHeaderItem({ id: "overleaf", title: "Overleaf", Component: OverleafSidebar });
  const command = client.addCommandCenterItem({ id: "open-overleaf", title: "Overleaf: 账号和项目", icon: "Cloud", context: "global",
    onSelect({ openScreen }) { openScreen({ screenId: "overleaf" }); } });
  return () => { command(); sidebar(); screen(); };
}
