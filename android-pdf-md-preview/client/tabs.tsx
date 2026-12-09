import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginClientContext, PluginFilePanelProps, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, AppState, Pressable, ScrollView, Text, View } from "react-native";
import { openDocument } from "../shared/preview";
import { OpenDocumentProvider, useDocumentOpener, type DocumentOpener } from "./document-context";
import { PdfDocument } from "./pdf-document";
import { DocumentView } from "./preview";
import { createDocumentTabs as createController } from "./document-tabs";

type Document = RpcOutput<typeof openDocument>;
type Controller = ReturnType<typeof createController>;
type Theme = PluginWorkspacePanelProps["theme"];

export function PreviewDocuments({ documents, workspaceId, currentId, theme, beforeSwitch }: { documents: Controller; workspaceId: string; currentId?: string; theme: Theme; beforeSwitch?(): void }) {
  const snapshot = useSyncExternalStore(documents.subscribe, documents.getSnapshot, documents.getSnapshot);
  const [error, setError] = useState<string>();
  const select = async (document: Document) => {
    setError(undefined);
    try { await documents.open({ workspaceId, source: document.path }, beforeSwitch); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  return <View style={{ borderBottomWidth: 1, borderColor: theme.colors.border, paddingVertical: 6 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, paddingHorizontal: 10 }}>Preview documents</Text>
    <ScrollView horizontal contentContainerStyle={{ gap: 6, padding: 6 }}>
      {snapshot.filter((document) => document.workspaceId === workspaceId).map((document) => <Pressable key={document.id} accessibilityRole="tab" accessibilityState={{ selected: document.id === currentId }} accessibilityLabel={"Preview " + document.title} onPress={() => void select(document)} style={{ padding: 9, borderRadius: 6, backgroundColor: document.id === currentId ? theme.colors.surface2 : theme.colors.surface0, borderWidth: 1, borderColor: theme.colors.border }}><Text style={{ color: theme.colors.foreground }}>{document.title}</Text></Pressable>)}
    </ScrollView>
    {!!error && <Text accessibilityRole="alert" style={{ paddingHorizontal: 10, color: theme.colors.statusDanger }}>{error}</Text>}
  </View>;
}

export function createDocumentTabs(client: PluginClientContext) {
  const documents = createController(client, (document) => {
    const Component = ({ theme, layout, revision }: PluginWorkspacePanelProps) => {
      return <OpenDocumentProvider open={documents.open}><DocumentView document={document} theme={theme} layout={layout} refreshRevision={revision} navigation={(leave) => <PreviewDocuments documents={documents} workspaceId={document.workspaceId} currentId={document.id} theme={theme} beforeSwitch={leave} />} /></OpenDocumentProvider>;
    };
    return Component;
  });
  const Recovery = ({ workspaceId, theme }: PluginWorkspacePanelProps) => {
    const [error, setError] = useState<string>();
    const [loading, setLoading] = useState(false);
    const restore = useCallback(async () => {
      setLoading(true); setError(undefined);
      try { await documents.restore(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
      finally { setLoading(false); }
    }, []);
    useEffect(() => { void restore(); }, [restore]);
    return <View style={{ flex: 1, padding: 12, gap: 12, backgroundColor: theme.colors.surface0 }}><Text style={{ color: theme.colors.foreground }}>Restore preview documents</Text><Text style={{ color: theme.colors.foregroundMuted }}>Restoration retries automatically while the host reconnects. Select a document to return to its tab.</Text><PreviewDocuments documents={documents} workspaceId={workspaceId} theme={theme} />{loading && <ActivityIndicator color={theme.colors.accent} />}{!!error && <Text style={{ color: theme.colors.statusDanger }}>{error}</Text>}<Pressable accessibilityRole="button" accessibilityLabel="Retry restoring preview tabs" onPress={() => void restore()} style={{ padding: 12, backgroundColor: theme.colors.surface2 }}><Text style={{ color: theme.colors.foreground }}>Retry restoring tabs</Text></Pressable></View>;
  };
  // Always register recovery before any RPC: it is reachable even during reconnection.
  const removeRecovery = client.addWorkspacePanel({ id: "preview-documents", title: "Preview documents", icon: "Files", Component: Recovery });
  const removeCommand = client.addCommandCenterItem({ id: "restore-preview-documents", title: "Restore preview document tabs", icon: "Files", context: "workspace", onSelect({ openPanel }) { void documents.restore().catch(() => {}); openPanel("preview-documents"); } });
  const foreground = AppState.addEventListener("change", (state) => { if (state === "active") void documents.restore().catch(() => {}); });
  return { ...documents, dispose() { foreground.remove(); void removeCommand(); void removeRecovery(); documents.dispose(); } };
}

/** PDFs use their existing file surface; other documents retain workspace previews. */
export function FileLauncher(props: PluginFilePanelProps) {
  if (/\.pdf$/i.test(props.file.path)) return <PdfDocument path={props.file.path} workspaceId={props.workspaceId} theme={props.theme} layout={props.layout} refreshRevision={props.revision} />;
  return <TabLauncher {...props} />;
}
function TabLauncher({ file, workspaceId, revision, theme }: PluginFilePanelProps) {
  const open = useDocumentOpener();
  const [error, setError] = useState<string>();
  const launch = useCallback(async () => {
    setError(undefined);
    if (!open) { setError("Document tabs are unavailable."); return; }
    try { await open({ workspaceId, source: file.path }); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }, [open, workspaceId, file.path]);
  useEffect(() => { void launch(); }, [launch, revision]);
  return <View style={{ flex: 1, padding: 16, gap: 12, backgroundColor: theme.colors.surface0 }}>
    {error ? <Text selectable style={{ color: theme.colors.statusDanger }}>{error}</Text> : <ActivityIndicator color={theme.colors.accent} />}
    <Pressable accessibilityRole="button" accessibilityLabel="Open preview tab" onPress={() => void launch()} style={{ padding: 12, backgroundColor: theme.colors.surface2, borderRadius: 6 }}>
      <Text style={{ color: theme.colors.foreground }}>{error ? "Retry opening preview tab" : "Open preview tab"}</Text>
    </Pressable>
  </View>;
}
