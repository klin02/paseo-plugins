import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";

test("document strip filters workspaces and resolves before dismissing the old reader", async () => {
  const source = readFileSync(new URL("../client/tabs.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const output: any = {}, sequence: string[] = [];
  const doc = { id: "pdf", workspaceId: "w", path: "/a.pdf", title: "a.pdf", kind: "pdf" };
  const create = (type: unknown, props: object) => ({ type, props });
  runInNewContext(code, { exports: output, require(name: string) {
    if (name === "react") return { useState: () => [undefined, () => {}], useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() };
    if (name === "react/jsx-runtime") return { jsx: create, jsxs: create };
    if (name === "react-native") return { View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView" };
    if (name === "./pdf-document") return { PdfDocument: "PdfDocument" };
    if (["../shared/preview", "./document-context", "./preview", "./document-tabs", "./pdf-document"].includes(name)) return {};
    throw Error(name);
  } });
  const filePdf = output.FileLauncher({ file: { path: "/a.pdf" }, workspaceId: "w", revision: 1, theme: { colors: {} }, layout: { compact: true, platform: "android" } });
  assert.equal(filePdf.type, "PdfDocument", "file PDFs use the existing file surface without opening another workspace tab");
  const documents = { subscribe() {}, getSnapshot: () => [doc, { ...doc, id: "other", workspaceId: "foreign" }], async open(_input: unknown, beforeFocus: () => void) { sequence.push("resolve"); beforeFocus(); sequence.push("focus"); } };
  const tree = output.PreviewDocuments({ documents, workspaceId: "w", currentId: doc.id, theme: { colors: {} }, beforeSwitch: () => sequence.push("dismiss") });
  const tabs = tree.props.children[1].props.children;
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].props.accessibilityRole, "tab");
  assert.equal(tabs[0].props.accessibilityState.selected, true);
  tabs[0].props.onPress();
  await Promise.resolve();
  assert.deepEqual(sequence, ["resolve", "dismiss", "focus"]);
});
