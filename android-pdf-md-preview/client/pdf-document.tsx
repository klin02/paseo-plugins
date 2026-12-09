import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { FlatList } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ActivityIndicator, Animated, Image, Modal, PanResponder, PixelRatio, Pressable, ScrollView, Text, View } from "react-native";
import type { FlatList as NativeFlatList } from "react-native";
import { pdfInfo, pdfPage } from "../shared/preview";
import { renderPixelWidth } from "../shared/resolution";
import { PDF_PADDING, PDF_PAGE_GAP, pdfAnchorOffset, pdfPageLayouts, pdfReflowViewport, pdfScrollGeometryReady, pdfViewportAnchor, pdfVisibleWindow, type PdfAnchor, type PdfContentSize, type PdfPageLayout } from "../shared/pdf-layout";
import { PinchSurface } from "./zoom-surface";
import { usePanelActivity } from "./panel-activity";

type Theme = PluginHostProps["theme"];
type Focal = { x: number; y: number };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function Button({ label, onPress, theme, disabled = false }: { label: string; onPress(): void; theme: Theme; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={{ padding: 9, borderRadius: 6, backgroundColor: theme.colors.surface2, opacity: disabled ? 0.4 : 1 }}><Text style={{ color: theme.colors.foreground }}>{label}</Text></Pressable>;
}

function PdfRaster({ path, workspaceId, version, page, displayWidth, height, enabled, revision, theme }: { path: string; workspaceId: string; version: string; page: number; displayWidth: number; height: number; enabled: boolean; revision: number; theme: Theme }) {
  const getPage = useRpc(pdfPage);
  const pixelWidth = renderPixelWidth(displayWidth, PixelRatio.get());
  const query = useQuery({ queryKey: ["preview-pdf-page", workspaceId, path, version, page, pixelWidth, revision], queryFn: () => getPage({ workspaceId, path, page, width: pixelWidth, version }), enabled, retry: false, staleTime: 60_000, gcTime: 30_000, placeholderData: (previous) => previous });
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [query.data?.uri]);
  const failed = query.isError || imageFailed;
  return <View style={{ width: displayWidth, height, backgroundColor: "#ffffff", alignItems: "center", justifyContent: "center" }}>
    {query.data && !imageFailed && <Image source={{ uri: query.data.uri }} accessibilityLabel={"PDF page " + page} resizeMode="contain" resizeMethod="scale" onError={() => setImageFailed(true)} style={{ width: displayWidth, height }} />}
    {failed ? <View style={{ position: "absolute", bottom: 12, padding: 12, gap: 8, maxWidth: Math.min(displayWidth, 360), backgroundColor: theme.colors.surface0, borderRadius: 6 }}><Text style={{ color: theme.colors.statusDanger }}>{imageFailed ? "The client could not display this page." : errorText(query.error)}</Text><Button label={"Retry page " + page} theme={theme} onPress={() => { setImageFailed(false); void query.refetch(); }} /></View>
      : !query.data && (enabled ? <ActivityIndicator color={theme.colors.accent} /> : <Text style={{ color: "#777777" }}>Page {page}</Text>)}
  </View>;
}

export function PdfDocument({ path, workspaceId, theme, layout, onExit, activityView, refreshRevision = 0 }: { path: string; workspaceId: string; theme: Theme; layout: PluginHostProps["layout"]; onExit?(): void; activityView?: RefObject<View | null>; refreshRevision?: number }) {
  const getInfo = useRpc(pdfInfo);
  const info = useQuery({ queryKey: ["preview-pdf-info", workspaceId, path], queryFn: () => getInfo({ workspaceId, path }), retry: false, refetchOnMount: "always" });
  const [viewport, setViewport] = useState({ width: 640, height: 800 });
  const [zoom, setZoom] = useState(1);
  const gestureZoom = useRef(1);
  const gestureScale = useRef(new Animated.Value(1)).current;
  const gestureX = useRef(new Animated.Value(0)).current;
  const gestureY = useRef(new Animated.Value(0)).current;
  const startFocal = useRef<Focal>({ x: 0, y: 0 });
  const [gestureStartFocal, setGestureStartFocal] = useState<Focal>({ x: 0, y: 0 });
  const [readerOpen, setReaderOpen] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = () => { setRevision((value) => value + 1); void info.refetch(); };
  const activity = usePanelActivity(layout.platform, () => { resumeReader(true); refresh(); }, suspendReader, activityView);
  const lastRevision = useRef(refreshRevision);
  useEffect(() => {
    if (lastRevision.current === refreshRevision) return;
    lastRevision.current = refreshRevision;
    resumeReader(!readerOpen); refresh();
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
  const baseWidth = Math.max(1, viewport.width - 2 * PDF_PADDING);
  const displayWidth = baseWidth * zoom;
  const pages = useMemo(() => pdfPageLayouts(info.data?.sizes ?? [], displayWidth), [info.data?.sizes, displayWidth]);
  const previousDocumentSizes = useRef(info.data?.sizes);
  const contentWidth = Math.max(viewport.width, displayWidth + 2 * PDF_PADDING);
  const mobile = layout.platform !== "web";
  const resetTransform = () => { gestureScale.setValue(1); gestureX.setValue(0); gestureY.setValue(0); };
  function suspendReader() {
    setPinching(false); swipeState.current.edge = 0; swipeState.current.pinching = false; panTouch.current = null; pinchAnchor.current = null;
    gestureZoom.current = zoom; resetTransform();
  }
  const swipeState = useRef({ zoom, pinching, multiTouch: false, edge: 0, width: viewport.width, close: () => {} });
  const close = () => { setReaderOpen(false); onExit?.(); };
  swipeState.current.zoom = zoom;
  swipeState.current.pinching = pinching;
  swipeState.current.width = viewport.width;
  swipeState.current.close = close;
  const backSwipe = useMemo(() => {
    const beginTouch = (event: import("react-native").GestureResponderEvent) => {
      const state = swipeState.current;
      if (event.nativeEvent.touches.length !== 1) { state.multiTouch = true; state.edge = 0; return; }
      const finger = event.nativeEvent.touches[0];
      state.multiTouch = false;
      state.edge = finger.pageX <= 24 ? 1 : finger.pageX >= state.width - 24 ? -1 : 0;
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
  }, []);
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
    setZoom(1); gestureZoom.current = 1; resetTransform(); setReaderOpen(true); setVisibleWindow({ first: 0, last: 1, current: 0 });
    offset.current = { x: 0, y: 0 }; pinchAnchor.current = null;
    pendingScroll.current = null;
    list.current?.scrollToOffset({ offset: 0, animated: false });
    horizontal.current?.scrollTo({ x: 0, animated: false });
  }, [path, workspaceId]);
  useEffect(() => {
    // Same-size pans can use current native geometry; resizes await both acknowledgements.
    const oldSizes = previousDocumentSizes.current;
    if (info.data?.sizes && oldSizes !== info.data.sizes) {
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
  }, [zoom, pages, viewport.height]);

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
    horizontal.current?.scrollTo({ x, animated: false });
    list.current?.scrollToOffset({ offset: y, animated: false });
  }
  const pinchWindow = pdfVisibleWindow(pages, Math.max(0, pinchPosition.current.y - viewport.height * zoom), viewport.height * zoom * 3);
  const content = <View onLayout={(event) => resizeViewport(event.nativeEvent.layout)} {...(mobile ? backSwipe.panHandlers : {})} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
    {info.isPending ? <View style={{ padding: 20 }}><ActivityIndicator color={theme.colors.accent} /></View>
      : info.isError ? <View style={{ padding: 16, gap: 8 }}><Text style={{ color: theme.colors.statusDanger }}>{errorText(info.error)}</Text><Button label="Retry" onPress={() => void info.refetch()} theme={theme} /></View>
      : <PinchSurface onGestureActiveChange={(active) => { swipeState.current.pinching = active; setPinching(active); }} scale={gestureZoom.current} onGestureStart={beginZoom} onScaleChange={(scale, focal) => { gestureZoom.current = scale; gestureScale.setValue(scale / zoom); gestureX.setValue(focal.x - startFocal.current.x); gestureY.setValue(focal.y - startFocal.current.y); }} onGestureEnd={commitZoom} minScale={1} maxScale={4} style={{ flex: 1, overflow: "hidden" }}>
          <View style={{ flex: 1 }} onTouchStart={(event) => {
            if (event.nativeEvent.touches.length !== 1) { swipeState.current.multiTouch = true; swipeState.current.edge = 0; }
            const finger = event.nativeEvent.touches[0];
            panTouch.current = event.nativeEvent.touches.length === 1 ? { id: finger.identifier, x: finger.pageX, y: finger.pageY } : null;
          }} onTouchMove={mobile ? movePan : undefined} onTouchEnd={() => { panTouch.current = null; }} onTouchCancel={() => { panTouch.current = null; swipeState.current.edge = 0; }}>
            <View style={{ flex: 1, overflow: "hidden" }}>
              <ScrollView ref={horizontal} horizontal scrollEnabled={!mobile && !pinching && zoom > 1} nestedScrollEnabled directionalLockEnabled disableScrollViewPanResponder onContentSizeChange={(width) => { nativeHorizontalWidth.current = width; applyPendingScroll(); }} style={{ flex: 1, opacity: pinching ? 0 : 1 }} contentContainerStyle={{ width: contentWidth }} onScroll={(event) => { if (!mobile) offset.current.x = event.nativeEvent.contentOffset.x; }} scrollEventThrottle={16}>
                <FlatList scrollEnabled={!pinching && (!mobile || zoom === 1)} nestedScrollEnabled directionalLockEnabled disableScrollViewPanResponder ref={list} data={pages} keyExtractor={(item) => String(item.index)} style={{ width: contentWidth, height: viewport.height }} contentContainerStyle={{ paddingVertical: PDF_PADDING }} initialNumToRender={2} maxToRenderPerBatch={2} windowSize={5} removeClippedSubviews={false} getItemLayout={(_data, index) => ({ length: pages[index].length, offset: pages[index].offset, index })} onContentSizeChange={(width, height) => { nativeListSize.current = { width, height }; applyPendingScroll(); }} onScrollBeginDrag={() => { nativeScrollActive.current = true; }} onScroll={(event) => {
                  const accept = !mobile || zoom === 1 && nativeScrollActive.current;
                  const y = accept ? event.nativeEvent.contentOffset.y : offset.current.y; if (accept) offset.current.y = y;
                  const next = pdfVisibleWindow(pages, y, viewport.height);
                  setVisibleWindow((previous) => previous.first === next.first && previous.last === next.last && previous.current === next.current ? previous : next);
                }} scrollEventThrottle={32} renderItem={({ item }) => <View style={{ height: item.length, alignItems: "center", paddingBottom: PDF_PAGE_GAP }}><PdfRaster path={path} workspaceId={workspaceId} version={info.data.version} page={item.index + 1} displayWidth={displayWidth} height={item.height} enabled={item.index >= visibleWindow.first && item.index <= visibleWindow.last} revision={revision} theme={theme} /></View>} />
              </ScrollView>
              {pinching && <Animated.View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, overflow: "visible", transformOrigin: [gestureStartFocal.x, gestureStartFocal.y, 0], transform: [{ translateX: gestureX }, { translateY: gestureY }, { scale: gestureScale }] }}>
                {pages.slice(pinchWindow.first, pinchWindow.last + 1).map((item) => <View key={item.index} style={{ position: "absolute", left: PDF_PADDING - pinchPosition.current.x, top: item.offset - pinchPosition.current.y, width: displayWidth, height: item.height }}><PdfRaster path={path} workspaceId={workspaceId} version={info.data.version} page={item.index + 1} displayWidth={displayWidth} height={item.height} enabled revision={revision} theme={theme} /></View>)}
              </Animated.View>}
            </View>
          </View>
        </PinchSurface>}
  </View>;
  function resumeReader(remount: boolean) {
    if (layout.platform === "web" || !remount) { setReaderOpen(true); return; }
    const last = pages[pages.length - 1];
    pendingScroll.current = { ...offset.current, zoom, expected: { width: contentWidth, height: last ? last.offset + last.length + PDF_PADDING : 2 * PDF_PADDING } };
    nativeListSize.current = { width: 0, height: 0 }; nativeHorizontalWidth.current = 0; setReaderOpen(true);
  }
  const reopen = () => { resumeReader(true); refresh(); };
  if (!mobile) return <View ref={activityView ? undefined : activity.view} collapsable={false} onLayout={activityView ? undefined : activity.onLayout} style={{ flex: 1 }}>{content}</View>;
  // Native modal isolates the reader from Paseo's ancestor panel-swipe gestures.
  return <View ref={activityView ? undefined : activity.view} collapsable={false} onLayout={activityView ? undefined : activity.onLayout} style={onExit ? { width: 0, height: 0 } : { flex: 1, padding: 0, backgroundColor: theme.colors.surface0 }}>
    {!onExit && (!readerOpen || !activity.active) && <View style={{ padding: 16, gap: 12 }}><Text style={{ color: theme.colors.foregroundMuted }}>Swipe inward from either screen edge to exit. Older file tabs can be closed from the workspace menu.</Text><Button label="Open PDF reader" theme={theme} onPress={reopen} /></View>}
    <Modal visible={readerOpen && activity.active} animationType="none" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={close}>{content}</Modal>
  </View>;
}
