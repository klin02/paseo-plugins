import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const document = (id: string, workspaceId = "workspace") => ({ id, workspaceId, title: id, path: `/${id}.pdf`, kind: "pdf" });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = async () => { for (let n = 0; n < 12; n++) await Promise.resolve(); };
function harness(list: () => Promise<unknown>, options: { failRegistration?: (id: string) => boolean; open?: () => Promise<unknown> } = {}) {
  const source = readFileSync(new URL("../client/document-tabs.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let nextTimer = 0, listCalls = 0;
  const panels = new Map<string, any>();
  const registrations: string[] = [], removals: string[] = [], opened: string[] = [];
  const output: Record<string, any> = {};
  const listDocuments = {}, openDocument = {};
  runInNewContext(code, { exports: output, Promise, console: { warn() {} },
    setTimeout(callback: () => void, delay: number) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id: number) { timers.delete(id); },
    require(name: string) {
      assert.equal(name, "../shared/preview", "Controller must have no runtime native/React dependencies");
      return { listDocuments, openDocument };
    },
  });
  const controller = output.createDocumentTabs({
    rpc(method: unknown) {
      if (method === listDocuments) { listCalls++; return list(); }
      assert.equal(method, openDocument);
      return options.open?.() ?? Promise.resolve(document("opened"));
    },
    addWorkspacePanel(panel: any) {
      if (options.failRegistration?.(panel.id)) throw new Error("Registration temporarily unavailable");
      registrations.push(panel.id); panels.set(panel.id, panel);
      return () => { removals.push(panel.id); panels.delete(panel.id); };
    },
    openPanel(id: string) { opened.push(id); },
  }, (value: unknown) => () => value);
  return { controller, panels, registrations, removals, opened, timers, listCalls: () => listCalls,
    async runRetry() {
      assert.equal(timers.size, 1);
      const [id, timer] = [...timers][0];
      timers.delete(id); timer.callback(); await settle(); return timer.delay;
    },
  };
}

test("startup restoration retries RPC failures with capped backoff until success", async () => {
  let ready = false;
  const h = harness(async () => { if (!ready) throw new Error("Daemon is reconnecting"); return [document("restored")]; });
  await settle();
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) assert.equal(await h.runRetry(), delay);
  ready = true;
  await h.runRetry();
  assert.equal(h.panels.size, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.controller.getSnapshot()[0].id, "restored");
  h.controller.dispose();
});

test("restore calls share one request and snapshot changes only for new registrations", async () => {
  const pending = deferred<unknown>();
  const h = harness(() => pending.promise);
  const first = h.controller.restore();
  assert.equal(first, h.controller.restore());
  let notifications = 0;
  const unsubscribe = h.controller.subscribe(() => { notifications++; });
  const initial = h.controller.getSnapshot();
  await settle();
  assert.equal(h.listCalls(), 1);
  pending.resolve([document("a"), document("b", "second-workspace"), document("a")]);
  await first;
  const snapshot = h.controller.getSnapshot();
  assert.notEqual(snapshot, initial);
  assert.equal(snapshot.length, 2);
  assert.equal(snapshot[1].workspaceId, "second-workspace");
  assert.equal(notifications, 2);
  await h.controller.restore();
  assert.equal(h.controller.getSnapshot(), snapshot);
  assert.equal(notifications, 2);
  unsubscribe();
  await h.controller.open({ source: "opened.pdf" });
  assert.equal(notifications, 2);
  h.controller.dispose();
});

test("one failed registration does not block other restored documents and retries it", async () => {
  let fail = true;
  const h = harness(async () => [document("bad"), document("good")], { failRegistration: (id) => id === "bad" && fail });
  await settle();
  assert.deepEqual(h.registrations, ["good"]);
  fail = false;
  await h.runRetry();
  assert.deepEqual(h.registrations, ["good", "bad"]);
  assert.equal(h.timers.size, 0);
  h.controller.dispose();
});

test("concurrent repeated opens register once while focusing the stable document tab", async () => {
  const h = harness(async () => [], { open: async () => document("same") });
  await Promise.all([h.controller.open({ source: "same.pdf" }), h.controller.open({ source: "same.pdf" })]);
  assert.deepEqual(h.registrations, ["same"]);
  assert.deepEqual(h.opened, ["same", "same"]);
  assert.equal(h.controller.getSnapshot().length, 1);
  h.controller.dispose();
  h.controller.dispose();
  assert.deepEqual(h.removals, ["same"]);
});

test("disposing during RPC prevents late registration, focus, and retry", async () => {
  const listing = deferred<unknown>(), opening = deferred<unknown>();
  const h = harness(() => listing.promise, { open: () => opening.promise });
  const opened = h.controller.open({ source: "late.pdf" });
  await settle();
  h.controller.dispose();
  listing.reject(new Error("Disconnected"));
  opening.resolve(document("late"));
  await opened; await settle();
  await h.controller.restore();
  assert.equal(h.panels.size, 0);
  assert.equal(h.opened.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.listCalls(), 1);
});

test("dispose cancels scheduled retries and explicit restore cancels a stale timer", async () => {
  const h = harness(async () => { throw new Error("Offline"); });
  await settle();
  const oldTimer = [...h.timers.keys()][0];
  await assert.rejects(h.controller.restore(), /Offline/);
  assert.equal(h.timers.has(oldTimer), false);
  assert.equal(h.timers.size, 1);
  h.controller.dispose();
  assert.equal(h.timers.size, 0);
  await h.controller.open({ source: "ignored.pdf" });
  assert.equal(h.opened.length, 0);
});

test("reader is dismissed only after successful document resolution and registration", async () => {
  const failed = harness(async () => [], { open: async () => { throw new Error("File is gone"); } });
  let dismissed = 0;
  await assert.rejects(failed.controller.open({ source: "gone.pdf" }, () => dismissed++), /File is gone/);
  assert.equal(dismissed, 0);
  assert.equal(failed.opened.length, 0);
  failed.controller.dispose();
  const success = harness(async () => []);
  await success.controller.open({ source: "ok.pdf" }, () => { assert.equal(success.opened.length, 0); dismissed++; });
  assert.equal(dismissed, 1);
  assert.equal(success.opened.length, 1);
  success.controller.dispose();
});
