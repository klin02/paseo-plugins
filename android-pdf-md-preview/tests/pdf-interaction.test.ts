import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import ts from "typescript";
import * as layouts from "../shared/pdf-layout.ts";
import * as resolution from "../shared/resolution.ts";

type Element = { type: any; props: Record<string, any> };
function reader(platform = "android", compact = true) {
  const source = readFileSync(new URL("../client/pdf-document.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const output: { PdfDocument?: (props: object) => Element } = {};
  const hooks: any[] = [];
  let cursor = 0, updates = 0, refreshes = 0, exits = 0;
  const effects: (() => void)[] = [];
  let navigationRevision = 0;
  let activityCallback: () => void = () => {};
  let deactivateCallback: () => void = () => {};
  let active = true;
  const jsx = (type: unknown, props: object) => ({ type, props });
  class Value { value: number; constructor(value: number) { this.value = value; } setValue(value: number) { this.value = value; } }
  let infoPending = false, infoFailed = false;
  const data = { pages: 2, version: "v1", sizes: [{ width: 600, height: 800 }, { width: 800, height: 400 }] };
  runInNewContext(code, { exports: output, require(name: string) {
    if (name === "react") return {
      useMemo: (create: () => unknown, dependencies: unknown[]) => { const i = cursor++; const previous = hooks[i]; if (!previous || dependencies.some((item, index) => !Object.is(item, previous.dependencies[index]))) hooks[i] = { value: create(), dependencies }; return hooks[i].value; },
      useEffect: (effect: () => void, dependencies: unknown[]) => { const i = cursor++; const previous = hooks[i]; if (!previous || dependencies.some((item, index) => !Object.is(item, previous[index]))) { hooks[i] = dependencies; effects.push(effect); } },
      useRef: (current: unknown) => { const i = cursor++; return hooks[i] ??= { current }; },
      useState: (initial: unknown) => { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], (next: any) => { updates++; hooks[i] = typeof next === "function" ? next(hooks[i]) : next; }]; },
    };
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "react-native") return { View: "View", Modal: "Modal", Image: "Image", Pressable: "Pressable", ScrollView: "ScrollView", Text: "Text", TextInput: "TextInput", Animated: { View: "AnimatedView", Value }, PanResponder: { create: (panHandlers: unknown) => ({ panHandlers }) }, PixelRatio: { get: () => 3 } };
    if (name === "@getpaseo/plugin/client") return { useRpc: () => () => Promise.resolve(data) };
    if (name === "@getpaseo/plugin/client/ui") return { FlatList: "FlatList" };
    if (name === "@tanstack/react-query") return { useQuery: () => ({ data, isPending: infoPending, isError: infoFailed, error: infoFailed ? new Error("metadata failed") : undefined, refetch: () => { refreshes++; } }) };
    if (name === "../shared/preview") return { pdfInfo: {}, pdfPage: {} };
    if (name === "../shared/resolution") return resolution;
    if (name === "../shared/pdf-layout") return layouts;
    if (name === "./zoom-surface") return { PinchSurface: "PinchSurface" };
    if (name === "./panel-activity") return { usePanelActivity: (_platform: unknown, callback: () => void, deactivate: () => void) => { activityCallback = callback; deactivateCallback = deactivate; return { view: {}, active, onLayout() {} }; } };
    throw new Error("Unexpected dependency: " + name);
  } });
  let tree: Element;
  const render = () => { cursor = 0; tree = output.PdfDocument!({ path: "demo.pdf", workspaceId: "w", theme: { colors: {} }, layout: { compact, platform }, refreshRevision: navigationRevision, onExit: () => { exits++; }, navigation: (leave: () => void) => jsx("PreviewTabs", { leave }) }); };
  const find = (predicate: (element: Element) => boolean, element = tree): Element => {
    if (predicate(element)) return element;
    const children = element.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) if (child && typeof child === "object") {
      try { return find(predicate, child); } catch {}
    }
    throw new Error("Missing element");
  };
  render();
  return { render, setInfo: (pending: boolean, failed: boolean) => { infoPending = pending; infoFailed = failed; render(); }, gestures: () => find(x => !!x.props.onMoveShouldSetPanResponderCapture).props, flushEffects: () => { const pending = effects.splice(0); pending.forEach(effect => effect()); render(); }, setRevision: (value: number) => { navigationRevision = value; render(); }, setSizes: (sizes: typeof data.sizes) => { data.sizes = sizes; data.pages = sizes.length; render(); }, setCompact: (value: boolean) => { compact = value; render(); }, tree: () => platform === "web" ? tree : find(x => x.type === "Modal"), find, rootTree: () => tree, refreshes: () => refreshes, setActive: (value: boolean) => { const returning = value && !active; const leaving = !value && active; active = value; if (returning) activityCallback(); if (leaving) deactivateCallback(); render(); }, surface: () => find(x => x.type === "PinchSurface").props, root: () => ({ ...find(x => !!x.props.onMoveShouldSetPanResponderCapture).props, ...find(x => !!x.props.onTouchStart).props }), exits: () => exits, updates: () => updates };
}
const event = (count: number) => ({ nativeEvent: { touches: Array.from({ length: count }, (_, i) => ({ identifier: String(i), pageX: 320, pageY: 200 })) } });

test("both screen edges dismiss PDF at fitted and magnified zoom without toolbar", () => {
  for (const zoom of [1, 2]) for (const [x, dx] of [[8, 100], [632, -100]]) {
    const view = reader();
    assert.equal(view.tree().type, "Modal");
    for (const label of ["Zoom in", "Zoom out", "Close reader", "Workspace tabs", "Previous", "Next", "Refresh"]) {
      assert.throws(() => view.find(item => item.props.label === label));
    }
    assert.throws(() => view.find(item => item.type === "PreviewTabs"));
    if (zoom > 1) { view.surface().onGestureStart({ x: 100, y: 120 }); view.surface().onGestureEnd(zoom, { x: 100, y: 120 }); view.render(); }
    const start = { nativeEvent: { touches: [{ identifier: "a", pageX: x, pageY: 100 }] } };
    view.root().onStartShouldSetPanResponderCapture(start);
    view.root().onTouchStart(start);
    assert.equal(view.root().onMoveShouldSetPanResponderCapture(start, { dx, dy: 0 }), true);
    view.root().onPanResponderRelease(event(0), { dx, dy: 0 }); view.render();
    assert.equal(view.tree().props.visible, false);
    assert.equal(view.exits(), 1);
  }
});

test("central, short, outward, vertical and cancelled gestures do not exit", () => {
  for (const [x, dx, dy, cancel] of [[320, -100, 0, false], [8, 50, 0, false], [8, -100, 0, false], [632, 100, 0, false], [8, 100, 100, false], [8, 100, 0, true]]) {
    const view = reader();
    const start = { nativeEvent: { touches: [{ identifier: "a", pageX: x, pageY: 100 }] } };
    view.root().onStartShouldSetPanResponderCapture(start);
    view.root().onTouchStart(start);
    if (cancel) view.root().onPanResponderTerminate();
    view.root().onPanResponderRelease(event(0), { dx, dy }); view.render();
    assert.equal(view.tree().props.visible, true);
    assert.equal(view.exits(), 0);
  }
});

test("Android back exits the PDF directly even while magnified", () => {
  const view = reader();
  view.surface().onGestureStart({ x: 100, y: 120 }); view.surface().onGestureEnd(2, { x: 100, y: 120 }); view.render();
  view.tree().props.onRequestClose(); view.render();
  assert.equal(view.tree().props.visible, false);
  assert.equal(view.exits(), 1);
});

test("pinch frames animate without React updates and cannot become a return swipe", () => {
  const view = reader();
  view.root().onTouchStart(event(2));
  view.surface().onGestureActiveChange(true);
  view.surface().onGestureStart({ x: 100, y: 120 });
  view.render();
  const before = view.updates();
  view.surface().onScaleChange(1.5, { x: 110, y: 130 });
  view.surface().onScaleChange(2, { x: 120, y: 140 });
  assert.equal(view.updates(), before, "per-frame zoom must not rerender all PDF rows");
  const transform = view.find(x => x.type === "AnimatedView").props.style.transform;
  assert.equal(transform[0].translateX.value, 20);
  assert.equal(transform[1].translateY.value, 20);
  assert.equal(transform[2].scale.value, 2);
  view.surface().onGestureEnd(1, { x: 120, y: 140 });
  view.surface().onGestureActiveChange(false);
  view.render();
  assert.equal(view.root().onMoveShouldSetPanResponderCapture(event(1), { dx: -100, dy: 0 }), false);
  view.root().onPanResponderRelease(event(0), { dx: -100, dy: 0 });
  view.render();
  assert.equal(view.tree().type, "Modal", "a remaining pinch finger cannot close the reader");
});

test("web PDF remains an inline workspace panel", () => {
  assert.notEqual(reader("web").tree().type, "Modal");
});

test("native PDF keeps its modal when rotation crosses the compact breakpoint", () => {
  const view = reader();
  view.surface().onGestureStart({ x: 100, y: 120 });
  view.surface().onGestureEnd(2, { x: 100, y: 120 });
  view.render();
  view.setCompact(false);
  assert.equal(view.tree().type, "Modal");
  assert.equal(view.root().onStartShouldSetPanResponderCapture(event(1)), false);
  view.setCompact(true);
  assert.equal(view.tree().type, "Modal");
  assert.equal(reader("ios", false).tree().type, "Modal");
});

test("zoomed PDF single-finger pan follows both axes and yields only to pinch", () => {
  const view = reader();
  view.surface().onGestureStart({ x: 100, y: 120 });
  view.surface().onGestureEnd(2, { x: 100, y: 120 });
  view.render();
  const x: number[] = [], y: number[] = [];
  const list = view.find(item => item.type === "FlatList").props;
  const scroll = view.find(item => item.type === "ScrollView").props;
  list.ref.current = { scrollToOffset: (value: any) => y.push(value.offset) };
  scroll.ref.current = { scrollTo: (value: any) => x.push(value.x) };
  const last = list.data.at(-1);
  list.onContentSizeChange(scroll.contentContainerStyle.width, last.offset + last.length + layouts.PDF_PADDING);
  scroll.onContentSizeChange(scroll.contentContainerStyle.width);
  const before = { x: x.at(-1)!, y: y.at(-1)! };
  const finger = (pageX: number, pageY: number) => ({ nativeEvent: { touches: [{ identifier: "a", pageX, pageY }] } });
  assert.equal(list.scrollEnabled, false, "manual magnified panning keeps JS touch events alive");
  assert.equal(view.root().onStartShouldSetPanResponderCapture(finger(200, 200)), false);
  view.root().onTouchStart(finger(200, 200));
  view.root().onTouchMove(finger(170, 160));
  assert.equal(x.at(-1), before.x + 30);
  assert.equal(y.at(-1), before.y + 40);
  scroll.onScroll({ nativeEvent: { contentOffset: { x: before.x } } });
  list.onScroll({ nativeEvent: { contentOffset: { y: before.y } } });
  view.root().onTouchMove(finger(150, 140));
  assert.equal(x.at(-1), before.x + 50, "delayed native ack does not rewind drag");
  assert.equal(y.at(-1), before.y + 60);
  view.root().onTouchEnd(event(0));
  scroll.onScroll({ nativeEvent: { contentOffset: { x: before.x } } });
  list.onScroll({ nativeEvent: { contentOffset: { y: before.y } } });
  view.root().onTouchStart(finger(150, 140));
  view.root().onTouchMove(finger(140, 130));
  assert.equal(x.at(-1), before.x + 60, "post-release stale ack does not rewind a new drag");
  assert.equal(y.at(-1), before.y + 70);
  assert.equal(view.root().onPanResponderTerminationRequest(event(1)), false);
  assert.equal(view.root().onPanResponderTerminationRequest(event(2)), true);
  view.surface().onGestureActiveChange(true);
  view.root().onTouchMove(finger(140, 120));
  assert.equal(y.at(-1), before.y + 70, "one-finger path pauses while pinching");
});

test("pinch-out transforms unclipped page content while keeping viewport fixed", () => {
  const view = reader();
  view.surface().onGestureStart({ x: 320, y: 400 });
  view.surface().onGestureEnd(4, { x: 320, y: 400 });
  view.render();
  view.surface().onGestureActiveChange(true);
  view.surface().onGestureStart({ x: 320, y: 400 });
  view.render();
  view.surface().onScaleChange(1, { x: 320, y: 400 });
  const overlay = view.find(x => x.type === "AnimatedView");
  assert.equal(overlay.props.style.overflow, "visible");
  assert.equal(overlay.props.style.transform[2].scale.value, 0.25);
  const scroll = view.find(x => x.type === "ScrollView");
  assert.equal(scroll.props.style.transform, undefined, "native scroll viewport is never shrunk");
  assert.equal(scroll.props.style.opacity, 0);
  assert.ok(overlay.props.children.length >= 1);
  for (const page of overlay.props.children) {
    assert.equal(page.props.style.position, "absolute");
    assert.equal(page.props.children.props.enabled, true);
  }
});

test("fitted reader accepts native user scrolling but ignores obsolete command acknowledgements", () => {
  const view = reader();
  const list = view.find(x => x.type === "FlatList").props;
  const beginAt = (position: number) => {
    list.onScrollBeginDrag();
    list.onScroll({ nativeEvent: { contentOffset: { y: position } } });
    view.surface().onGestureStart({ x: 100, y: 120 });
  };
  beginAt(200);
  // A newer zoom anchor marks subsequent old acknowledgements non-authoritative.
  list.onScroll({ nativeEvent: { contentOffset: { y: 0 } } });
  view.surface().onGestureEnd(2, { x: 100, y: 120 });
  view.render();
  const enlarged = view.find(x => x.type === "FlatList").props;
  const horizontal = view.find(x => x.type === "ScrollView").props;
  const commands: number[] = [];
  enlarged.ref.current = { scrollToOffset: (value: any) => commands.push(value.offset) };
  horizontal.ref.current = { scrollTo() {} };
  const last = enlarged.data.at(-1);
  enlarged.onContentSizeChange(horizontal.contentContainerStyle.width, last.offset + last.length + layouts.PDF_PADDING);
  horizontal.onContentSizeChange(horizontal.contentContainerStyle.width);
  assert.ok(commands.at(-1)! > 400, "pinch anchors to the user's scrolled position");
});

test("legacy PDF surface refreshes when active again without embedded tabs", () => {
  const view = reader();
  view.setActive(false); view.setActive(true);
  assert.equal(view.tree().props.visible, true);
  assert.equal(view.refreshes(), 1);
});

test("Android reader remount restores its page offset after tab activation", () => {
  const view = reader();
  const original = view.find(x => x.type === "FlatList").props;
  original.onScrollBeginDrag();
  original.onScroll({ nativeEvent: { contentOffset: { y: 450 } } });
  view.setActive(false);
  assert.equal(view.tree().props.visible, false);
  view.setActive(true);
  const list = view.find(x => x.type === "FlatList").props;
  const horizontal = view.find(x => x.type === "ScrollView").props;
  const offsets: number[] = [];
  list.ref.current = { scrollToOffset: (value: any) => offsets.push(value.offset) };
  horizontal.ref.current = { scrollTo() {} };
  const last = list.data.at(-1);
  list.onContentSizeChange(horizontal.contentContainerStyle.width, last.offset + last.length + layouts.PDF_PADDING);
  assert.equal(offsets.length, 0, "remounted horizontal geometry also must acknowledge");
  horizontal.onContentSizeChange(horizontal.contentContainerStyle.width);
  assert.equal(offsets.at(-1), 450);
});

test("interrupted pinch is cancelled before background reader restoration", () => {
  const view = reader();
  view.surface().onGestureActiveChange(true);
  view.surface().onGestureStart({ x: 200, y: 200 });
  view.render();
  view.surface().onScaleChange(3, { x: 220, y: 240 });
  assert.equal(view.find(x => x.type === "ScrollView").props.style.opacity, 0);
  view.setActive(false);
  view.setActive(true);
  assert.equal(view.tree().props.visible, true);
  assert.equal(view.find(x => x.type === "ScrollView").props.style.opacity, 1);
  assert.equal(view.find(x => x.type === "FlatList").props.scrollEnabled, true);
  assert.equal(view.surface().scale, 1, "uncommitted pinch zoom is discarded");
});

test("refreshing an already visible zoomed PDF does not wait for nonexistent layout events", () => {
  const view = reader();
  view.flushEffects();
  view.surface().onGestureStart({ x: 100, y: 120 });
  view.surface().onGestureEnd(2, { x: 100, y: 120 });
  view.render();
  const list = view.find(x => x.type === "FlatList").props;
  const horizontal = view.find(x => x.type === "ScrollView").props;
  const y: number[] = [];
  list.ref.current = { scrollToOffset: (value: any) => y.push(value.offset) };
  horizontal.ref.current = { scrollTo() {} };
  const last = list.data.at(-1);
  list.onContentSizeChange(horizontal.contentContainerStyle.width, last.offset + last.length + layouts.PDF_PADDING);
  horizontal.onContentSizeChange(horizontal.contentContainerStyle.width);
  view.flushEffects();
  view.setRevision(1); view.flushEffects();
  const before = y.at(-1)!;
  const finger = (pageY: number) => ({ nativeEvent: { touches: [{ identifier: "a", pageX: 200, pageY }] } });
  view.root().onTouchStart(finger(200));
  view.root().onTouchMove(finger(160));
  assert.equal(y.at(-1), before + 40);
});

test("fresh PDF metadata arriving during return updates pending layout restoration", () => {
  const view = reader();
  view.flushEffects();
  const first = view.find(x => x.type === "FlatList").props;
  first.onScrollBeginDrag(); first.onScroll({ nativeEvent: { contentOffset: { y: 900 } } });
  view.setActive(false); view.setActive(true);
  view.setSizes([{ width: 600, height: 400 }]);
  view.flushEffects();
  const list = view.find(x => x.type === "FlatList").props;
  const horizontal = view.find(x => x.type === "ScrollView").props;
  const offsets: number[] = [];
  list.ref.current = { scrollToOffset: (value: any) => offsets.push(value.offset) };
  horizontal.ref.current = { scrollTo() {} };
  const last = list.data.at(-1);
  list.onContentSizeChange(horizontal.contentContainerStyle.width, last.offset + last.length + layouts.PDF_PADDING);
  horizontal.onContentSizeChange(horizontal.contentContainerStyle.width);
  assert.equal(offsets.at(-1), 0, "new shorter document geometry clears pending restoration");
});


test("edge exit remains available while PDF metadata is loading or failed", () => {
  for (const [pending, failed] of [[true, false], [false, true]]) {
    const view = reader(); view.setInfo(pending, failed);
    const start = { nativeEvent: { touches: [{ identifier: "a", pageX: 8, pageY: 200 }] } };
    assert.equal(view.gestures().onStartShouldSetPanResponderCapture(start), false);
    assert.equal(view.gestures().onMoveShouldSetPanResponderCapture(start, { dx: 100, dy: 0 }), true);
    view.gestures().onPanResponderRelease(event(0), { dx: 100, dy: 0 }); view.render();
    assert.equal(view.exits(), 1);
  }
});

test("magnified reader leaves stationary metadata Retry and second-finger edge releases alone", () => {
  const view = reader();
  view.surface().onGestureStart({ x: 100, y: 120 }); view.surface().onGestureEnd(2, { x: 100, y: 120 }); view.render();
  view.setInfo(false, true);
  const start = { nativeEvent: { touches: [{ identifier: "a", pageX: 320, pageY: 200 }] } };
  assert.equal(view.gestures().onStartShouldSetPanResponderCapture(start), false);
  assert.equal(view.gestures().onMoveShouldSetPanResponderCapture(start, { dx: 0, dy: 0 }), false);
  view.find(x => x.props.label === "Retry").props.onPress();
  assert.equal(view.refreshes(), 1);
  view.gestures().onStartShouldSetPanResponderCapture({ nativeEvent: { touches: [{ identifier: "a", pageX: 8, pageY: 200 }] } });
  view.gestures().onStartShouldSetPanResponderCapture(event(2));
  view.gestures().onPanResponderRelease(event(0), { dx: 100, dy: 0 }); view.render();
  assert.equal(view.exits(), 0);
});
