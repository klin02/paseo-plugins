import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { registerHooks } from "node:module";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import type { output as ZodOutput } from "zod";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginServerContext, PluginHandlerContext } from "@getpaseo/plugin/server";
import { associateProject, setSyncMode, syncStatus, syncControl, previewPull, applyPull, fileDifference, previewPush, applyPush, libraryStatus, addMapping, removeMapping, accountLogin, accountLogout, accountProjects, mappingSettings, saveMappingSettings, boundProjectDates, historyLabels, createHistoryLabel } from "../shared/contracts.ts";

const execute = promisify(execFile);
const id = "0123456789abcdef01234567";
const makeFile = (content: string) => ({ type: "doc", data: Buffer.from(content).toString("base64") });
type RemoteState = { files: Record<string, ReturnType<typeof makeFile>>; events: { method: string; path?: string }[] };

const FAKE_BRIDGE = String.raw`
import { readFile, writeFile } from 'node:fs/promises';
export async function o() {
  const path = process.env.PASEO_OVERLEAF_RPC_FIXTURE;
  const state = JSON.parse(await readFile(path, 'utf8'));
  const save = () => writeFile(path, JSON.stringify(state));
  return {
    async attachReplica() { throw new Error('automatic writable replicas are forbidden'); },
    async openProject() { state.events.push({ method: 'openProject' }); await save(); return { projectKey: 'fixture' }; },
    async closeProject() { state.events.push({ method: 'closeProject' }); await save(); },
    close() {},
    async callServer(server, operation, args) {
      if (operation === 'getLabels') {
        state.events.push({ method: operation }); await save();
        return { type: 'success', labels: state.labels ?? [] };
      }
      if (operation === 'proxyToHistoryApiAndGetUpdates') {
        state.events.push({ method: operation }); await save();
        return { type: 'success', updates: { updates: [{ toV: 71 }] } };
      }
      if (operation === 'createLabel') {
        if (args[0] !== '0123456789abcdef01234567' || args[2] !== 71) throw new Error('wrong label target or version');
        const label = { id: 'fedcba987654321001234567', comment: args[1], version: args[2], created_at: '2026-11-15T12:00:00Z', user_id: 'private-user', cookie: 'fixture-secret' };
        state.labels = [label]; state.events.push({ method: operation }); await save();
        return { type: 'success', labels: [label] };
      }
      if (operation !== 'getProjectsJson' || args.length) throw new Error('unexpected server operation');
      state.events.push({ method: 'getProjectsJson' }); await save();
      return { type: 'success', projects: [
        { id: '0123456789abcdef01234567', name: 'RPC paper', lastUpdated: '2026-11-14T12:34:56.000Z', archived: false, trashed: false, cookie: 'fixture-secret-never-return' },
        { id: 'abcdef0123456789abcdef01', name: 'Unbound paper', lastUpdated: '2026-11-13T12:34:56.000Z', archived: false, trashed: false, password: 'fixture-secret-never-return' },
      ] };
    },
    async login({ server, cookie, email, password }) {
      if (password !== undefined && (password !== '  rpc-password  ' || email !== 'paper@example.invalid' || JSON.stringify(process.argv).includes(password))) throw new Error('password was changed or exposed');
      const path = process.env.LEAFRELAY_CONFIG;
      const config = JSON.parse(await readFile(path, 'utf8'));
      config.servers[new URL(server).host] = { url: server, userEmail: email || 'fixture@example.invalid', identity: { cookies: cookie || 'fixture-session=rpc-test', csrfToken: 'fixture-csrf' } };
      await writeFile(path, JSON.stringify(config));
    },
    async removeServer(server) {
      const path = process.env.LEAFRELAY_CONFIG;
      const config = JSON.parse(await readFile(path, 'utf8'));
      delete config.servers[new URL(server).host];
      await writeFile(path, JSON.stringify(config));
    },
    async callProject(_key, operation, args) {
      const name = args[0]; const current = state.files[name];
      state.events.push({ method: operation, path: name });
      if (operation === 'remote.entry') { await save(); return current ? { type: current.type, entity: { _id: name } } : undefined; }
      if (operation === 'remote.read') { await save(); if (!current) throw new Error('missing remote file'); return Buffer.from(current.data, 'base64'); }
      if (operation === 'remote.write') {
        if (current || !(args[1] instanceof Uint8Array)) throw new Error('fixture supports only explicit new-file Push');
        state.files[name] = { type: 'doc', data: Buffer.from(args[1]).toString('base64') }; await save(); return;
      }
      throw new Error('unexpected remote operation ' + operation);
    },
  };
}
`;
const ZIP = String.raw`
import base64, io, json, sys, zipfile
with open(sys.argv[1]) as source:
    state = json.load(source)
output = io.BytesIO()
with zipfile.ZipFile(output, 'w') as archive:
    for name, entry in state['files'].items():
        archive.writestr(name, base64.b64decode(entry['data']))
sys.stdout.buffer.write(output.getvalue())
`;

await test("parsed plugin RPCs preserve the automatic Pull/manual Push boundary", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-rpc-test-"));
  const workspace = join(temporary, "workspace"), home = join(temporary, "leafrelay-home"), bin = join(temporary, "bin");
  const statePath = join(temporary, "remote.json"), configPath = join(home, "config.json");
  const environmentNames = ["LEAFRELAY_HOME", "LEAFRELAY_CONFIG", "LEAFRELAY_COOKIE", "PATH", "PASEO_OVERLEAF_RPC_FIXTURE"] as const;
  const original = new Map(environmentNames.map(name => [name, process.env[name]]));
  let cleanup: (() => void | Promise<void>) | undefined;
  let httpStarted = false;
  const requests: { method: string; url: string; cookie: string }[] = [];
  const http = createServer(async (request, response) => {
    requests.push({ method: request.method ?? "", url: request.url ?? "", cookie: request.headers.cookie ?? "" });
    if (request.method !== "GET" || request.url !== `/project/${id}/download/zip` || request.headers.cookie !== "fixture-session=rpc-test") {
      response.writeHead(403); response.end(); return;
    }
    try {
      const { stdout } = await execute("python3", ["-c", ZIP, statePath], { encoding: "buffer", maxBuffer: 1024 * 1024 });
      response.writeHead(200, { "Content-Type": "application/zip" }); response.end(stdout);
    } catch { response.writeHead(500); response.end(); }
  });
  t.after(async () => {
    try { await cleanup?.(); }
    finally {
      if (httpStarted) await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
      for (const [name, value] of original) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
      await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
  await mkdir(workspace); await mkdir(home); await mkdir(bin);
  await writeFile(statePath, JSON.stringify({ files: { "existing.tex": makeFile("remote existing version"), "new.tex": makeFile("remote new version") }, events: [] } satisfies RemoteState));
  const dist = join(temporary, "leafrelay-package", "dist"); await mkdir(dist, { recursive: true });
  await writeFile(join(dist, "..", "package.json"), JSON.stringify({ name: "leafrelay", version: "0.2.10", type: "module" }));
  await writeFile(join(dist, "cli.js"), String.raw`#!/usr/bin/env node
if (process.argv[2] === '--version') console.log('0.2.10');
else if (process.argv[2] === 'daemon' && process.argv[3] === 'status') console.log(JSON.stringify({ replicas: [] }));
else throw new Error('unexpected CLI command: writable serve must never start');
`, { mode: 0o700 });
  await writeFile(join(dist, "serve-fixture.js"), FAKE_BRIDGE);
  await symlink(join(dist, "cli.js"), join(bin, "leafrelay"));
  await new Promise<void>((resolve, reject) => { http.once("error", reject); http.listen(0, "127.0.0.1", resolve); }); httpStarted = true;
  const address = http.address(); assert(address && typeof address !== "string");
  const serverUrl = `http://127.0.0.1:${address.port}/`;
  await writeFile(configPath, JSON.stringify({ version: 1, servers: { [`127.0.0.1:${address.port}`]: { url: serverUrl, identity: { cookies: "fixture-session=rpc-test", csrfToken: "fixture-csrf" } } } }), { mode: 0o600 });
  process.env.LEAFRELAY_HOME = home; process.env.LEAFRELAY_CONFIG = configPath; delete process.env.LEAFRELAY_COOKIE;
  process.env.PATH = `${bin}${delimiter}${original.get("PATH") ?? ""}`; process.env.PASEO_OVERLEAF_RPC_FIXTURE = statePath;

  type Registration = { contract: PluginRpcContract; handler: (input: unknown, context: PluginHandlerContext) => unknown };
  const registrations = new Map<string, Registration>();
  const fakeServer = { handle(contract: PluginRpcContract, handler: Registration["handler"]) { registrations.set(contract.name, { contract, handler }); } } as unknown as PluginServerContext;
  let forbidWorkspace = false;
  const context = { paseo: { workspaces: { ref(workspaceId: string) { assert(!forbidWorkspace, "standalone actions must not resolve a workspace"); assert.equal(workspaceId, "rpc-workspace"); return { refresh: async () => ({ workspaceDirectory: workspace }) }; } } } } as unknown as PluginHandlerContext;
  // Paseo resolves extensionless plugin imports; reproduce that resolution only while loading the real entry.
  const pluginRoot = new URL("../", import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND" && specifier.startsWith(".") && !/\.(?:[cm]?js|tsx?|json)$/.test(specifier) && context.parentURL?.startsWith(pluginRoot)) return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  } });
  let reloadPlugin: () => void = () => { throw new Error("plugin has not loaded"); };
  try {
    const { default: contribute } = await import("../index.server.ts");
    reloadPlugin = () => { cleanup = contribute(fakeServer); };
    reloadPlugin();
  } finally { hooks.deregister(); }
  async function call<Contract extends PluginRpcContract>(contract: Contract, input: unknown): Promise<ZodOutput<Contract["output"]>> {
    const registered = registrations.get(contract.name); assert(registered, `RPC ${contract.name} was registered`);
    const parsed = registered.contract.input.parse(input);
    return registered.contract.output.parse(await registered.handler(parsed, context)) as ZodOutput<Contract["output"]>;
  }
  const target = { workspaceId: "rpc-workspace", directory: "paper" };
  const root = join(workspace, "paper");
  const readRemote = async () => JSON.parse(await readFile(statePath, "utf8")) as RemoteState;
  async function waitForAutomaticCheck(input: { workspaceId?: string; mappingId?: string; directory?: string } = target) {
    const deadline = Date.now() + 15000;
    let last;
    do {
      last = await call(syncStatus, input);
      if (last.automatic.lastCheckAt && !last.automatic.running) {
        assert.equal(last.automatic.error, null); return last;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    assert.fail(`Automatic Pull did not finish: ${JSON.stringify(last?.automatic)}`);
  }

  let mappingId: string;
  await t.test("automatic mode downloads new files and exposes existing local content as pending review", async () => {
    const associated = await call(associateProject, { ...target, projectUrl: `${serverUrl}project/${id}`, projectName: "RPC paper" });
    assert.equal(associated.mode, "pull"); assert.equal(associated.project?.id, id);
    await writeFile(join(root, "existing.tex"), "precious local existing version");
    const enabled = await call(setSyncMode, { ...target, mode: "auto-pull" });
    assert.equal(enabled.mode, "auto-pull"); assert.equal(enabled.automatic.enabled, true);
    const checked = await waitForAutomaticCheck();
    assert.equal(await readFile(join(root, "new.tex"), "utf8"), "remote new version");
    assert.equal(await readFile(join(root, "existing.tex"), "utf8"), "precious local existing version");
    assert(checked.automatic.preview && checked.automatic.preview.needsReview > 0);
    assert.equal(checked.pullHistory?.operation, "pull"); assert.equal(checked.pullHistory?.applied, 1);
    assert.equal((await readRemote()).events.length, 0, "automatic Pull must not open a writable LeafRelay project");
  });

  await t.test("reviewed Pull and selected Push require explicit RPCs and preserve Git snapshots", async () => {
    const preview = await call(previewPull, target);
    const difference = await call(fileDifference, { ...target, token: preview.token, path: "existing.tex" });
    assert.equal(difference.local, "precious local existing version"); assert.equal(difference.remote, "remote existing version");
    assert.equal(difference.binary, false); assert.equal(difference.truncated, false);
    const pulled = await call(applyPull, { ...target, token: preview.token, acceptRemote: ["existing.tex"] });
    assert.equal(await readFile(join(root, "existing.tex"), "utf8"), "remote existing version");
    assert(pulled.pullHistory); assert.equal(pulled.pullHistory.operation, "pull");
    const before = await execute("git", [`--git-dir=${pulled.pullHistory.repository}`, "show", `${pulled.pullHistory.before}:existing.tex`]);
    assert.equal(before.stdout, "precious local existing version");

    await writeFile(join(root, "upload.tex"), "local upload only after explicit Push");
    await call(setSyncMode, { ...target, mode: "auto-pull" });
    await waitForAutomaticCheck();
    assert.equal((await readRemote()).files["upload.tex"], undefined, "a completed background tick must not upload local additions");
    assert.equal((await readRemote()).events.length, 0);
    const push = await call(previewPush, target);
    assert.equal(push.operation, "push");
    assert.deepEqual(push.changes, [{ path: "upload.tex", kind: "add" }]);
    const pushed = await call(applyPush, { ...target, token: push.token, paths: ["upload.tex"] });
    assert.equal(pushed.pullHistory?.operation, "push"); assert.equal(pushed.pullHistory?.status, "complete");
    const remote = await readRemote();
    assert.equal(Buffer.from(remote.files["upload.tex"].data, "base64").toString(), "local upload only after explicit Push");
    assert.deepEqual(remote.events.filter(event => event.method === "remote.write"), [{ method: "remote.write", path: "upload.tex" }]);
    assert.equal(await readFile(join(root, "upload.tex"), "utf8"), "local upload only after explicit Push");
    assert(requests.length >= 5); assert(requests.every(request => request.method === "GET" && request.cookie === "fixture-session=rpc-test"));
  });

  await t.test("stop disables automatic mode and public RPC schemas reject two-way/start", async () => {
    const stopped = await call(syncControl, { ...target, action: "stop" });
    assert.equal(stopped.mode, "pull"); assert.equal(stopped.automatic.enabled, false); assert.equal(stopped.automatic.running, false);
    await assert.rejects(call(setSyncMode, { ...target, mode: "two-way" }));
    await assert.rejects(call(syncControl, { ...target, action: "start" }));
    const registry = JSON.parse(await readFile(join(home, "paseo-overleaf", "automatic.json"), "utf8"));
    assert.deepEqual(registry.roots, []);
  });

  await t.test("standalone library and absolute-directory association need no workspace", async () => {
    forbidWorkspace = true;
    const library = await call(libraryStatus, {});
    assert.equal(library.startupError, null);
    assert.deepEqual(library.accounts, [{ serverUrl, email: null }]);
    assert.equal(library.mappings.length, 1); assert.equal(library.mappings[0].root, root);
    await call(removeMapping, { mappingId: library.mappings[0].id });
    const events = (await readRemote()).events;
    assert.deepEqual(await call(boundProjectDates, {}), { dates: [], errors: [] });
    assert.deepEqual((await readRemote()).events, events, "bound dates with no mappings must not query any account catalog");
    assert(!JSON.stringify(library).includes("fixture-session"), "library metadata must not expose session cookies");

    const directory = join(temporary, "standalone-paper");
    const newMapping = await call(addMapping, { directory, projectUrl: `${serverUrl}project/abcdef0123456789abcdef01`, projectName: "Standalone paper", ignorePatterns: ["scratch/**"] });
    assert.equal(newMapping.root, directory); assert.equal(newMapping.project.name, "Standalone paper");
    const settings = JSON.parse(await readFile(join(directory, ".overleaf", "settings.json"), "utf8"));
    assert.deepEqual(settings.localReplica.settings["ignore-patterns"], ["scratch/**"]);
    await call(removeMapping, { mappingId: newMapping.id });
    assert.equal(JSON.parse(await readFile(join(directory, ".overleaf", "settings.json"), "utf8")).projectName, "Standalone paper", "removing a mapping must retain its association");

    const imported = await call(addMapping, { directory: root });
    mappingId = imported.id;
    assert.equal(imported.root, root); assert.equal(imported.project.id, id);
    assert.equal((await call(syncStatus, { mappingId })).root, root);
  });

  await t.test("bound project dates expose only registered mappings and library refresh stays local", async () => {
    const before = (await readRemote()).events;
    const downloads = requests.length;
    const library = await call(libraryStatus, {});
    assert.equal(library.mappings.length, 1); assert.equal(library.mappings[0].id, mappingId);
    assert.deepEqual((await readRemote()).events, before, "local library refresh must not query an account project catalog");
    const dates = await call(boundProjectDates, {});
    assert.deepEqual(dates, { dates: [{ mappingId, lastUpdated: "2026-11-14T12:34:56.000Z" }], errors: [] });
    assert(!JSON.stringify(dates).includes("Unbound paper"));
    assert(!JSON.stringify(dates).includes("abcdef0123456789abcdef01"));
    assert(!JSON.stringify(dates).includes("fixture-secret"));
    assert.deepEqual((await readRemote()).events.slice(before.length), [{ method: "getProjectsJson" }], "bound date discovery must not open a project or attach a replica");
    assert.equal(requests.length, downloads, "reading bound dates must not download project archives");
  });

  await t.test("standalone account discovery and password login use no workspace and return no secrets", async () => {
    const projects = await call(accountProjects, { serverUrl });
    assert.deepEqual(projects, [
      { id, name: "RPC paper", serverUrl, url: `${serverUrl}project/${id}`, lastUpdated: "2026-11-14T12:34:56.000Z" },
      { id: "abcdef0123456789abcdef01", name: "Unbound paper", serverUrl, url: `${serverUrl}project/abcdef0123456789abcdef01`, lastUpdated: "2026-11-13T12:34:56.000Z" },
    ]);
    assert(!JSON.stringify(projects).includes("fixture-secret"));
    const config = await readFile(configPath, "utf8");
    await call(accountLogin, { serverUrl, method: "password", email: " paper@example.invalid ", password: "  rpc-password  " });
    const library = await call(libraryStatus, {});
    assert.equal(library.accounts[0].email, "paper@example.invalid");
    const saved = await readFile(configPath, "utf8");
    assert(!saved.includes("rpc-password")); assert(!saved.includes('"password"'));
    assert.equal(JSON.parse(saved).servers[new URL(serverUrl).host].identity.cookies, "fixture-session=rpc-test");
    await writeFile(configPath, config, { mode: 0o600 });
  });

  await t.test("bound project History labels need no workspace or file transfer", async () => {
    const before = await readRemote(), downloads = requests.length;
    const history = await readFile(join(root, ".overleaf", "paseo-pull", "state.json"), "utf8");
    assert.deepEqual(await call(historyLabels, { mappingId }), []);
    const label = await call(createHistoryLabel, { mappingId, comment: "  Source upload  " });
    assert.deepEqual(label, { id: "fedcba987654321001234567", comment: "Source upload", version: 71, createdAt: "2026-11-15T12:00:00.000Z" });
    assert.deepEqual(await call(historyLabels, { mappingId }), [label]);
    await assert.rejects(call(createHistoryLabel, { mappingId, comment: "   " }));
    await assert.rejects(call(createHistoryLabel, { mappingId, comment: "x".repeat(201) }));
    await assert.rejects(call(createHistoryLabel, { mappingId, comment: "bad\nlabel" }));
    await assert.rejects(call(historyLabels, { mappingId: "00000000-0000-4000-8000-000000000000" }), /对应关系不存在/);
    const after = await readRemote();
    assert.deepEqual(after.files, before.files);
    assert.deepEqual(after.events.slice(before.events.length), [{ method: "getLabels" }, { method: "proxyToHistoryApiAndGetUpdates" }, { method: "createLabel" }, { method: "getLabels" }]);
    assert.equal(requests.length, downloads, "tagging must not download project contents");
    assert.equal(await readFile(join(root, ".overleaf", "paseo-pull", "state.json"), "utf8"), history, "tagging must not alter local Git checkpoints");
  });

  await t.test("standalone ignore settings preserve metadata and require automatic Pull to stop", async () => {
    const path = join(root, ".overleaf", "settings.json");
    const original = JSON.parse(await readFile(path, "utf8"));
    original.custom = { preserve: "custom metadata" };
    original.localReplica = { custom: "replica metadata", settings: { customOption: 42 } };
    await writeFile(path, JSON.stringify(original));
    assert.deepEqual(await call(mappingSettings, { mappingId }), { ignorePatterns: [] });
    await call(saveMappingSettings, { mappingId, ignorePatterns: ["scratch/**", "*.draft"] });
    assert.deepEqual(await call(mappingSettings, { mappingId }), { ignorePatterns: ["scratch/**", "*.draft"] });
    const saved = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(saved, { ...original, localReplica: { ...original.localReplica, settings: { ...original.localReplica.settings, "ignore-patterns": ["scratch/**", "*.draft"] } } });
    await assert.rejects(call(saveMappingSettings, { mappingId, ignorePatterns: ["!existing.tex"] }), /ignore|!/i);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), saved);
    await call(setSyncMode, { mappingId, mode: "auto-pull" });
    await waitForAutomaticCheck({ mappingId });
    await assert.rejects(call(saveMappingSettings, { mappingId, ignorePatterns: ["another/**"] }), /请先停止同步/);
    assert.deepEqual(await call(mappingSettings, { mappingId }), { ignorePatterns: ["scratch/**", "*.draft"] });
    await call(syncControl, { mappingId, action: "stop" });
  });

  await t.test("mapping targets reject ambiguous workspace or relative-directory selectors", async () => {
    await assert.rejects(call(syncStatus, { mappingId, workspaceId: "rpc-workspace" }), /不能.*混用/);
    await assert.rejects(call(previewPull, { mappingId, directory: "elsewhere" }), /不能.*混用/);
    await assert.rejects(call(syncStatus, {}), /请选择已有项目对应关系/);
  });

  await t.test("standalone Pull still requires approval before replacing a local file", async () => {
    const state = await readRemote();
    state.files["review.tex"] = makeFile("remote reviewed version");
    await writeFile(statePath, JSON.stringify(state));
    await writeFile(join(root, "review.tex"), "precious standalone local version");
    const plan = await call(previewPull, { mappingId });
    assert(plan.changes.some(change => change.path === "review.tex" && change.kind === "conflict"));
    await call(applyPull, { mappingId, token: plan.token });
    assert.equal(await readFile(join(root, "review.tex"), "utf8"), "precious standalone local version");
    const reviewed = await call(previewPull, { mappingId });
    const pulled = await call(applyPull, { mappingId, token: reviewed.token, acceptRemote: ["review.tex"] });
    assert.equal(await readFile(join(root, "review.tex"), "utf8"), "remote reviewed version");
    assert(pulled.pullHistory);
    const before = await execute("git", [`--git-dir=${pulled.pullHistory.repository}`, "show", `${pulled.pullHistory.before}:review.tex`]);
    assert.equal(before.stdout, "precious standalone local version");

    await writeFile(join(root, "standalone-upload.tex"), "explicit standalone upload");
    const push = await call(previewPush, { mappingId });
    assert(push.changes.some(change => change.path === "standalone-upload.tex" && change.kind === "add"));
    const pushed = await call(applyPush, { mappingId, token: push.token, paths: ["standalone-upload.tex"] });
    assert.equal(pushed.pullHistory?.operation, "push");
    assert.equal(Buffer.from((await readRemote()).files["standalone-upload.tex"].data, "base64").toString(), "explicit standalone upload");
  });

  await t.test("project mappings survive plugin reload without any workspace access", async () => {
    await cleanup?.(); registrations.clear(); reloadPlugin();
    const library = await call(libraryStatus, {});
    assert.equal(library.startupError, null);
    assert.equal(library.mappings.length, 1); assert.equal(library.mappings[0].id, mappingId);
    const status = await call(syncStatus, { mappingId });
    assert.equal(status.project?.id, id); assert.equal(status.mode, "pull");
  });

  await t.test("failed account changes preserve automatic Pull, while a successful same-host protocol switch stops it", async () => {
    await call(setSyncMode, { mappingId, mode: "auto-pull" });
    await waitForAutomaticCheck({ mappingId });
    const config = await readFile(configPath, "utf8");
    const local = await readFile(join(root, "review.tex"), "utf8");
    await assert.rejects(call(accountLogin, { serverUrl, cookie: "invalid=fixture\nInjected: header" }), /Cookie/);
    let status = await call(syncStatus, { mappingId });
    assert.equal(status.mode, "auto-pull"); assert(status.automatic.enabled);
    assert.equal(await readFile(configPath, "utf8"), config);

    process.env.LEAFRELAY_COOKIE = "fixture-external=override";
    try { await assert.rejects(call(accountLogout, { serverUrl }), /LEAFRELAY_COOKIE/); }
    finally { delete process.env.LEAFRELAY_COOKIE; }
    status = await call(syncStatus, { mappingId });
    assert.equal(status.mode, "auto-pull"); assert(status.automatic.enabled);
    assert.equal(await readFile(configPath, "utf8"), config);

    const switchedServer = new URL(serverUrl); switchedServer.protocol = "https:";
    await call(accountLogin, { serverUrl: switchedServer.href, cookie: "fixture-switched=session" });
    status = await call(syncStatus, { mappingId });
    assert.equal(status.mode, "pull"); assert.equal(status.automatic.enabled, false);
    assert.equal(status.automatic.running, false);
    assert.equal((await call(libraryStatus, {})).accounts[0].serverUrl, switchedServer.href);
    assert.equal(await readFile(join(root, "review.tex"), "utf8"), local);
    assert.deepEqual(JSON.parse(await readFile(join(home, "paseo-overleaf", "automatic.json"), "utf8")).roots, []);
    await writeFile(configPath, config, { mode: 0o600 });
  });

  await t.test("duplicate legacy automatic roots cannot block a healthy registered mapping or download outside it", async () => {
    await call(setSyncMode, { mappingId, mode: "auto-pull" });
    await waitForAutomaticCheck({ mappingId });
    await cleanup?.(); registrations.clear();
    const duplicate = join(temporary, "duplicate-paper"), registryPath = join(home, "paseo-overleaf", "automatic.json");
    await mkdir(join(duplicate, ".overleaf"), { recursive: true });
    await writeFile(join(duplicate, ".overleaf", "settings.json"), await readFile(join(root, ".overleaf", "settings.json")));
    await writeFile(join(duplicate, ".overleaf", "paseo.json"), await readFile(join(root, ".overleaf", "paseo.json")));
    await writeFile(registryPath, JSON.stringify({ version: 1, roots: [root, duplicate] }));
    const state = await readRemote(); state.files["recovery-new.tex"] = makeFile("healthy automatic recovery");
    await writeFile(statePath, JSON.stringify(state));
    reloadPlugin();
    const library = await call(libraryStatus, {});
    assert.match(library.startupError ?? "", /重复或重叠/);
    assert.match(library.startupError ?? "", /尚未登记为项目对应关系/);
    assert.equal(library.mappings.length, 1); assert.equal(library.mappings[0].id, mappingId);
    const deadline = Date.now() + 15000;
    let status = await call(syncStatus, { mappingId });
    while ((!status.automatic.lastCheckAt || status.automatic.running) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      status = await call(syncStatus, { mappingId });
    }
    assert(status.automatic.lastCheckAt, "healthy mapping must finish a restored automatic check");
    assert.equal(status.automatic.running, false); assert(status.automatic.enabled);
    assert.equal(await readFile(join(root, "recovery-new.tex"), "utf8"), "healthy automatic recovery");
    await assert.rejects(readFile(join(duplicate, "recovery-new.tex")), { code: "ENOENT" });
    await assert.rejects(readFile(join(duplicate, ".overleaf", "paseo-pull", "state.json")), { code: "ENOENT" });

    await cleanup?.(); registrations.clear();
    await writeFile(registryPath, JSON.stringify({ version: 1, roots: [root] }));
    reloadPlugin();
    assert.equal((await call(libraryStatus, {})).startupError, null);
    await waitForAutomaticCheck({ mappingId });
  });

  await t.test("removing an automatic mapping stops it and preserves local files and Git history", async () => {
    await call(setSyncMode, { mappingId, mode: "auto-pull" });
    const status = await waitForAutomaticCheck({ mappingId });
    assert(status.automatic.enabled); assert(status.pullHistory);
    const history = await readFile(join(root, ".overleaf", "paseo-pull", "state.json"), "utf8");
    const contents = await readFile(join(root, "review.tex"), "utf8");
    await call(removeMapping, { mappingId });
    assert.deepEqual((await call(libraryStatus, {})).mappings, []);
    await assert.rejects(call(syncStatus, { mappingId }), /对应关系不存在/);
    assert.equal(await readFile(join(root, "review.tex"), "utf8"), contents);
    assert.equal(await readFile(join(root, ".overleaf", "paseo-pull", "state.json"), "utf8"), history);
    const automatic = JSON.parse(await readFile(join(home, "paseo-overleaf", "automatic.json"), "utf8"));
    assert.deepEqual(automatic.roots, []);
    assert.equal(JSON.parse(await readFile(join(root, ".overleaf", "paseo.json"), "utf8")).mode, "pull");
    const gitHistory = await execute("git", [`--git-dir=${status.pullHistory.repository}`, "show", `${status.pullHistory.before}:review.tex`]);
    assert.equal(gitHistory.stdout, "remote reviewed version");
  });

});
