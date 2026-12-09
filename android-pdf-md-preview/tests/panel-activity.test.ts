import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import ts from "typescript";

function harness(external = false) {
  const code = ts.transpileModule(readFileSync(new URL("../client/panel-activity.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const hooks: any[] = [], effects: (() => void | (() => void))[] = [];
  let cursor = 0, activate = 0, removed = 0;
  let notify: (state: string) => void = () => {};
  let tick: () => void = () => {};
  let callback: ((x: number, y: number, width: number, height: number) => void) | undefined;
  let delayed = false;
  let geometry = { x: 0, y: 0, width: 400, height: 700 };
  const timers = new Set<unknown>();
  const output: any = {};
  runInNewContext(code, { exports: output, setInterval(next: () => void) { tick = next; timers.add(next); return next; }, clearInterval(id: unknown) { timers.delete(id); }, require(name: string) {
    if (name === "react") return {
      useRef: (current: unknown) => { const i = cursor++; return hooks[i] ??= { current }; },
      useState: (initial: unknown) => { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], (value: unknown) => hooks[i] = value]; },
      useEffect: (create: () => void | (() => void)) => { const i = cursor++; if (!(i in hooks)) { hooks[i] = true; effects.push(create); } },
    };
    if (name === "react-native") return { View: {}, Dimensions: { get: () => ({ width: 400, height: 800 }) }, AppState: { currentState: "active", addEventListener: (_name: string, next: typeof notify) => { notify = next; return { remove() { removed++; } }; } } };
    throw new Error(name);
  } });
  let value: any;
  const backingView = { current: null as any };
  const render = () => { cursor = 0; value = output.usePanelActivity("android", () => activate++, undefined, external ? backingView : undefined); };
  render();
  value.view.current = { measureInWindow(next: typeof callback) { callback = next; if (!delayed) next!(geometry.x, geometry.y, geometry.width, geometry.height); } };
  if (external) backingView.current = value.view.current;
  const cleanup = effects.map(create => create());
  render();
  return { render, value: () => value, activate: () => activate, timers, removed: () => removed, tick: () => tick(), state: (state: string) => notify(state), geometry: (next: typeof geometry) => { geometry = next; }, delay: () => { delayed = true; }, flush: () => callback?.(geometry.x, geometry.y, geometry.width, geometry.height), dispose: () => cleanup.forEach(fn => fn?.()) };
}

test("retained PDF activates once, hides at zero size, and refreshes on returning", () => {
  const h = harness();
  assert.equal(h.value().active, true);
  assert.equal(h.activate(), 1);
  h.tick(); h.render();
  assert.equal(h.activate(), 1, "stable visible tabs do not continually refresh");
  h.geometry({ x: 0, y: 0, width: 0, height: 0 }); h.tick(); h.render();
  assert.equal(h.value().active, false);
  h.geometry({ x: 0, y: 0, width: 400, height: 700 }); h.tick(); h.render();
  assert.equal(h.value().active, true);
  assert.equal(h.activate(), 2);
  h.state("background"); h.render();
  assert.equal(h.value().active, false);
  h.state("active"); h.render();
  assert.equal(h.value().active, true);
  assert.equal(h.activate(), 3);
  h.dispose();
  assert.equal(h.timers.size, 0);
  assert.equal(h.removed(), 1);
});

test("off-screen or stale background measurements cannot reopen a hidden reader", () => {
  const h = harness();
  h.geometry({ x: 500, y: 0, width: 400, height: 700 }); h.tick(); h.render();
  assert.equal(h.value().active, false);
  h.delay(); h.tick();
  h.state("background");
  h.geometry({ x: 0, y: 0, width: 400, height: 700 }); h.flush(); h.render();
  assert.equal(h.value().active, false);
  assert.equal(h.activate(), 1);
  h.state("active"); h.flush(); h.render();
  assert.equal(h.value().active, true);
  h.dispose(); h.flush();
  assert.equal(h.activate(), 2, "late callbacks after cleanup are ignored");
});

test("zero layout invalidates an older positive native measurement", () => {
  const h = harness();
  h.delay(); h.tick();
  h.value().onLayout({ nativeEvent: { layout: { width: 0, height: 0 } } });
  h.flush(); h.render();
  assert.equal(h.value().active, false);
  assert.equal(h.activate(), 1, "old positive measurement cannot revive hidden PDF");
  h.dispose();
});


test("chat PDF measures its originating Markdown view instead of zero-size Modal backing", () => {
  const h = harness(true);
  assert.equal(h.value().active, true);
  h.geometry({ x: 0, y: -2000, width: 400, height: 100 }); h.tick(); h.render();
  assert.equal(h.value().active, true, "chat output scrolling the source out of view keeps PDF open");
  h.geometry({ x: 0, y: 0, width: 0, height: 0 }); h.tick(); h.render();
  assert.equal(h.value().active, false, "hidden retained chat suspends its reader");
  h.geometry({ x: 0, y: 100, width: 400, height: 100 }); h.tick(); h.render();
  assert.equal(h.value().active, true);
  h.state("background"); h.render(); assert.equal(h.value().active, false);
  h.state("active"); h.render(); assert.equal(h.value().active, true);
  h.dispose();
});
