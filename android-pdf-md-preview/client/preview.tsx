import type { PluginHostProps, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useAgent, useRpc, useWorkspace } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator, Dimensions, Image, PixelRatio, Pressable, ScrollView, Text, View } from "react-native";
import { z } from "zod";
import { groupPreviewMarkdown, parsePreviewMarkdown } from "../shared/markdown";
import { previewImage, readDocument, documentSchema, openDocument } from "../shared/preview";
import { renderPixelWidth } from "../shared/resolution";
import { ImageViewer } from "./image-viewer";
import { PdfDocument } from "./pdf-document";

type Theme = PluginHostProps["theme"];
type Target = { workspaceId?: string; agentId?: string };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function Button({ label, onPress, theme, disabled = false }: { label: string; onPress(): void; theme: Theme; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={{ padding: 10, borderRadius: 6, backgroundColor: theme.colors.surface2, opacity: disabled ? 0.4 : 1 }}>
    <Text style={{ color: theme.colors.foreground }}>{label}</Text>
  </Pressable>;
}
function Failure({ error, retry, theme }: { error: unknown; retry(): void; theme: Theme }) {
  return <View style={{ padding: 12, gap: 8 }}><Text selectable style={{ color: theme.colors.statusDanger }}>{errorText(error)}</Text><Button label="Retry" onPress={retry} theme={theme} /></View>;
}
function Loading({ theme }: { theme: Theme }) {
  return <View style={{ padding: 16, flexDirection: "row", gap: 8 }}><ActivityIndicator color={theme.colors.accent} /><Text style={{ color: theme.colors.foregroundMuted }}>Loading preview…</Text></View>;
}
function Raster({ value, width, alt, theme, retry }: { value: { uri: string; width: number; height: number }; width: number; alt: string; theme: Theme; retry(): void }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [value.uri]);
  if (failed) return <Failure theme={theme} error="The client could not display this image." retry={() => { setFailed(false); retry(); }} />;
  const displayWidth = Math.min(width, value.width);
  return <Image source={{ uri: value.uri }} accessibilityLabel={alt || "Preview image"} resizeMode="contain" resizeMethod="scale" style={{ width: displayWidth, height: displayWidth * value.height / value.width }} onError={() => setFailed(true)} />;
}
function PreviewImage({ source, alt, target, documentPath, width, theme, revision = 0, popup = false }: { source: string; alt: string; target: Target; documentPath?: string; width: number; theme: Theme; revision?: number | string; popup?: boolean }) {
  const rpc = useRpc(previewImage);
  const [expanded, setExpanded] = useState(false);
  const pixelWidth = renderPixelWidth(width, PixelRatio.get());
  const query = useQuery({ queryKey: ["preview-image", target, documentPath, source, pixelWidth, revision], queryFn: () => rpc({ ...target, source, documentPath, width: pixelWidth }), staleTime: 60_000, gcTime: 60_000, retry: false, placeholderData: (previous) => previous });
  return <View style={{ gap: 5, paddingVertical: 8 }}>
    {query.isPending ? <Loading theme={theme} /> : query.isError ? <Failure theme={theme} error={query.error} retry={() => void query.refetch()} /> : popup ? <Pressable accessibilityRole="button" accessibilityLabel={"Expand image: " + (alt || "preview")} onPress={() => setExpanded(true)}><Raster value={query.data} width={width} alt={alt} theme={theme} retry={() => void query.refetch()} /></Pressable> : <Raster value={query.data} width={width} alt={alt} theme={theme} retry={() => void query.refetch()} />}
    {!!alt && <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{alt}</Text>}
    {expanded && query.data && <ImagePopup initial={query.data} source={source} target={target} documentPath={documentPath} width={width} theme={theme} alt={alt} onClose={() => setExpanded(false)} revision={revision} />}
  </View>;
}
function ImagePopup({ initial, source, target, documentPath, width, theme, alt, onClose, revision }: { initial: { uri: string; width: number; height: number }; source: string; target: Target; documentPath?: string; width: number; theme: Theme; alt: string; onClose(): void; revision: number | string }) {
  const rpc = useRpc(previewImage);
  const [scale, setScale] = useState(1);
  const pixelWidth = renderPixelWidth(Math.max(1200, width) * scale, PixelRatio.get());
  const query = useQuery({ queryKey: ["preview-lightbox", target, documentPath, source, pixelWidth, revision], queryFn: () => rpc({ ...target, source, documentPath, width: pixelWidth }), placeholderData: (previous) => previous ?? initial, retry: false, staleTime: 60_000, gcTime: 30_000 });
  return <ImageViewer value={query.data ?? initial} theme={theme} alt={alt} onClose={onClose} onRequestResolution={setScale} error={query.isError ? errorText(query.error) : undefined} onRetry={() => void query.refetch()} />;
}
export function MixedMarkdown({ text, target, documentPath, linkBase, theme, layout, revision = 0 }: { text: string; target: Target; documentPath?: string; linkBase?: string; theme: Theme; layout?: PluginHostProps["layout"]; revision?: number | string }) {
  const [width, setWidth] = useState(640);
  const resolve = useRpc(openDocument);
  const [pdf, setPdf] = useState<z.infer<typeof documentSchema>>();
  const [pdfError, setPdfError] = useState<string>();
  const [openingPdf, setOpeningPdf] = useState<string>();
  const opening = useRef(0);
  const view = useRef<View>(null);
  useEffect(() => () => { opening.current++; }, []);
  const showPdf = async (source: string) => {
    const request = ++opening.current;
    setOpeningPdf(source); setPdfError(undefined);
    try {
      const document = await resolve({ ...target, source, documentPath });
      if (request === opening.current) view.current?.measureInWindow((x, y, width, height) => {
        const window = Dimensions.get("window");
        if (request === opening.current && width > 0 && height > 0 && x < window.width && y < window.height && x + width > 0 && y + height > 0) setPdf(document);
      });
    } catch (error) { if (request === opening.current) setPdfError(errorText(error)); }
    finally { if (request === opening.current) setOpeningPdf(undefined); }
  };
  const instanceId = useId();
  const [imageRevision, setImageRevision] = useState(0);
  const parsed = useMemo(() => parsePreviewMarkdown(text), [text]);
  const workspaceRoot = useWorkspace(target.workspaceId ?? "", (workspace) => workspace.directory);
  const segments = useMemo(() => groupPreviewMarkdown(parsed, documentPath, linkBase ?? workspaceRoot ?? undefined, layout?.platform !== "web"), [parsed, documentPath, linkBase, workspaceRoot, layout?.platform]);
  return <View ref={view} collapsable={false} onLayout={(event) => { const next = Math.floor(event.nativeEvent.layout.width); if (next > 0) setWidth(next); }} style={{ alignSelf: "stretch" }}>
    {parsed.segments.some((segment) => segment.kind === "image") && <View style={{ alignSelf: "flex-start", paddingVertical: 4 }}><Button label="Refresh images" onPress={() => setImageRevision((value) => value + 1)} theme={theme} /></View>}
    {segments.map((segment, index) => segment.kind === "image"
      ? <PreviewImage key={index} popup source={segment.source} alt={segment.alt} target={target} documentPath={documentPath} width={width} theme={theme} revision={instanceId + ":" + String(revision) + ":" + imageRevision} />
      : <View key={index}>{segment.text.trim() ? <Markdown>{segment.text + (parsed.definitions ? "\n\n" + parsed.definitions : "")}</Markdown> : null}
        {segment.pdfLinks?.map((link) => <Pressable key={link.source} accessibilityRole="link" accessibilityLabel={"Open PDF: " + link.alt} disabled={!!openingPdf} onPress={() => void showPdf(link.source)} style={{ paddingVertical: 10 }}><Text style={{ color: theme.colors.accent }}>{openingPdf === link.source ? "Opening PDF…" : "PDF · " + link.alt}</Text></Pressable>)}</View>)}
    {!!pdfError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{pdfError}</Text>}
    {pdf && <PdfDocument key={pdf.id} path={pdf.path} workspaceId={pdf.workspaceId} theme={theme} layout={layout ?? { compact: true, platform: "android" }} activityView={view} onExit={() => setPdf(undefined)} />}
  </View>;
}
function ImageDocument({ document, theme }: { document: z.infer<typeof documentSchema>; theme: Theme }) {
  const [width, setWidth] = useState(640);
  const [zoom, setZoom] = useState(1);
  const [revision, setRevision] = useState(0);
  const instanceId = useId();
  return <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }} onLayout={(event) => setWidth(Math.max(1, Math.floor(event.nativeEvent.layout.width) - 24))}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", padding: 8, gap: 8, alignItems: "center" }}>
      <Button label="Zoom out" theme={theme} disabled={zoom <= 0.5} onPress={() => setZoom((value) => Math.max(0.5, value - 0.25))} />
      <Text style={{ color: theme.colors.foreground }}>{Math.round(zoom * 100)}%</Text>
      <Button label="Zoom in" theme={theme} disabled={zoom >= 4} onPress={() => setZoom((value) => Math.min(4, value + 0.25))} />
      <Button label="Refresh" theme={theme} onPress={() => setRevision((value) => value + 1)} />
    </View>
    <ScrollView><ScrollView horizontal contentContainerStyle={{ padding: 12 }}>
      <PreviewImage source={document.path} alt={document.title} target={{ workspaceId: document.workspaceId }} width={width * zoom} theme={theme} revision={instanceId + ":" + revision} />
    </ScrollView></ScrollView>
  </View>;
}

function MarkdownDocument({ document, theme, layout }: { document: z.infer<typeof documentSchema>; theme: Theme; layout: PluginHostProps["layout"] }) {
  const read = useRpc(readDocument);
  const query = useQuery({ queryKey: ["preview-document", document.workspaceId, document.path], queryFn: () => read({ workspaceId: document.workspaceId, path: document.path }), retry: false });
  return <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 12 : 20 }}>
    <View style={{ alignSelf: "flex-start", marginBottom: 8 }}><Button label="Refresh document" theme={theme} onPress={() => void query.refetch()} /></View>
    {query.isPending ? <Loading theme={theme} /> : query.isError ? <Failure error={query.error} retry={() => void query.refetch()} theme={theme} /> : <MixedMarkdown text={query.data.text} target={{ workspaceId: document.workspaceId }} documentPath={document.path} theme={theme} layout={layout} revision={query.data.version} />}
  </ScrollView>;
}

export function DocumentView({ document, theme, layout, navigation, refreshRevision = 0 }: { document: z.infer<typeof documentSchema>; theme: Theme; layout: PluginHostProps["layout"]; navigation?: (leave: () => void) => ReactNode; refreshRevision?: number }) {
  if (document.kind === "pdf") return <PdfDocument path={document.path} workspaceId={document.workspaceId} theme={theme} layout={layout} refreshRevision={refreshRevision} />;
  return <View style={{ flex: 1 }}>{navigation?.(() => {})}{document.kind === "markdown" ? <MarkdownDocument document={document} theme={theme} layout={layout} /> : <ImageDocument document={document} theme={theme} />}</View>;
}
export const timelineSchema = z.object({ text: z.string(), phase: z.enum(["streaming", "complete"]) });
export function SvgMessage({ agentId, item, theme, layout }: PluginTimelineItemProps<z.infer<typeof timelineSchema>>) {
  const agent = useAgent(agentId, (value) => ({ workspaceId: value.workspaceId, cwd: value.cwd }));
  return <MixedMarkdown text={item.data.text} target={{ agentId, workspaceId: agent?.workspaceId }} linkBase={agent?.cwd} theme={theme} layout={layout} />;
}
