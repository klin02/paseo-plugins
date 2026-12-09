import { useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { PanResponder, View } from "react-native";
import type { GestureResponderEvent, StyleProp, ViewStyle } from "react-native";
import { clampScale, touchDistance } from "../shared/gestures";
import type { Point } from "../shared/gestures";

type Props = {
  children: ReactNode;
  scale: number;
  onScaleChange(scale: number, focal: Point, previousScale: number): void;
  onGestureStart?(focal: Point): void;
  onGestureEnd?(scale: number, focal: Point): void;
  onGestureActiveChange?(active: boolean): void;
  minScale?: number;
  maxScale?: number;
  style?: StyleProp<ViewStyle>;
};

/** Own only two-finger gestures, leaving normal document scrolling native. */
export function PinchSurface(props: Props) {
  const latest = useRef(props);
  latest.current = props;
  const view = useRef<View>(null);
  const origin = useRef({ x: 0, y: 0 });
  const gesture = useRef<{ ids: string[]; distance: number; scale: number; current: number; focal: Point } | null>(null);
  const measure = () => view.current?.measureInWindow((x, y) => { origin.current = { x, y }; });
  const responder = useMemo(() => {
    let transferRejected = false;
    const pair = (event: GestureResponderEvent) => {
      const touches = event.nativeEvent.touches;
      if (touches.length < 2) return null;
      const previous = gesture.current;
      const a = touches.find((touch) => touch.identifier === previous?.ids[0]) ?? touches[0];
      const b = touches.find((touch) => touch.identifier === previous?.ids[1] && touch.identifier !== a.identifier) ?? touches.find((touch) => touch.identifier !== a.identifier)!;
      const focal = { x: (a.pageX + b.pageX) / 2 - origin.current.x, y: (a.pageY + b.pageY) / 2 - origin.current.y };
      return { ids: [a.identifier, b.identifier], distance: touchDistance({ x: a.pageX, y: a.pageY }, { x: b.pageX, y: b.pageY }), focal };
    };
    const begin = (event: GestureResponderEvent) => {
      const next = pair(event);
      if (!next) return;
      const scale = gesture.current?.current ?? latest.current.scale;
      const starting = !gesture.current;
      gesture.current = { ...next, scale, current: scale };
      if (starting) {
        latest.current.onGestureActiveChange?.(true);
        latest.current.onGestureStart?.(next.focal);
      }
    };
    const finish = () => {
      const previous = gesture.current;
      gesture.current = null;
      if (previous) {
        latest.current.onGestureEnd?.(previous.current, previous.focal);
        latest.current.onGestureActiveChange?.(false);
      }
    };
    const move = (event: GestureResponderEvent) => {
      const next = pair(event);
      if (!next) return;
      const previous = gesture.current;
      if (!previous || previous.distance <= 0 || next.ids.some((id, index) => id !== previous.ids[index])) { begin(event); return; }
      const scale = clampScale(previous.scale * next.distance / previous.distance, latest.current.minScale ?? 1, latest.current.maxScale ?? 4);
      gesture.current = { ...previous, current: scale, focal: next.focal };
      latest.current.onScaleChange(scale, next.focal, previous.current);
    };
    const responder = PanResponder.create({
      onStartShouldSetPanResponderCapture: (event) => !transferRejected && event.nativeEvent.touches.length >= 2,
      onMoveShouldSetPanResponderCapture: (event) => !transferRejected && event.nativeEvent.touches.length >= 2,
      onPanResponderGrant: (event) => { transferRejected = false; measure(); if (!gesture.current) begin(event); },
      onPanResponderEnd: (event) => { if (event.nativeEvent.touches.length < 2) { transferRejected = false; finish(); } },
      onPanResponderRelease: finish,
      onPanResponderReject: () => { transferRejected = true; finish(); },
      onPanResponderTerminate: () => { transferRejected = false; finish(); },
      onPanResponderTerminationRequest: () => !gesture.current,
      onShouldBlockNativeResponder: () => true,
    });
    return { ...responder.panHandlers,
      // Touch bubbling also runs when a JS ScrollView refuses responder transfer.
      // Android native drag cancellation still requires lifting before a pinch.
      onTouchStart: (event: GestureResponderEvent) => { if (!gesture.current) { measure(); begin(event); } },
      onTouchMove: move,
      onTouchEnd: (event: GestureResponderEvent) => { if (event.nativeEvent.touches.length < 2) { transferRejected = false; finish(); } },
      onTouchCancel: () => { transferRejected = false; finish(); },
    };
  }, []);
  return <View ref={view} onLayout={measure} style={props.style} {...responder}>{props.children}</View>;
}
