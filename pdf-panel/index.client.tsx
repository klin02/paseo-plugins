import type { PluginClientContext } from "@getpaseo/plugin/client";
import { disposeDownloadUrls } from "./client/web";
import { PdfPanel } from "./client/pdf-panel";

export default function contribute(client: PluginClientContext) {
  const removePanel = client.addFilePanel({
    id: "pdf", title: "PDF", icon: "FileText",
    files: { extensions: ["pdf"] }, Component: PdfPanel,
  });
  return () => { removePanel(); disposeDownloadUrls(); };
}
