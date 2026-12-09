import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as markdown from "../shared/markdown.ts";
import * as resolution from "../shared/resolution.ts";

test("Markdown image tap opens a popup and pinch completion requests sharper pixels, without a tab", () => {
  const source = readFileSync(new URL("../client/preview.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  let states: unknown[] = []; let cursor = 0;
  const react = {
    useEffect() {}, useRef: (current: unknown) => ({ current }), useId: () => "image-instance", useMemo: (create: () => unknown) => create(),
    useState: (initial: unknown) => { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], (value: unknown) => { states[index] = value; }]; },
  };
  const value = { uri: "data:image/png;base64,fixture", width: 1080, height: 540 };
  const queries: any[] = [];
  const ImageViewer = () => null;
  const output: Record<string, any> = {};
  runInNewContext(code, { exports: output, require(name: string) {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx: (type: unknown, props: unknown) => ({ type, props }), jsxs: (type: unknown, props: unknown) => ({ type, props }) };
    if (name === "react-native") return { View: "View", Text: "Text", Image: "Image", Pressable: "Pressable", PixelRatio: { get: () => 3 } };
    if (name === "@getpaseo/plugin/client") return { useWorkspace: () => "/workspace", useRpc: () => () => Promise.resolve(value) };
    if (name === "@getpaseo/plugin/client/ui") return { Markdown: "Markdown" };
    if (name === "@tanstack/react-query") return { useQuery: (query: unknown) => { queries.push(query); return { data: value, isPending: false, isError: false }; } };
    if (name === "zod") return requireZod;
    if (name === "../shared/markdown") return markdown;
    if (name === "../shared/resolution") return resolution;
    if (name === "../shared/preview") return { previewImage: {}, documentSchema: {} };
    if (name === "./image-viewer") return { ImageViewer };
    if (name === "./pdf-document") return { PdfDocument: () => null };
    throw new Error("Unexpected client dependency: " + name);
  } });
  const theme = { colors: { foreground: "black", foregroundMuted: "gray", accent: "blue" } };
  const render = (component: any, props: any) => { cursor = 0; return component(props); };
  const mixed = render(output.MixedMarkdown, { text: "![diagram](diagram.svg)", target: { workspaceId: "w" }, theme });
  const thumbnailElement = mixed.props.children[1][0];
  states = [];
  const thumbnail = render(thumbnailElement.type, thumbnailElement.props);
  const pressable = thumbnail.props.children[0];
  assert.equal(pressable.type, "Pressable");
  assert.match(pressable.props.accessibilityLabel, /Expand image/);
  assert.equal(queries.at(-1).queryKey[4], 1920);
  pressable.props.onPress();
  const expanded = render(thumbnailElement.type, thumbnailElement.props);
  const popup = expanded.props.children[2];
  assert.ok(popup);
  states = [];
  const viewer = render(popup.type, popup.props);
  assert.equal(viewer.type, ImageViewer);
  assert.equal(queries.at(-1).queryKey[4], 3600);
  viewer.props.onRequestResolution(2);
  render(popup.type, popup.props);
  assert.equal(queries.at(-1).queryKey[4], 6144);
});

import * as requireZod from "zod";

test("native chat PDF opens locally, dismisses to its source and ignores hidden-chat RPC completion", async () => {
  const source = readFileSync(new URL("../client/preview.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const hooks: any[] = [];
  let cursor = 0, visible = true, rejectNext = false;
  const pending: ((doc: unknown) => void)[] = [], calls: any[] = [];
  const PdfDocument = () => null;
  const document = { id: "a", kind: "pdf", workspaceId: "w", path: "/workspace/report.pdf", title: "report.pdf" };
  const output: Record<string, any> = {};
  const jsx = (type: unknown, props: unknown) => ({ type, props });
  runInNewContext(code, { exports: output, require(name: string) {
    if (name === "react") return {
      useEffect() {}, useId: () => "pdf-instance", useMemo: (create: () => unknown) => create(),
      useRef: (current: unknown) => { const i = cursor++; return hooks[i] ??= { current }; },
      useState: (initial: unknown) => { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], (value: unknown) => { hooks[i] = value; }]; },
    };
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "react-native") return { View: "View", Text: "Text", Pressable: "Pressable", Dimensions: { get: () => ({ width: 400, height: 800 }) } };
    if (name === "@getpaseo/plugin/client") return { useWorkspace: () => "/workspace", useRpc: () => (input: unknown) => { calls.push(input); return rejectNext ? Promise.reject(new Error("missing PDF")) : new Promise(resolve => pending.push(resolve)); } };
    if (name === "@getpaseo/plugin/client/ui") return { Markdown: "Markdown" };
    if (name === "@tanstack/react-query") return {};
    if (name === "zod") return requireZod;
    if (name === "../shared/markdown") return markdown;
    if (name === "../shared/resolution") return resolution;
    if (name === "../shared/preview") return { openDocument: {}, documentSchema: {} };
    if (name === "./image-viewer") return {};
    if (name === "./pdf-document") return { PdfDocument };
    throw new Error("Unexpected dependency: " + name);
  } });
  const props = { text: "# [Report](report.pdf) now", target: { workspaceId: "w", agentId: "agent" }, theme: { colors: {} }, layout: { compact: true, platform: "android" } };
  let tree: any;
  const render = () => { cursor = 0; tree = output.MixedMarkdown(props); tree.props.ref.current = { measureInWindow: (callback: any) => callback(0, 100, visible ? 400 : 0, visible ? 120 : 0) }; return tree; };
  const collect = (element: any, predicate: (element: any) => boolean): any[] => {
    if (!element || typeof element !== "object") return [];
    if (Array.isArray(element)) return element.flatMap(child => collect(child, predicate));
    return [...(predicate(element) ? [element] : []), ...collect(element.props?.children, predicate)];
  };
  const press = () => collect(tree, x => x.props?.accessibilityRole === "link")[0].props.onPress();
  const pdf = () => collect(tree, x => x.type === PdfDocument);
  render();
  assert.equal(collect(tree, x => x.type === "Markdown")[0].props.children, "# Report now");
  press(); pending.shift()!(document); await new Promise(resolve => setImmediate(resolve)); render();
  assert.equal(pdf().length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { workspaceId: "w", agentId: "agent", source: "report.pdf" });
  assert.equal(pdf()[0].props.activityView, tree.props.ref);
  pdf()[0].props.onExit(); render(); assert.equal(pdf().length, 0);
  press(); visible = false; pending.shift()!(document); await new Promise(resolve => setImmediate(resolve)); render();
  assert.equal(pdf().length, 0, "switching away before resolution cannot steal another chat");
  visible = true; rejectNext = true; press(); await new Promise(resolve => setImmediate(resolve)); render();
  assert.equal(pdf().length, 0);
  assert.ok(collect(tree, x => x.props?.accessibilityRole === "alert").length);
  rejectNext = false; press(); pending.shift()!(document); await new Promise(resolve => setImmediate(resolve)); render();
  assert.equal(pdf().length, 1, "failed and dismissed PDFs can be opened again");
});
