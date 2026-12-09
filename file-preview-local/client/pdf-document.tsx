import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { FlatList, Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, Image, Modal, PanResponder, PixelRatio, Pressable, ScrollView, Text, View } from "react-native";
import type { FlatList as NativeFlatList } from "react-native";
import { pdfDownloadRpc, pdfInfoRpc, pdfPageRpc, pdfPositionReadRpc, pdfPositionWriteRpc, pdfTextRpc, type PdfReadingPosition } from "../shared/preview";
import { strings } from "../shared/i18n";
import { PDF_PADDING, PDF_PAGE_GAP, pdfAnchorOffset, pdfPageLayouts, pdfReflowViewport, pdfScrollGeometryReady, pdfViewportAnchor, pdfVisibleWindow, type PdfAnchor, type PdfContentSize, type PdfPageLayout } from "../shared/pdf-layout";
import { PinchSurface } from "./zoom-surface";
import { usePanelActivity } from "./panel-activity";
import { downloadPdf, saveAndroidPdf } from "./pdf-download";

type Theme = PluginHostProps["theme"];
type Focal = { x: number; y: number };
const t = strings();
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const clamp = (value: number, max: number) => Math.min(Math.max(0, value), Math.max(0, max));

function Button({ label, onPress, theme, disabled = false }: { label: string; onPress(): void; theme: Theme; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={{ padding: 9, borderRadius: 6, backgroundColor: theme.colors.surface2, opacity: disabled ? 0.4 : 1 }}><Text style={{ color: theme.colors.foreground }}>{label}</Text></Pressable>;
}

function PdfRaster({ path, workspaceId, version, page, displayWidth, height, enabled, revision, theme, onLongPress }: { path: string; workspaceId: string; version: string; page: number; displayWidth: number; height: number; enabled: boolean; revision: number; theme: Theme; onLongPress?(): void }) {
  const getPage = useRpc(pdfPageRpc);
  const pixelWidth = Math.min(1800, Math.max(320, Math.ceil(displayWidth * PixelRatio.get() / 32) * 32));
  const query = useQuery({ queryKey: ["preview-pdf-page", workspaceId, path, version, page, pixelWidth, revision], queryFn: () => getPage({ workspaceId, path, page, width: pixelWidth, version }), enabled, retry: false, staleTime: 60_000, gcTime: 30_000, placeholderData: (previous) => previous });
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [query.data?.base64]);
  const failed = query.isError || imageFailed;
  const image = query.data && !imageFailed && <Image source={{ uri: "data:image/jpeg;base64," + query.data.base64 }} accessibilityLabel={"PDF page " + page} resizeMode="contain" resizeMethod="scale" onError={() => setImageFailed(true)} style={{ width: displayWidth, height }} />;
  return <View style={{ width: displayWidth, height, backgroundColor: "#ffffff", alignItems: "center", justifyContent: "center" }}>
    {onLongPress && image ? <Pressable accessible={false} onLongPress={onLongPress}>{image}</Pressable> : image}
    {failed ? <View style={{ position: "absolute", bottom: 12, padding: 12, gap: 8, maxWidth: Math.min(displayWidth, 360), backgroundColor: theme.colors.surface0, borderRadius: 6 }}><Text style={{ color: theme.colors.statusDanger }}>{imageFailed ? "The client could not display this page." : errorText(query.error)}</Text><Button label={"Retry page " + page} theme={theme} onPress={() => { setImageFailed(false); void query.refetch(); }} /></View>
      : !query.data && (enabled ? <ActivityIndicator color={theme.colors.accent} /> : <Text style={{ color: "#777777" }}>Page {page}</Text>)}
  </View>;
}

type ReaderProps = {
  path: string;
  workspaceId: string;
  theme: Theme;
  layout: PluginHostProps["layout"];
  onExit?(): void;
  refreshRevision?: number;
};

export function PdfReader(props: ReaderProps) {
  const readPosition = useRpc(pdfPositionReadRpc);
  const [initial, setInitial] = useState<{ position: PdfReadingPosition | null; error?: string }>();
  const { path, workspaceId } = props;
  useEffect(() => {
    let active = true;
    void readPosition({ path, workspaceId }).then(
      ({ position }) => { if (active) setInitial({ position }); },
      (error) => { if (active) setInitial({ position: null, error: errorText(error) }); },
    );
    return () => { active = false; };
  }, [path, workspaceId, readPosition]);
  if (!initial) return <ActivityIndicator color={props.theme.colors.accent} />;
  return <PdfDocument {...props} initial={initial.position} readError={initial.error} />;
}

function PdfDocument({ path, workspaceId, theme, layout, onExit, refreshRevision = 0, initial, readError }: ReaderProps & { initial: PdfReadingPosition | null; readError?: string }) {
  const mobile = layout.platform !== "web";
  const usesModal = mobile && !onExit;
  const getInfo = useRpc(pdfInfoRpc);
  const readDownload = useRpc(pdfDownloadRpc);
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);
  const download = useRef<AbortController | null>(null);
  useEffect(() => () => download.current?.abort(), []);
  const writePosition = useRpc(pdfPositionWriteRpc);
  const info = useQuery({ queryKey: ["preview-pdf-info", workspaceId, path], queryFn: () => getInfo({ workspaceId, path }), retry: false, refetchOnMount: "always" });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(initial?.zoom ?? 1);
  const gestureZoom = useRef(zoom);
  const gestureScale = useRef(new Animated.Value(1)).current;
  const gestureX = useRef(new Animated.Value(0)).current;
  const gestureY = useRef(new Animated.Value(0)).current;
  const startFocal = useRef<Focal>({ x: 0, y: 0 });
  const [gestureStartFocal, setGestureStartFocal] = useState<Focal>({ x: 0, y: 0 });
  const [readerOpen, setReaderOpen] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = () => { setRevision((value) => value + 1); void info.refetch(); };
  const activity = usePanelActivity(layout.platform, () => {
    if (usesModal && readerOpen) { prepareRemount(); refresh(); }
  }, suspendReader);
  const lastRevision = useRef(refreshRevision);
  useEffect(() => {
    if (lastRevision.current === refreshRevision) return;
    lastRevision.current = refreshRevision;
    refresh();
  }, [refreshRevision]);
  const [pinching, setPinching] = useState(false);
  const [visibleWindow, setVisibleWindow] = useState({ first: 0, last: 1, current: 0 });
  const list = useRef<NativeFlatList<PdfPageLayout>>(null);
  const horizontal = useRef<ScrollView>(null);
  const offset = useRef({ x: 0, y: 0 });
  const pendingScroll = useRef<{ y: number; x: number; zoom: number; expected: PdfContentSize } | null>(null);
  const nativeListSize = useRef<PdfContentSize>({ width: 0, height: 0 });
  const nativeHorizontalWidth = useRef(0);
  const panTouch = useRef<{ id: string; x: number; y: number } | null>(null);
  const pinchPosition = useRef({ x: 0, y: 0 });
  const nativeScrollActive = useRef(false);
  const pinchAnchor = useRef<{ vertical: PdfAnchor; horizontalFraction: number } | null>(null);
  const restore = useRef(true);
  const [tool, setTool] = useState<"outline" | "text" | null>(null);
  const [textPage, setTextPage] = useState(1);
  const [positionError, setPositionError] = useState(readError ? t.positionFailed : "");
  const positionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queuedPosition = useRef<PdfReadingPosition | undefined>(undefined);
  const saveQueue = useRef(Promise.resolve());
  const baseWidth = Math.max(1, viewport.width - 2 * PDF_PADDING);
  const displayWidth = baseWidth * zoom;
  const pages = useMemo(() => pdfPageLayouts(info.data?.sizes ?? [], displayWidth), [info.data?.sizes, displayWidth]);
  const previousDocumentSizes = useRef(info.data?.sizes);
  const contentWidth = Math.max(viewport.width, displayWidth + 2 * PDF_PADDING);
  const latestWriter = useRef(writePosition);
  latestWriter.current = writePosition;
  function flushPosition() {
    clearTimeout(positionTimer.current);
    const position = queuedPosition.current;
    if (!position) return;
    queuedPosition.current = undefined;
    saveQueue.current = saveQueue.current.then(async () => {
      try { await latestWriter.current({ path, workspaceId, position }); setPositionError(""); }
      catch (error) { setPositionError(errorText(error)); }
    });
  }
  useEffect(() => () => flushPosition(), [path, workspaceId]);

  function rememberPosition(layouts: PdfPageLayout[], y: number, x: number, pageWidth: number, scale: number) {
    if (restore.current || !layouts.length) return;
    const anchor = pdfViewportAnchor(layouts, y + PDF_PADDING);
    queuedPosition.current = {
      ...anchor,
      zoom: scale,
      xFraction: clamp((x + viewport.width / 2 - PDF_PADDING) / pageWidth, 1),
    };
    clearTimeout(positionTimer.current);
    positionTimer.current = setTimeout(flushPosition, 250);
  }
  const resetTransform = () => { gestureScale.setValue(1); gestureX.setValue(0); gestureY.setValue(0); };
  function suspendReader() {
    flushPosition();
    setPinching(false); swipeState.current.edge = 0; swipeState.current.pinching = false; panTouch.current = null; pinchAnchor.current = null;
    gestureZoom.current = zoom; resetTransform();
  }
  const swipeState = useRef({ zoom, pinching, multiTouch: false, edge: 0, width: viewport.width, close: () => {} });
  const close = () => {
    if (tool) { setTool(null); return; }
    flushPosition();
    setReaderOpen(false);
    onExit?.();
  };
  swipeState.current.zoom = zoom;
  swipeState.current.pinching = pinching;
  swipeState.current.width = viewport.width;
  swipeState.current.close = close;
  const pan = useMemo(() => {
    const beginTouch = (event: import("react-native").GestureResponderEvent) => {
      const state = swipeState.current;
      if (event.nativeEvent.touches.length !== 1) { state.multiTouch = true; state.edge = 0; return; }
      const finger = event.nativeEvent.touches[0];
      state.multiTouch = false;
      // The Explorer handles edge swipes when the reader is inside its panel.
      state.edge = !usesModal ? 0 : finger.pageX <= 24 ? 1 : finger.pageX >= state.width - 24 ? -1 : 0;
    };
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: (event) => {
        beginTouch(event);
        return false;
      },
      onMoveShouldSetPanResponderCapture: (event, gesture) => {
        const state = swipeState.current;
        return event.nativeEvent.touches.length === 1 && !state.pinching && !state.multiTouch && (state.zoom > 1 && Math.hypot(gesture.dx, gesture.dy) > 6 || state.edge * gesture.dx > 18 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5);
      },
      onPanResponderRelease: (_event, gesture) => {
        const state = swipeState.current;
        if (!state.multiTouch && !state.pinching && state.edge * gesture.dx > 72 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5) state.close();
        state.edge = 0;
      },
      onPanResponderTerminate: () => { swipeState.current.edge = 0; panTouch.current = null; },
      onPanResponderTerminationRequest: (event) => event.nativeEvent.touches.length > 1,
      onShouldBlockNativeResponder: () => true,
    });
  }, [usesModal]);
  const applyPendingScroll = () => {
    const pending = pendingScroll.current;
    if (!pending || !list.current || !horizontal.current || !pdfScrollGeometryReady(pending.expected, nativeListSize.current, nativeHorizontalWidth.current)) return;
    nativeScrollActive.current = false;
    list.current?.scrollToOffset({ offset: pending.y, animated: false });
    horizontal.current?.scrollTo({ x: pending.x, animated: false });
    offset.current = { x: pending.x, y: pending.y };
    pendingScroll.current = null;
  };
  useEffect(() => {
    const next = pdfVisibleWindow(pages, pendingScroll.current?.y ?? offset.current.y, viewport.height);
    setVisibleWindow((previous) => previous.first === next.first && previous.last === next.last && previous.current === next.current ? previous : next);
  }, [pages, viewport.height]);
  useEffect(() => {
    if (!viewport.width || !pages.length) return;
    // Same-size pans can use current native geometry; resizes await both acknowledgements.
    const oldSizes = previousDocumentSizes.current;
    if (restore.current) {
      restore.current = false;
      const last = pages[pages.length - 1];
      const height = last.offset + last.length + PDF_PADDING;
      const y = initial ? clamp(pdfAnchorOffset(pages, initial, PDF_PADDING), height - viewport.height) : 0;
      const x = initial ? clamp(initial.xFraction * displayWidth + PDF_PADDING - viewport.width / 2, contentWidth - viewport.width) : 0;
      pendingScroll.current = { x, y, zoom, expected: { width: contentWidth, height } };
      setVisibleWindow(pdfVisibleWindow(pages, y, viewport.height));
    } else if (info.data?.sizes && oldSizes !== info.data.sizes) {
      const pending = pendingScroll.current ?? { ...offset.current, zoom, expected: { width: contentWidth, height: 0 } };
      const oldPages = pdfPageLayouts(oldSizes ?? [], baseWidth * pending.zoom);
      const anchor = pdfViewportAnchor(oldPages, pending.y + PDF_PADDING);
      const last = pages[pages.length - 1];
      const height = last ? last.offset + last.length + PDF_PADDING : 2 * PDF_PADDING;
      pending.y = Math.min(Math.max(0, height - viewport.height), pdfAnchorOffset(pages, anchor, PDF_PADDING));
      pending.expected = { width: contentWidth, height };
      pendingScroll.current = pending;
      setVisibleWindow(pdfVisibleWindow(pages, pending.y, viewport.height));
    }
    previousDocumentSizes.current = info.data?.sizes;
    applyPendingScroll();
  }, [zoom, pages, viewport.width, viewport.height]);

  function resizeViewport(next: PdfContentSize) {
    if (next.width <= 0 || next.height <= 0 || next.width === viewport.width && next.height === viewport.height) return;
    // A zoom may still be waiting for native geometry; preserve its intended position.
    const pending = pendingScroll.current;
    const currentZoom = pending?.zoom ?? zoom;
    const reflow = pdfReflowViewport(info.data?.sizes ?? [], viewport, next, currentZoom, pending ?? offset.current);
    pendingScroll.current = { x: reflow.x, y: reflow.y, zoom: currentZoom, expected: reflow.expected };
    setVisibleWindow(pdfVisibleWindow(reflow.pages, reflow.y, next.height));
    setViewport(next);
  }

  function beginZoom(focal: Focal) {
    panTouch.current = null;
    nativeScrollActive.current = false;
    swipeState.current.multiTouch = true;
    pinchPosition.current = { ...offset.current };
    pinchAnchor.current = { vertical: pdfViewportAnchor(pages, offset.current.y + focal.y), horizontalFraction: (offset.current.x + focal.x - PDF_PADDING) / displayWidth };
    startFocal.current = focal; setGestureStartFocal(focal);
  }
  function commitZoom(nextZoom: number, focal: Focal) {
    const next = Math.max(1, Math.min(4, nextZoom));
    const anchor = pinchAnchor.current ?? { vertical: pdfViewportAnchor(pages, offset.current.y + focal.y), horizontalFraction: (offset.current.x + focal.x - PDF_PADDING) / displayWidth };
    const nextWidth = baseWidth * next;
    const nextPages = pdfPageLayouts(info.data?.sizes ?? [], nextWidth);
    const totalHeight = nextPages.length ? nextPages[nextPages.length - 1].offset + nextPages[nextPages.length - 1].length + PDF_PADDING : 0;
    const y = Math.min(Math.max(0, totalHeight - viewport.height), pdfAnchorOffset(nextPages, anchor.vertical, focal.y));
    const x = Math.max(0, Math.min(nextWidth + 2 * PDF_PADDING - viewport.width, PDF_PADDING + anchor.horizontalFraction * nextWidth - focal.x));
    pendingScroll.current = { x, y, zoom: next, expected: { width: Math.max(viewport.width, nextWidth + 2 * PDF_PADDING), height: totalHeight } };
    setVisibleWindow(pdfVisibleWindow(nextPages, y, viewport.height));
    setZoom(next); gestureZoom.current = next; resetTransform(); pinchAnchor.current = null;
    rememberPosition(nextPages, y, x, nextWidth, next);
    // A two-finger pan can finish at the same zoom, without a layout update.
    if (next === zoom) applyPendingScroll();
  }
  function movePan(event: import("react-native").GestureResponderEvent) {
    if (zoom === 1 || swipeState.current.edge || swipeState.current.pinching || event.nativeEvent.touches.length !== 1) { panTouch.current = null; return; }
    const finger = event.nativeEvent.touches[0];
    const previous = panTouch.current;
    panTouch.current = { id: finger.identifier, x: finger.pageX, y: finger.pageY };
    if (!previous || previous.id !== finger.identifier || pendingScroll.current) return;
    const last = pages[pages.length - 1];
    const height = last ? last.offset + last.length + PDF_PADDING : 0;
    const x = Math.max(0, Math.min(contentWidth - viewport.width, offset.current.x - finger.pageX + previous.x));
    const y = Math.max(0, Math.min(height - viewport.height, offset.current.y - finger.pageY + previous.y));
    offset.current = { x, y };
    updateScrollWindow(y);
    rememberPosition(pages, y, x, displayWidth, zoom);
    horizontal.current?.scrollTo({ x, animated: false });
    list.current?.scrollToOffset({ offset: y, animated: false });
  }
  function updateScrollWindow(y: number) {
    const next = pdfVisibleWindow(pages, y, viewport.height);
    setVisibleWindow((previous) => previous.first === next.first && previous.last === next.last && previous.current === next.current ? previous : next);
  }

  function jumpTo(page: number) {
    const last = pages[pages.length - 1];
    const height = last.offset + last.length + PDF_PADDING;
    const y = clamp(pdfAnchorOffset(pages, { index: page - 1, fraction: 0 }, PDF_PADDING), height - viewport.height);
    const x = offset.current.x;
    pendingScroll.current = { x, y, zoom, expected: { width: contentWidth, height } };
    updateScrollWindow(y);
    rememberPosition(pages, y, x, displayWidth, zoom);
    setTool(null);
    applyPendingScroll();
  }
  const pinchWindow = pdfVisibleWindow(pages, Math.max(0, pinchPosition.current.y - viewport.height * zoom), viewport.height * zoom * 3);
  const page = visibleWindow.current + 1;
  const name = path.split(/[\\/]/).pop() ?? "document.pdf";
  function showText(pageNumber: number) {
    setTextPage(pageNumber);
    setTool("text");
  }
  async function saveOriginal() {
    const version = info.data?.version;
    if (!version || download.current) return;
    const controller = new AbortController();
    download.current = controller;
    setDownloading(true);
    try {
      const read = (offset: number) => readDownload({ path, workspaceId, version, offset });
      if (mobile) {
        if (await saveAndroidPdf(name, read, controller.signal) && !controller.signal.aborted) {
          toast.show(t.downloadSaved, { variant: "success" });
        }
      } else {
        await downloadPdf(name, read, controller.signal);
      }
    } catch (error) {
      if (!controller.signal.aborted) toast.error(errorText(error));
    } finally {
      download.current = null;
      if (!controller.signal.aborted) setDownloading(false);
    }
  }
  const toolbar = <View style={{ flexDirection: "row", alignItems: "center", gap: 4, padding: 8, backgroundColor: theme.colors.surface0 }}>
    <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground }}>
      {name}
    </Text>
    {info.data && <Text style={{ color: theme.colors.foregroundMuted }}>{page} / {info.data.pages}</Text>}
    <ToolButton icon="List" label={t.outline} theme={theme} disabled={!info.data} onPress={() => setTool("outline")} />
    <ToolButton icon="Type" label={t.pageText} theme={theme} disabled={!info.data} onPress={() => showText(page)} />
    <ToolButton icon="Download" label={downloading ? t.downloading : t.download} theme={theme}
      disabled={downloading || !info.data} onPress={() => void saveOriginal()} />
    <ToolButton icon="RefreshCw" label={t.reload} theme={theme} onPress={refresh} />
    {(mobile || onExit) && <ToolButton icon="X" label={t.close} theme={theme} onPress={close} />}
  </View>;
  const content = <View onLayout={(event) => resizeViewport(event.nativeEvent.layout)} {...(mobile ? pan.panHandlers : {})} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
    {info.isPending ? <View style={{ padding: 20 }}><ActivityIndicator color={theme.colors.accent} /></View>
      : !info.data ? <View style={{ padding: 16, gap: 8 }}><Text style={{ color: theme.colors.statusDanger }}>{errorText(info.error)}</Text><Button label={t.retry} onPress={refresh} theme={theme} /></View>
      : <PinchSurface onGestureActiveChange={(active) => { swipeState.current.pinching = active; setPinching(active); }} scale={gestureZoom.current} onGestureStart={beginZoom} onScaleChange={(scale, focal) => { gestureZoom.current = scale; gestureScale.setValue(scale / zoom); gestureX.setValue(focal.x - startFocal.current.x); gestureY.setValue(focal.y - startFocal.current.y); }} onGestureEnd={commitZoom} minScale={1} maxScale={4} style={{ flex: 1, overflow: "hidden" }}>
          <View style={{ flex: 1 }} onTouchStart={(event) => {
            if (event.nativeEvent.touches.length !== 1) { swipeState.current.multiTouch = true; swipeState.current.edge = 0; }
            const finger = event.nativeEvent.touches[0];
            panTouch.current = event.nativeEvent.touches.length === 1 ? { id: finger.identifier, x: finger.pageX, y: finger.pageY } : null;
          }} onTouchMove={mobile ? movePan : undefined} onTouchEnd={() => { panTouch.current = null; }} onTouchCancel={() => { panTouch.current = null; swipeState.current.edge = 0; }}>
            <View style={{ flex: 1, overflow: "hidden" }}>
              <ScrollView ref={horizontal} horizontal scrollEnabled={!mobile && !pinching && zoom > 1} nestedScrollEnabled directionalLockEnabled disableScrollViewPanResponder onContentSizeChange={(width) => { nativeHorizontalWidth.current = width; applyPendingScroll(); }} style={{ flex: 1, opacity: pinching ? 0 : 1 }} contentContainerStyle={{ width: contentWidth }} onScroll={(event) => {
                if (!mobile && !pendingScroll.current) {
                  offset.current.x = event.nativeEvent.contentOffset.x;
                  rememberPosition(pages, offset.current.y, offset.current.x, displayWidth, zoom);
                }
              }} scrollEventThrottle={16}>
                <FlatList scrollEnabled={!pinching && (!mobile || zoom === 1)} nestedScrollEnabled directionalLockEnabled disableScrollViewPanResponder ref={list} data={pages} keyExtractor={(item) => String(item.index)} style={{ width: contentWidth, height: viewport.height }} contentContainerStyle={{ paddingVertical: PDF_PADDING }} initialNumToRender={2} maxToRenderPerBatch={2} windowSize={5} removeClippedSubviews={false} getItemLayout={(_data, index) => ({ length: pages[index].length, offset: pages[index].offset, index })} onContentSizeChange={(width, height) => { nativeListSize.current = { width, height }; applyPendingScroll(); }} onScrollBeginDrag={() => { nativeScrollActive.current = true; }} onScroll={(event) => {
                  const accept = !pendingScroll.current && (!mobile || zoom === 1 && nativeScrollActive.current);
                  if (!accept) return;
                  const y = event.nativeEvent.contentOffset.y;
                  offset.current.y = y;
                  updateScrollWindow(y);
                  rememberPosition(pages, y, offset.current.x, displayWidth, zoom);
                }} scrollEventThrottle={32} renderItem={({ item }) => <View style={{ height: item.length, alignItems: "center", paddingBottom: PDF_PAGE_GAP }}>
                  <PdfRaster path={path} workspaceId={workspaceId} version={info.data.version}
                    page={item.index + 1} displayWidth={displayWidth} height={item.height}
                    enabled={item.index >= visibleWindow.first && item.index <= visibleWindow.last}
                    revision={revision} theme={theme} onLongPress={mobile ? () => {
                      if (!swipeState.current.pinching && !swipeState.current.multiTouch) showText(item.index + 1);
                    } : undefined} />
                </View>} />
              </ScrollView>
              {pinching && <Animated.View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, overflow: "visible", transformOrigin: [gestureStartFocal.x, gestureStartFocal.y, 0], transform: [{ translateX: gestureX }, { translateY: gestureY }, { scale: gestureScale }] }}>
                {pages.slice(pinchWindow.first, pinchWindow.last + 1).map((item) => <View key={item.index} style={{ position: "absolute", left: PDF_PADDING - pinchPosition.current.x, top: item.offset - pinchPosition.current.y, width: displayWidth, height: item.height }}><PdfRaster path={path} workspaceId={workspaceId} version={info.data.version} page={item.index + 1} displayWidth={displayWidth} height={item.height} enabled revision={revision} theme={theme} /></View>)}
              </Animated.View>}
            </View>
          </View>
        </PinchSurface>}
  </View>;
  function prepareRemount() {
    const last = pages[pages.length - 1];
    if (last && !pendingScroll.current) {
      pendingScroll.current = { ...offset.current, zoom, expected: { width: contentWidth, height: last.offset + last.length + PDF_PADDING } };
    }
    nativeListSize.current = { width: 0, height: 0 };
    nativeHorizontalWidth.current = 0;
  }
  const reopen = () => { prepareRemount(); setReaderOpen(true); refresh(); };
  const reader = <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
    {toolbar}
    {!!positionError && <Text accessibilityRole="alert" style={{ paddingHorizontal: 8, color: theme.colors.statusDanger }}>{positionError}</Text>}
    {info.isRefetchError && <Text accessibilityRole="alert" style={{ paddingHorizontal: 8, color: theme.colors.statusDanger }}>{errorText(info.error)}</Text>}
    <View style={{ flex: 1 }} accessibilityElementsHidden={!!tool} importantForAccessibility={tool ? "no-hide-descendants" : "auto"}>
      {content}
    </View>
    {tool && info.data && <View style={{ position: "absolute", inset: 0, backgroundColor: theme.colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 12 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foreground }}>{tool === "outline" ? t.outline : `${t.pageText} · ${textPage}`}</Text>
        <ToolButton icon="X" label={t.close} theme={theme} onPress={() => setTool(null)} />
      </View>
      {tool === "outline" ? <FlatList
        data={info.data.outline}
        keyExtractor={(_, index) => String(index)}
        ListEmptyComponent={<Text style={{ padding: 12, color: theme.colors.foregroundMuted }}>{t.noOutline}</Text>}
        renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => jumpTo(item.page)}
          style={{ padding: 12, paddingLeft: 12 + Math.min(item.depth, 6) * 14, flexDirection: "row", gap: 12 }}>
          <Text style={{ flex: 1, color: theme.colors.foreground }}>{item.title}</Text>
          <Text style={{ color: theme.colors.foregroundMuted }}>{item.page}</Text>
        </Pressable>}
      /> : <PageText key={textPage} path={path} workspaceId={workspaceId} version={info.data.version} page={textPage} theme={theme} />}
    </View>}
  </View>;
  if (!usesModal) return reader;
  // Native modal isolates the reader from Paseo's ancestor panel-swipe gestures.
  return <View ref={activity.view} collapsable={false} onLayout={activity.onLayout} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
    {!readerOpen && <View style={{ padding: 16 }}><Button label={t.openPdfReader} theme={theme} onPress={reopen} /></View>}
    <Modal visible={readerOpen && activity.active} animationType="none" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={close}>{reader}</Modal>
  </View>;
}

function ToolButton({ icon, label, theme, onPress, disabled = false }: {
  icon: "List" | "Type" | "RefreshCw" | "Download" | "X";
  label: string;
  theme: Theme;
  onPress(): void;
  disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} hitSlop={4}
    onPress={onPress} style={{ padding: 6, opacity: disabled ? 0.4 : 1 }}>
    <Icon name={icon} size={20} color={theme.colors.foreground} />
  </Pressable>;
}

function PageText({ path, workspaceId, version, page, theme }: {
  path: string;
  workspaceId: string;
  version: string;
  page: number;
  theme: Theme;
}) {
  const readText = useRpc(pdfTextRpc);
  const [status, setStatus] = useState("");
  const query = useQuery({
    queryKey: ["preview-pdf-text", workspaceId, path, version, page],
    queryFn: () => readText({ workspaceId, path, version, page }),
    retry: false,
    staleTime: Infinity,
  });
  if (query.isPending) return <ActivityIndicator color={theme.colors.accent} />;
  if (query.isError) return <View style={{ padding: 12, gap: 8 }}>
    <Text style={{ color: theme.colors.statusDanger }}>{errorText(query.error)}</Text>
    <Button label={t.retry} theme={theme} onPress={() => void query.refetch()} />
  </View>;
  const text = query.data.text;
  return <View style={{ flex: 1, paddingHorizontal: 12, gap: 8 }}>
    {text ? <>
      <Button label={t.copyPageText} theme={theme} onPress={() => {
        void copyText(text).then(() => setStatus(t.copied), () => setStatus(t.copyFailed));
      }} />
      {!!status && <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>{status}</Text>}
      <ScrollView><Text selectable style={{ color: theme.colors.foreground, fontSize: 16, lineHeight: 24 }}>{text}</Text></ScrollView>
    </> : <Text style={{ color: theme.colors.foregroundMuted }}>{t.noPageText}</Text>}
  </View>;
}
