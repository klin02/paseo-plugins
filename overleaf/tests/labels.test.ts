import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createHistoryLabel, listHistoryLabels } from "../server/labels.ts";

const id = "0123456789abcdef01234567", labelId = "abcdef0123456789abcdef01";
const server = "https://overleaf.example/";
const project = { id, name: "Paper", serverUrl: server, url: `${server}project/${id}` };
const FAKE = String.raw`
import { readFile, writeFile } from 'node:fs/promises';
export async function o() {
  const path = process.env.PASEO_OVERLEAF_LABEL_FIXTURE;
  const state = JSON.parse(await readFile(path, 'utf8'));
  state.events = [{ method: 'connect', argv: process.argv }];
  const save = () => writeFile(path, JSON.stringify(state));
  await save();
  return {
    async openProject() { throw new Error('labels must not open a writable project'); },
    async attachReplica() { throw new Error('labels must not attach a replica'); },
    async callServer(server, operation, args) {
      state.events.push({ method: operation, server, args }); await save();
      if (state.throw === operation) { console.error('Cookie: fixture-cookie Password: fixture-password'); throw new Error('fixture-secret'); }
      if (operation === 'getLabels') return state.listResult ?? { type: 'success', labels: state.labels ?? [] };
      if (operation === 'proxyToHistoryApiAndGetUpdates') return state.historyResult ?? { type: 'success', updates: { updates: [{ toV: 42 }] } };
      if (operation === 'createLabel') {
        if (state.createResult) return state.createResult;
        return { type: 'success', labels: [{ id: 'abcdef0123456789abcdef01', comment: args[1], version: args[2], created_at: '2026-11-15T12:00:00Z', user_id: 'private-user', cookie: 'fixture-cookie' }] };
      }
      throw new Error('unsupported operation');
    },
    close() { state.events.push({ method: 'close' }); void save(); },
  };
}
`;

await test("Overleaf History labels use saved sessions and explicit versioned operations", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-labels-"));
  const names = ["LEAFRELAY_HOME", "LEAFRELAY_CONFIG", "LEAFRELAY_COOKIE", "PATH", "PASEO_OVERLEAF_LABEL_FIXTURE"] as const;
  const previous = new Map(names.map(name => [name, process.env[name]]));
  t.after(async () => {
    for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(temporary, { recursive: true, force: true });
  });
  const dist = join(temporary, "package", "dist"), bin = join(temporary, "bin");
  const config = join(temporary, "config.json"), fixture = join(temporary, "fixture.json");
  await mkdir(dist, { recursive: true }); await mkdir(bin);
  await writeFile(join(dist, "..", "package.json"), JSON.stringify({ name: "leafrelay", version: "0.2.10", type: "module" }));
  await writeFile(join(dist, "cli.js"), "#!/usr/bin/env node\nthrow new Error('serve must never start');\n", { mode: 0o700 });
  await writeFile(join(dist, "serve-fixture.js"), FAKE);
  await symlink(join(dist, "cli.js"), join(bin, "leafrelay"));
  process.env.PATH = `${bin}${delimiter}${previous.get("PATH") ?? ""}`;
  process.env.LEAFRELAY_CONFIG = config; delete process.env.LEAFRELAY_COOKIE;
  process.env.PASEO_OVERLEAF_LABEL_FIXTURE = fixture;
  await writeFile(config, JSON.stringify({ version: 1, servers: { "overleaf.example": { url: server, identity: { cookies: "fixture-cookie", csrfToken: "fixture-csrf" } } } }), { mode: 0o600 });
  const set = async (value: unknown = {}) => writeFile(fixture, JSON.stringify(value));
  const state = async () => JSON.parse(await readFile(fixture, "utf8"));

  await t.test("requires exact-origin saved sessions and safe IDs without opening LeafRelay", async () => {
    await set();
    await assert.rejects(listHistoryLabels({ ...project, serverUrl: "http://overleaf.example/" }), /请先登录/);
    await assert.rejects(listHistoryLabels({ ...project, serverUrl: "https://missing.example/" }), /请先登录/);
    await assert.rejects(listHistoryLabels({ ...project, serverUrl: server + "subpath" }), /服务地址/);
    await assert.rejects(listHistoryLabels({ ...project, id: "../unsafe" }), /项目 ID/);
    process.env.LEAFRELAY_COOKIE = "other-account-cookie";
    try { await assert.rejects(listHistoryLabels(project), /LEAFRELAY_COOKIE/); }
    finally { delete process.env.LEAFRELAY_COOKIE; }
    assert.equal((await state()).events, undefined);
  });

  await t.test("validates a trimmed 1–200 character single-line label before network calls", async () => {
    await set();
    for (const comment of ["", "   ", "bad\nlabel", "bad\rlabel", "bad\x00label", "x".repeat(201)]) await assert.rejects(createHistoryLabel(project, comment), /1–200/);
    assert.equal((await state()).events, undefined);
  });

  await t.test("lists only label DTO fields, sorted by version newest first", async () => {
    await set({ labels: [
      { id: "000000000000000000000001", comment: "Old draft", version: 2, created_at: "2026-11-01T00:00:00Z", user_id: "private-user" },
      { id: labelId, comment: "新稿", version: 42, created_at: "2026-11-15T20:00:00+08:00", cookie: "fixture-cookie" },
      { id: "000000000000000000000002", comment: "No date", version: 3, created_at: "invalid" },
    ] });
    assert.deepEqual(await listHistoryLabels(project), [
      { id: labelId, comment: "新稿", version: 42, createdAt: "2026-11-15T12:00:00.000Z" },
      { id: "000000000000000000000002", comment: "No date", version: 3, createdAt: null },
      { id: "000000000000000000000001", comment: "Old draft", version: 2, createdAt: "2026-11-01T00:00:00.000Z" },
    ]);
    assert.deepEqual((await state()).events.map((event: { method: string }) => event.method), ["connect", "getLabels", "close"]);
  });

  await t.test("reads the latest remote history version and creates exactly one named label", async () => {
    await set();
    assert.deepEqual(await createHistoryLabel(project, "  source Push 完成  "), { id: labelId, comment: "source Push 完成", version: 42, createdAt: "2026-11-15T12:00:00.000Z" });
    const events = (await state()).events;
    assert.deepEqual(events.map((event: { method: string }) => event.method), ["connect", "proxyToHistoryApiAndGetUpdates", "createLabel", "close"]);
    assert.deepEqual(events.find((event: { method: string }) => event.method === "createLabel"), { method: "createLabel", server, args: [id, "source Push 完成", 42] });
    assert(!JSON.stringify(events[0].argv).includes("source Push 完成"));
  });

  await t.test("an empty valid history is version zero and malformed versions prevent creation", async () => {
    await set({ historyResult: { type: "success", updates: { updates: [] } } });
    assert.equal((await createHistoryLabel(project, "Initial version")).version, 0);
    for (const historyResult of [
      { type: "error", message: "fixture-secret", updates: { updates: [] } },
      { type: "success", updates: {} },
      { type: "success", updates: { updates: [{ toV: -1 }] } },
      { type: "success", updates: { updates: [{ toV: "42" }] } },
      { type: "success", updates: { updates: [{ toV: 1.5 }] } },
    ]) {
      await set({ historyResult });
      await assert.rejects(createHistoryLabel(project, "Draft"), /未确认/);
      assert(!(await state()).events.some((event: { method: string }) => event.method === "createLabel"));
    }
  });

  await t.test("uncertain creation is not retried and errors expose no upstream diagnostics", async () => {
    await set({ throw: "createLabel" });
    await assert.rejects(createHistoryLabel(project, "Draft"), error => {
      assert(error instanceof Error); assert.match(error.message, /先刷新标签列表/);
      for (const secret of ["fixture-secret", "fixture-cookie", "fixture-password", "Cookie:"]) assert(!error.message.includes(secret));
      return true;
    });
    assert.equal((await state()).events.filter((event: { method: string }) => event.method === "createLabel").length, 1);
    await set({ throw: "getLabels" });
    await assert.rejects(listHistoryLabels(project), /无法读取.*History/);
    assert.equal((await state()).events.filter((event: { method: string }) => event.method === "getLabels").length, 1);
  });

  await t.test("rejects error results, malformed labels and mismatched creation confirmations", async () => {
    for (const listResult of [
      { type: "error", labels: [], message: "fixture-secret" },
      { type: "success", labels: {} },
      { type: "success", labels: [null] },
      { type: "success", labels: [{ id: "../bad", comment: "Draft", version: 1 }] },
      { type: "success", labels: [{ id: labelId, comment: "Draft", version: -1 }] },
      { type: "success", labels: [{ id: labelId, comment: "bad\nlabel", version: 1 }] },
      { type: "success", labels: [{ id: labelId, comment: "Draft", version: 1 }, { id: labelId, comment: "Duplicate", version: 2 }] },
      { type: "success", labels: Array.from({ length: 10001 }, (_, index) => ({ id: index.toString(16).padStart(24, "0"), comment: "Draft", version: index })) },
    ]) {
      await set({ listResult }); await assert.rejects(listHistoryLabels(project), /无法读取.*History/);
    }
    for (const createResult of [
      { type: "success", labels: [] },
      { type: "success", labels: [{ id: labelId, comment: "Different name", version: 42 }] },
      { type: "success", labels: [{ id: labelId, comment: "Draft", version: 41 }] },
    ]) {
      await set({ createResult }); await assert.rejects(createHistoryLabel(project, "Draft"), /未确认/);
      assert.equal((await state()).events.filter((event: { method: string }) => event.method === "createLabel").length, 1);
    }
  });
});
