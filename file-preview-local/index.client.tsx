import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { PdfFilePanel } from "./client/pdf-file-panel";
import { PreviewPanel } from "./client/panel";
import { strings } from "./shared/i18n";

export default function contribute(client: PluginClientContext) {
  const removePreview = client.addWorkspacePanel({
    id: "preview",
    title: strings().localPanelTitle,
    icon: "Eye",
    context: "workspace",
    locations: ["explorer", "workspace"],
    Component: PreviewPanel,
  });
  const removePdf = Platform.OS === "android" ? client.addFilePanel({
    id: "pdf",
    title: strings().pdfPanelTitle,
    icon: "FileText",
    files: { extensions: ["pdf"] },
    Component: PdfFilePanel,
  }) : undefined;
  return () => {
    removePdf?.();
    removePreview();
  };
}
