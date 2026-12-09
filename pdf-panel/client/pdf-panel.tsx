import { type PluginFilePanelProps, useFileBytes, useFileUrl, useRpc } from "@getpaseo/plugin/client";
import { DocumentFrame, Loading } from "@getpaseo/plugin/client/ui";
import { Platform, Text } from "react-native";
import { readerKey, readSavedPosition } from "./position";
import { logDownload } from "../shared/download";
import { WebReader } from "./web";

function NativeReader({ file, theme }: PluginFilePanelProps) {
  const url = useFileUrl(file);
  if (url.status === "loading") return <Loading />;
  if (url.status === "error") return <Text style={{ color: theme.colors.statusDanger }}>{url.error.message}</Text>;
  return <DocumentFrame url={url.url} />;
}
function Reader(props: PluginFilePanelProps) {
  const { file, tab, theme } = props;
  const result = useFileBytes(file);
  const log = useRpc(logDownload);
  const key = readerKey(props.host.id, props.workspaceId, file.path);
  // Keep the iframe mounted through transient compile errors so its last view survives.
  return <WebReader name={file.name} onDownloadStatus={(status) => {
    if (["saved", "handed-off", "cancelled", "failed"].includes(status.phase)) {
      void log({ ...status, phase: status.phase as "saved" | "handed-off" | "cancelled" | "failed" })
        .catch(error => console.warn("[pdf-download] Diagnostic log unavailable", error));
    }
  }} bytes={result.status === "ready" ? result.bytes : undefined}
    error={result.status === "error" ? result.error.message : undefined}
    initialPosition={readSavedPosition(tab.state, key)}
    onPosition={(position) => tab.setState({ readerKey: key, path: file.path, position })}
    foreground={theme.colors.foreground} background={theme.colors.surface0} />;
}
export function PdfPanel(props: PluginFilePanelProps) {
  return Platform.OS === "web" ? <Reader key={readerKey(props.host.id, props.workspaceId, props.file.path)} {...props} /> : <NativeReader {...props} />;
}
