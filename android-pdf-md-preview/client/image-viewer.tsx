import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Modal, PanResponder, Pressable, Text, View } from "react-native";
import type { GestureResponderEvent } from "react-native";
import { boundedPan, focalPan } from "../shared/gestures";
import type { Point } from "../shared/gestures";
import { PinchSurface } from "./zoom-surface";

type Props = {
  value: { uri: string; width: number; height: number };
  theme: PluginHostProps["theme"];
  alt: string;
  onClose(): void;
  onRequestResolution?(scale: number): void;
  error?: string;
  onRetry?(): void;
};

export function ImageViewer({ value, theme, alt, onClose, onRequestResolution, error, onRetry }: Props) {
  const [viewport, setViewport] = useState({ width: 1, height: 1 });
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });
  const [failed, setFailed] = useState(false);
  const fit = Math.min(viewport.width / value.width, viewport.height / value.height);
  const image = { width: value.width * fit, height: value.height * fit };
  const current = useRef({ transform, viewport, image });
  current.current = { transform, viewport, image };
  const viewportView = useRef<View>(null);
  const origin = useRef({ x: 0, y: 0 });
  const touch = useRef<{ id: string; start: Point; previous: Point; moved: boolean; blank: boolean; started: number } | null>(null);
  const suppressTap = useRef(false);
  const lastFocal = useRef<Point | null>(null);
  useEffect(() => setFailed(false), [value.uri]);
  const isBlank = (point: Point) => {
    const state = current.current;
    const center = { x: state.viewport.width / 2 + state.transform.x, y: state.viewport.height / 2 + state.transform.y };
    return Math.abs(point.x - center.x) > state.image.width * state.transform.scale / 2 ||
      Math.abs(point.y - center.y) > state.image.height * state.transform.scale / 2;
  };
  const localPoint = (event: GestureResponderEvent) => {
    const finger = event.nativeEvent.touches[0] ?? event.nativeEvent.changedTouches[0];
    return finger && { id: finger.identifier, x: finger.pageX - origin.current.x, y: finger.pageY - origin.current.y };
  };
  const beginTouch = (event: GestureResponderEvent) => {
    if (event.nativeEvent.touches.length !== 1) { suppressTap.current = true; touch.current = null; return; }
    const point = localPoint(event);
    if (!point) return;
    if (!touch.current) touch.current = { id: point.id, start: point, previous: point, moved: false, blank: isBlank(point), started: Date.now() };
  };
  const moveTouch = (event: GestureResponderEvent) => {
    if (event.nativeEvent.touches.length !== 1) { suppressTap.current = true; touch.current = null; return; }
    const point = localPoint(event);
    if (!point) return;
    const previous = touch.current;
    // A finger left after a pinch starts a fresh drag, without the pinch's delta.
    if (!previous || previous.id !== point.id) {
      suppressTap.current = true;
      touch.current = { id: point.id, start: point, previous: point, moved: false, blank: false, started: Date.now() };
      return;
    }
    if (!previous.moved && Math.hypot(point.x - previous.start.x, point.y - previous.start.y) <= 5) return;
    previous.moved = true;
    suppressTap.current = true;
    const state = current.current;
    const pan = boundedPan({ x: state.transform.x + point.x - previous.previous.x, y: state.transform.y + point.y - previous.previous.y }, state.image, state.viewport, state.transform.scale);
    previous.previous = point;
    const next = { ...state.transform, ...pan };
    current.current = { ...state, transform: next };
    setTransform(next);
  };
  const finishTouch = (event: GestureResponderEvent) => {
    if (event.nativeEvent.touches.length) { suppressTap.current = true; touch.current = null; return; }
    const previous = touch.current;
    const point = localPoint(event);
    const close = previous && point && previous.id === point.id && !suppressTap.current && !previous.moved && previous.blank &&
      Math.hypot(point.x - previous.start.x, point.y - previous.start.y) <= 5 && Date.now() - previous.started < 500 && isBlank(point);
    touch.current = null;
    suppressTap.current = false;
    if (close) onClose();
  };
  const panResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (event, gesture) => event.nativeEvent.touches.length === 1 && current.current.transform.scale > 1 && Math.hypot(gesture.dx, gesture.dy) > 5,
    // Raw touch bubbling keeps dragging active after a child pinch owns the responder.
    onPanResponderTerminationRequest: () => true,
    onShouldBlockNativeResponder: () => true,
  }), []);
  const reset = () => {
    const next = { scale: 1, x: 0, y: 0 };
    current.current = { ...current.current, transform: next };
    setTransform(next);
  };
  return <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={onClose} supportedOrientations={["portrait", "landscape"]}>
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ padding: 12, flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close image preview" onPress={onClose} style={{ padding: 10, backgroundColor: theme.colors.surface2, borderRadius: 6 }}><Text style={{ color: theme.colors.foreground }}>Close</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Reset image zoom" onPress={reset} style={{ padding: 10, backgroundColor: theme.colors.surface2, borderRadius: 6 }}><Text style={{ color: theme.colors.foreground }}>Reset</Text></Pressable>
        <Text style={{ color: theme.colors.foregroundMuted }}>{Math.round(transform.scale * 100)}%</Text>
      </View>
      {!!error && <View style={{ paddingHorizontal: 12, paddingBottom: 8, gap: 6 }}>
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{error}</Text>
        {onRetry && <Pressable accessibilityRole="button" accessibilityLabel="Retry high-resolution image" onPress={onRetry} style={{ alignSelf: "flex-start", padding: 10, backgroundColor: theme.colors.surface2, borderRadius: 6 }}><Text style={{ color: theme.colors.foreground }}>Retry</Text></Pressable>}
      </View>}
      <View ref={viewportView} style={{ flex: 1, overflow: "hidden" }} onTouchStart={(event) => {
        if (event.nativeEvent.touches.length === 1 && !touch.current) suppressTap.current = false;
        beginTouch(event);
      }} onTouchMove={moveTouch} onTouchEnd={finishTouch} onTouchCancel={() => { touch.current = null; suppressTap.current = true; }} onLayout={(event) => {
        viewportView.current?.measureInWindow((x, y) => { origin.current = { x, y }; });
        const layout = event.nativeEvent.layout;
        const size = { width: Math.max(1, layout.width), height: Math.max(1, layout.height) };
        setViewport(size);
        setTransform((previous) => {
          const fit = Math.min(size.width / value.width, size.height / value.height);
          const image = { width: value.width * fit, height: value.height * fit };
          const next = { ...previous, ...boundedPan(previous, image, size, previous.scale) };
          current.current = { transform: next, viewport: size, image };
          return next;
        });
      }} {...panResponder.panHandlers}>
        <PinchSurface scale={transform.scale} style={{ flex: 1, justifyContent: "center", alignItems: "center" }} onGestureStart={(focal) => { suppressTap.current = true; touch.current = null; lastFocal.current = focal; }} onScaleChange={(scale, focal, previousScale) => {
          const state = current.current;
          const previousFocal = lastFocal.current ?? focal;
          const moved = { x: state.transform.x + focal.x - previousFocal.x, y: state.transform.y + focal.y - previousFocal.y };
          const pan = focalPan(moved, { x: focal.x - state.viewport.width / 2, y: focal.y - state.viewport.height / 2 }, previousScale, scale);
          const next = { scale, ...boundedPan(pan, state.image, state.viewport, scale) };
          lastFocal.current = focal;
          current.current = { ...state, transform: next };
          setTransform(next);
        }} onGestureEnd={(scale) => { suppressTap.current = true; touch.current = null; lastFocal.current = null; onRequestResolution?.(scale); }}>
          {failed ? <Text style={{ color: theme.colors.statusDanger, padding: 16 }}>The client could not display this image.</Text> : <Image source={{ uri: value.uri }} accessibilityLabel={alt || "Image preview"} resizeMode="contain" resizeMethod="scale" onError={() => setFailed(true)} style={{ width: image.width, height: image.height, transform: [{ translateX: transform.x }, { translateY: transform.y }, { scale: transform.scale }] }} />}
        </PinchSurface>
      </View>
      {!!alt && <Text style={{ padding: 12, color: theme.colors.foregroundMuted }}>{alt}</Text>}
    </View>
  </Modal>;
}
