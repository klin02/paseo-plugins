import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import ts from "typescript";
import * as gestures from "../shared/gestures.ts";
import { boundedPan, clampScale, focalPan, touchDistance } from "../shared/gestures.ts";

test("pinch distances support coincident touches without invalid scale", () => {
  assert.equal(touchDistance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
  assert.equal(touchDistance({ x: 2, y: 2 }, { x: 2, y: 2 }), 0);
  assert.equal(clampScale(Infinity), 1);
  assert.equal(clampScale(NaN), 1);
  assert.equal(clampScale(0.5), 1);
  assert.equal(clampScale(8), 4);
  assert.equal(clampScale(1.5), 1.5);
});

test("focal point stays on the same image location while pinching", () => {
  const pan = { x: -25, y: 30 };
  const focal = { x: 90, y: -40 };
  const next = focalPan(pan, focal, 1.5, 2.5);
  assert.ok(Math.abs((focal.x - next.x) / 2.5 - (focal.x - pan.x) / 1.5) < 1e-10);
  assert.ok(Math.abs((focal.y - next.y) / 2.5 - (focal.y - pan.y) / 1.5) < 1e-10);
  assert.ok(Math.abs(focalPan(next, focal, 2.5, 1.5).x - pan.x) < 1e-10);
  assert.ok(Math.abs(focalPan(next, focal, 2.5, 1.5).y - pan.y) < 1e-10);
});

test("panning is clamped to scaled image bounds and reset at fit", () => {
  const viewport = { width: 400, height: 600 };
  const image = { width: 400, height: 200 };
  assert.deepEqual(boundedPan({ x: 999, y: -999 }, image, viewport, 1), { x: 0, y: 0 });
  assert.deepEqual(boundedPan({ x: 999, y: -999 }, image, viewport, 2), { x: 200, y: 0 });
  assert.deepEqual(boundedPan({ x: -999, y: 999 }, image, viewport, 4), { x: -600, y: 100 });
  assert.deepEqual(boundedPan({ x: 20, y: 30 }, image, viewport, 4), { x: 20, y: 30 });
});

test("native pinch handlers leave scrolling alone and finish each gesture once", () => {
  const source = readFileSync(new URL("../client/zoom-surface.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const output: { PinchSurface?: (props: object) => { props: Record<string, any> } } = {};
  runInNewContext(code, { exports: output, require: (name: string) => {
    if (name === "react") return { useMemo: (create: () => unknown) => create(), useRef: (current: unknown) => ({ current }) };
    if (name === "react/jsx-runtime") return { jsx: (type: unknown, props: unknown) => ({ type, props }) };
    if (name === "react-native") return { View: "View", PanResponder: { create: (panHandlers: unknown) => ({ panHandlers }) } };
    if (name === "../shared/gestures") return gestures;
    throw new Error("Unexpected runtime dependency: " + name);
  } });
  const changes: { scale: number; previous: number; focal: { x: number; y: number } }[] = [];
  const endings: { scale: number; focal: { x: number; y: number } }[] = [];
  let starts = 0;
  const activity: boolean[] = [];
  const handlers = output.PinchSurface!({ children: null, scale: 1, onGestureActiveChange: (active: boolean) => activity.push(active), onGestureStart: () => starts++, onScaleChange: (scale: number, focal: { x: number; y: number }, previous: number) => changes.push({ scale, previous, focal }), onGestureEnd: (scale: number, focal: { x: number; y: number }) => endings.push({ scale, focal }) }).props;
  handlers.ref.current = { measureInWindow: (callback: (x: number, y: number) => void) => callback(10, 20) };
  handlers.onLayout();
  const event = (...points: [string, number, number][]) => ({ nativeEvent: { touches: points.map(([identifier, pageX, pageY]) => ({ identifier, pageX, pageY })) } });
  assert.equal(handlers.onStartShouldSetPanResponderCapture(event(["a", 20, 30])), false);
  assert.equal(handlers.onMoveShouldSetPanResponderCapture(event(["a", 20, 30])), false);
  assert.equal(handlers.onStartShouldSetPanResponderCapture(event(["a", 20, 30], ["b", 40, 30])), true);
  handlers.onPanResponderGrant(event(["a", 20, 30], ["b", 40, 30]));
  assert.equal(handlers.onPanResponderTerminationRequest(), false);
  handlers.onTouchMove(event(["a", 10, 30], ["b", 50, 30]));
  assert.equal(changes[0].scale, 2);
  assert.equal(changes[0].previous, 1);
  assert.equal(changes[0].focal.x, 20);
  assert.equal(changes[0].focal.y, 10);
  // A reordered native touches array preserves the tracked finger identities.
  handlers.onTouchMove(event(["b", 50, 30], ["a", 10, 30]));
  assert.equal(changes.at(-1)!.scale, 2);
  handlers.onPanResponderEnd(event(["a", 10, 30]));
  handlers.onPanResponderRelease();
  assert.equal(endings.length, 1);
  assert.equal(endings[0].scale, 2);
  assert.equal(handlers.onPanResponderTerminationRequest(), true);
  // Coincident fingers establish a new baseline before calculating a ratio.
  handlers.onPanResponderGrant(event(["a", 20, 30], ["b", 20, 30]));
  handlers.onTouchMove(event(["a", 20, 30], ["b", 40, 30]));
  handlers.onTouchMove(event(["a", 20, 30], ["b", 60, 30]));
  assert.equal(changes.at(-1)!.scale, 2);
  handlers.onPanResponderTerminate();
  handlers.onPanResponderRelease();
  assert.equal(starts, 2);
  assert.equal(endings.length, 2);
  // Raw touch bubbling works even when a child refuses JS responder transfer.
  handlers.onTouchStart(event(["a", 20, 30], ["b", 40, 30]));
  handlers.onTouchMove(event(["a", 20, 30], ["b", 80, 30]));
  assert.equal(changes.at(-1)!.scale, 3);
  handlers.onTouchCancel();
  handlers.onTouchEnd(event());
  assert.equal(endings.length, 3);
  assert.deepEqual(activity, [true, false, true, false, true, false]);
  // Rejected transfer must not leave a stale anchor for a subsequent grant.
  handlers.onPanResponderGrant(event(["a", 20, 30], ["b", 40, 30]));
  handlers.onPanResponderReject();
  assert.equal(handlers.onMoveShouldSetPanResponderCapture(event(["a", 20, 30], ["b", 40, 30])), false);
  handlers.onPanResponderRelease();
  assert.equal(endings.length, 4);
  assert.equal(handlers.onPanResponderTerminationRequest(), true);
  handlers.onPanResponderGrant(event(["a", 120, 230], ["b", 160, 230]));
  handlers.onTouchMove(event(["a", 100, 230], ["b", 180, 230]));
  assert.equal(changes.at(-1)!.scale, 2);
  assert.equal(changes.at(-1)!.focal.x, 130);
  assert.equal(changes.at(-1)!.focal.y, 210);
  handlers.onPanResponderReject();
  assert.equal(handlers.onMoveShouldSetPanResponderCapture(event(["a", 100, 230], ["b", 180, 230])), false);
  handlers.onPanResponderTerminate();
  assert.equal(endings.length, 5);
  // A continuing raw touch stream establishes a fresh gesture after rejection.
  handlers.onTouchMove(event(["a", 200, 330], ["b", 240, 330]));
  handlers.onTouchMove(event(["a", 180, 330], ["b", 260, 330]));
  assert.equal(changes.at(-1)!.scale, 2);
  assert.equal(changes.at(-1)!.focal.x, 210);
  assert.equal(changes.at(-1)!.focal.y, 310);
  handlers.onTouchEnd(event());
  handlers.onPanResponderRelease();
  assert.equal(endings.length, 6);
  assert.equal(starts, 6);
  assert.deepEqual(activity.slice(-6), [true, false, true, false, true, false]);
  assert.equal(handlers.onMoveShouldSetPanResponderCapture(event(["a", 20, 30], ["b", 40, 30])), true);
});

test("image popup closes through Android back and requests resolution after pinch only", () => {
  const source = readFileSync(new URL("../client/image-viewer.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  type Element = { type: string; props: Record<string, any> };
  const output: { ImageViewer?: (props: object) => Element } = {};
  const resolutions: number[] = [];
  let closed = 0;
  let retries = 0;
  const createElement = (type: string, props: object) => ({ type, props });
  runInNewContext(code, { exports: output, require: (name: string) => {
    if (name === "react") return { useMemo: (create: () => unknown) => create(), useEffect: () => {}, useRef: (current: unknown) => ({ current }), useState: (initial: unknown) => [initial, () => {}] };
    if (name === "react/jsx-runtime") return { jsx: createElement, jsxs: createElement };
    if (name === "react-native") return { Image: "Image", Modal: "Modal", Pressable: "Pressable", Text: "Text", View: "View", PanResponder: { create: (panHandlers: unknown) => ({ panHandlers }) } };
    if (name === "../shared/gestures") return gestures;
    if (name === "./zoom-surface") return { PinchSurface: "PinchSurface" };
    throw new Error("Unexpected runtime dependency: " + name);
  } });
  const tree = output.ImageViewer!({ value: { uri: "https://example.test/rendered.svg.png", width: 1200, height: 800 }, theme: { colors: {} }, alt: "SVG diagram", error: "High-resolution request failed", onRetry: () => retries++, onClose: () => closed++, onRequestResolution: (scale: number) => resolutions.push(scale) });
  assert.equal(tree.type, "Modal");
  assert.equal(tree.props.visible, true);
  tree.props.onRequestClose();
  assert.equal(closed, 1);
  const find = (element: Element, type: string, label?: string): Element | undefined => {
    if (element.type === type && (!label || element.props.accessibilityLabel === label)) return element;
    const children = element.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child && typeof child === "object") { const found = find(child, type, label); if (found) return found; }
    }
  };
  const surface = find(tree, "PinchSurface")!;
  surface.props.onGestureStart({ x: 1, y: 1 });
  surface.props.onScaleChange(2, { x: 1, y: 1 }, 1);
  surface.props.onScaleChange(3, { x: 1, y: 1 }, 2);
  assert.equal(resolutions.length, 0);
  surface.props.onGestureEnd(3);
  assert.deepEqual(resolutions, [3]);
  assert.equal(find(surface, "Image")!.props.source.uri, "https://example.test/rendered.svg.png");
  find(tree, "Pressable", "Retry high-resolution image")!.props.onPress();
  assert.equal(retries, 1);
});
