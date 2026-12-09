import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import ts from "typescript";
import * as gestures from "../shared/gestures.ts";

type Element = { type: string; props: Record<string, any> };
function viewer() {
  const source = readFileSync(new URL("../client/image-viewer.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const output: { ImageViewer?: (props: object) => Element } = {};
  const hooks: any[] = [];
  let cursor = 0;
  let closed = 0;
  const resolutions: number[] = [];
  const createElement = (type: string, props: object) => ({ type, props });
  runInNewContext(code, { exports: output, require: (name: string) => {
    if (name === "react") return {
      useMemo: (create: () => unknown) => { const i = cursor++; return hooks[i] ??= create(); },
      useEffect: () => { cursor++; },
      useRef: (current: unknown) => { const i = cursor++; return hooks[i] ??= { current }; },
      useState: (initial: unknown) => { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], (next: any) => { hooks[i] = typeof next === "function" ? next(hooks[i]) : next; }]; },
    };
    if (name === "react/jsx-runtime") return { jsx: createElement, jsxs: createElement };
    if (name === "react-native") return { Image: "Image", Modal: "Modal", Pressable: "Pressable", Text: "Text", View: "View", PanResponder: { create: (panHandlers: unknown) => ({ panHandlers }) } };
    if (name === "../shared/gestures") return gestures;
    if (name === "./zoom-surface") return { PinchSurface: "PinchSurface" };
    throw new Error("Unexpected runtime dependency: " + name);
  } });
  let tree: Element;
  const render = () => { cursor = 0; tree = output.ImageViewer!({ value: { uri: "rendered-svg.png", width: 400, height: 200 }, theme: { colors: {} }, alt: "Diagram", onClose: () => closed++, onRequestResolution: (scale: number) => resolutions.push(scale) }); };
  const find = (predicate: (element: Element) => boolean, element = tree): Element => {
    if (predicate(element)) return element;
    const children = element.props.children;
    for (const child of Array.isArray(children) ? children : [children]) if (child && typeof child === "object") {
      try { return find(predicate, child); } catch {}
    }
    throw new Error("Missing element");
  };
  render();
  const viewport = () => find((element) => !!element.props.onTouchMove).props;
  viewport().ref.current = { measureInWindow: (callback: (x: number, y: number) => void) => callback(10, 30) };
  viewport().onLayout({ nativeEvent: { layout: { width: 400, height: 600 } } });
  render();
  return { render, viewport, surface: () => find((element) => element.type === "PinchSurface").props, transform: () => find((element) => element.type === "Image").props.style.transform, closed: () => closed, resolutions };
}
const finger = (id: string, x: number, y: number) => ({ identifier: id, pageX: x + 10, pageY: y + 30 });
const event = (touches: ReturnType<typeof finger>[], changedTouches = touches) => ({ nativeEvent: { touches, changedTouches } });

test("image tap dismissal respects actual image bounds and ignores drags and cancellation", () => {
  const view = viewer();
  const tap = (x: number, y: number) => { const touch = finger("a", x, y); view.viewport().onTouchStart(event([touch])); view.viewport().onTouchEnd(event([], [touch])); };
  tap(200, 300);
  assert.equal(view.closed(), 0, "the fitted image stays open");
  tap(200, 30);
  assert.equal(view.closed(), 1, "empty viewport dismisses");
  view.viewport().onTouchStart(event([finger("a", 200, 30)]));
  view.viewport().onTouchMove(event([finger("a", 220, 30)]));
  view.viewport().onTouchEnd(event([], [finger("a", 220, 30)]));
  assert.equal(view.closed(), 1, "dragging blank space is not a tap");
  view.viewport().onTouchStart(event([finger("a", 200, 30)]));
  view.viewport().onTouchCancel();
  view.viewport().onTouchEnd(event([], [finger("a", 200, 30)]));
  assert.equal(view.closed(), 1, "cancelled touches cannot dismiss");
});

test("single-finger image drag follows pinch without a jump and remains bounded", () => {
  const view = viewer();
  const surface = view.surface();
  surface.onGestureStart({ x: 200, y: 300 });
  surface.onScaleChange(4, { x: 200, y: 300 }, 1);
  surface.onGestureEnd(4);
  view.render();
  assert.deepEqual(view.resolutions, [4]);
  view.viewport().onTouchEnd(event([finger("a", 200, 300)], [finger("b", 220, 300)]));
  view.viewport().onTouchMove(event([finger("a", 210, 310)]));
  view.render();
  assert.equal(view.transform()[0].translateX, 0, "first move rebases the remaining finger");
  view.viewport().onTouchMove(event([finger("a", 240, 335)]));
  view.render();
  assert.equal(view.transform()[0].translateX, 30);
  assert.equal(view.transform()[1].translateY, 25);
  view.viewport().onTouchMove(event([finger("a", 5000, -5000)]));
  view.render();
  assert.equal(view.transform()[0].translateX, 600);
  assert.equal(view.transform()[1].translateY, -100);
  view.viewport().onTouchEnd(event([], [finger("a", 5000, -5000)]));
  assert.equal(view.closed(), 0, "pinch and drag release never dismiss");
  const transformedImagePoint = finger("a", 350, 550);
  view.viewport().onTouchStart(event([transformedImagePoint]));
  view.viewport().onTouchEnd(event([], [transformedImagePoint]));
  assert.equal(view.closed(), 0, "hit testing uses the translated scaled image");
});

test("fresh single finger captures and drags a zoomed image; pinch blank release stays open", () => {
  const view = viewer();
  view.surface().onGestureStart({ x: 200, y: 300 });
  view.surface().onScaleChange(2, { x: 200, y: 300 }, 1);
  view.surface().onGestureEnd(2);
  view.render();
  const touch = finger("a", 200, 300);
  view.viewport().onTouchStart(event([touch]));
  assert.equal(view.viewport().onMoveShouldSetPanResponderCapture(event([touch]), { dx: 20, dy: 0 }), true);
  view.viewport().onTouchMove(event([finger("a", 250, 300)]));
  view.render();
  assert.equal(view.transform()[0].translateX, 50);
  view.viewport().onTouchStart(event([finger("a", 100, 30), finger("b", 200, 30)]));
  view.surface().onGestureStart({ x: 150, y: 30 });
  view.surface().onGestureEnd(2);
  view.viewport().onTouchEnd(event([], [finger("a", 100, 30)]));
  assert.equal(view.closed(), 0);
  // After the gesture finishes, letterboxing is still a dismiss target.
  const blank = finger("a", 200, 30);
  view.viewport().onTouchStart(event([blank]));
  view.viewport().onTouchEnd(event([], [blank]));
  assert.equal(view.closed(), 1);
});
