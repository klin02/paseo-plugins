import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { listProjects } from "../server/projects.ts";

const id = "0123456789abcdef01234567";
const server = "https://overleaf.example/";
const FAKE = String.raw`
import { readFile, writeFile } from 'node:fs/promises';
export async function o() {
  const request = JSON.parse(await readFile(process.env.PASEO_OVERLEAF_PROJECT_FIXTURE, 'utf8'));
  const events = [];
  const save = () => writeFile(process.env.PASEO_OVERLEAF_PROJECT_EVENTS, JSON.stringify(events));
  events.push({ method: 'connect', argv: process.argv }); await save();
  return {
    async attachReplica() { throw new Error('project listing must not attach a replica'); },
    async openProject() { throw new Error('project listing must not open a writable project'); },
    async callServer(server, operation, args) {
      events.push({ method: 'callServer', server, operation, args }); await save();
      if (request.throw) { console.error('Cookie: fixture-cookie Password: fixture-password'); throw new Error('fixture-cookie fixture-password'); }
      return request.result;
    },
    close() { events.push({ method: 'close' }); return save(); },
  };
}
`;

await test("account project discovery uses a read-only LeafRelay call and returns public metadata", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-projects-"));
  const names = ["LEAFRELAY_HOME", "LEAFRELAY_CONFIG", "LEAFRELAY_COOKIE", "PATH", "PASEO_OVERLEAF_PROJECT_FIXTURE", "PASEO_OVERLEAF_PROJECT_EVENTS"] as const;
  const previous = new Map(names.map(name => [name, process.env[name]]));
  t.after(async () => {
    for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(temporary, { recursive: true, force: true });
  });
  const dist = join(temporary, "package", "dist"), bin = join(temporary, "bin");
  const config = join(temporary, "config.json"), fixture = join(temporary, "fixture.json"), events = join(temporary, "events.json");
  await mkdir(dist, { recursive: true }); await mkdir(bin);
  await writeFile(join(dist, "..", "package.json"), JSON.stringify({ name: "leafrelay", version: "0.2.10", type: "module" }));
  await writeFile(join(dist, "cli.js"), "#!/usr/bin/env node\n", { mode: 0o700 });
  await writeFile(join(dist, "serve-fixture.js"), FAKE);
  await symlink(join(dist, "cli.js"), join(bin, "leafrelay"));
  process.env.PATH = `${bin}${delimiter}${previous.get("PATH") ?? ""}`;
  process.env.LEAFRELAY_CONFIG = config; delete process.env.LEAFRELAY_COOKIE;
  process.env.PASEO_OVERLEAF_PROJECT_FIXTURE = fixture; process.env.PASEO_OVERLEAF_PROJECT_EVENTS = events;
  const session = { version: 1, servers: { "overleaf.example": { url: server, identity: { cookies: "fixture-cookie", csrfToken: "fixture-csrf" } } } };
  const result = async (value: unknown) => writeFile(fixture, JSON.stringify({ result: value }));
  await writeFile(config, JSON.stringify(session), { mode: 0o600 });

  await t.test("requires a saved session at the complete origin before contacting LeafRelay", async () => {
    await assert.rejects(listProjects("http://overleaf.example/"), /请先登录/);
    await assert.rejects(listProjects("https://missing.example/"), /请先登录/);
    await assert.rejects(listProjects("https://overleaf.example/subpath"), /服务地址/);
    await assert.rejects(readFile(events), { code: "ENOENT" });
  });

  await t.test("rejects an environment Cookie override before attributing projects to a saved account", async () => {
    process.env.LEAFRELAY_COOKIE = "other-account-cookie";
    try {
      await assert.rejects(listProjects(server), error => {
        assert(error instanceof Error); assert.match(error.message, /LEAFRELAY_COOKIE/); assert(!error.message.includes("other-account-cookie")); return true;
      });
      await assert.rejects(readFile(events), { code: "ENOENT" });
    } finally { delete process.env.LEAFRELAY_COOKIE; }
  });

  await t.test("lists only project identifiers, names, timestamps, and derived URLs", async () => {
    await result({ type: "success", projects: [{ id, name: "论文 with spaces", cookie: "fixture-cookie", password: "fixture-password", token: "fixture-token", arbitrary: { secret: "hidden" } }] });
    assert.deepEqual(await listProjects(server), [{ id, name: "论文 with spaces", lastUpdated: null, serverUrl: server, url: `${server}project/${id}` }]);
    const recorded = JSON.parse(await readFile(events, "utf8"));
    assert.deepEqual(recorded.filter((event: { method: string }) => event.method === "callServer"), [{ method: "callServer", server, operation: "getProjectsJson", args: [] }]);
    assert(recorded.some((event: { method: string }) => event.method === "close"));
    assert(!JSON.stringify(recorded[0].argv).includes("fixture-cookie"));
  });

  await t.test("sorts projects by last modification from newest to oldest", async () => {
    const rows = [
      { id: "000000000000000000000001", name: "Oldest", lastUpdated: "2026-11-01T00:00:00Z" },
      { id: "000000000000000000000002", name: "Newest", lastUpdated: "2026-11-14T12:00:00Z" },
      { id: "000000000000000000000003", name: "Middle", lastUpdated: "2026-11-10T00:00:00Z" },
    ];
    await result({ type: "success", projects: rows });
    assert.deepEqual((await listProjects(server)).map(project => project.name), ["Newest", "Middle", "Oldest"]);
  });

  await t.test("keeps upstream order for equal dates and places undated projects last", async () => {
    await result({ type: "success", projects: [
      { id: "000000000000000000000001", name: "Missing date" },
      { id: "000000000000000000000002", name: "Same instant first", lastUpdated: "2026-11-14T12:00:00Z" },
      { id: "000000000000000000000003", name: "Invalid date", lastUpdated: "invalid" },
      { id: "000000000000000000000004", name: "Same instant second", lastUpdated: "2026-11-14T20:00:00+08:00" },
      { id: "000000000000000000000005", name: "Non-string date", lastUpdated: 42 },
    ] });
    assert.deepEqual((await listProjects(server)).map(project => project.name), ["Same instant first", "Same instant second", "Missing date", "Invalid date", "Non-string date"]);
  });

  await t.test("bound date lookup ignores malformed unbound rows before validation", async () => {
    await result({ type: "success", projects: [
      { id, name: "Bound paper", lastUpdated: "2026-11-14T12:00:00Z" },
      null,
      { id: "abcdefabcdefabcdefabcdef", name: 42 },
      { id: "abcdefabcdefabcdefabcdef", name: "duplicate unbound", lastUpdated: "invalid" },
    ] });
    assert.deepEqual(await listProjects(server, [id]), [{ id, name: "Bound paper", lastUpdated: "2026-11-14T12:00:00.000Z", serverUrl: server, url: `${server}project/${id}` }]);
    await assert.rejects(listProjects(server), /无法读取.*项目列表/);
    await assert.rejects(listProjects(server, ["../invalid"]), /无效.*项目 ID/);
    await result({ type: "success", projects: [] });
    assert.deepEqual(await listProjects(server, []), []);
  });

  await t.test("accepts an account with no projects", async () => {
    await result({ type: "success", projects: [] });
    assert.deepEqual(await listProjects(server), []);
  });

  await t.test("does not expose upstream cookies, passwords, or diagnostics on failure", async () => {
    await writeFile(fixture, JSON.stringify({ throw: true }));
    await assert.rejects(listProjects(server), error => {
      assert(error instanceof Error); assert.match(error.message, /无法读取.*项目列表/);
      for (const secret of ["fixture-cookie", "fixture-password", "Cookie:", "Password:"]) assert(!error.message.includes(secret));
      return true;
    });
  });

  await t.test("rejects server error results and malformed project rows", async () => {
    const invalid = [
      { type: "error", message: "fixture-cookie", projects: [] },
      { type: "success", projects: {} },
      { type: "success", projects: [null] },
      { type: "success", projects: [{ id: "../escape", name: "unsafe" }] },
      { type: "success", projects: [{ id, name: 42 }] },
      { type: "success", projects: [{ id, name: "x".repeat(1001) }] },
      { type: "success", projects: [{ id, name: "first" }, { id, name: "duplicate" }] },
    ];
    for (const value of invalid) {
      await result(value);
      await assert.rejects(listProjects(server), error => {
        assert(error instanceof Error); assert.match(error.message, /无法读取.*项目列表/); assert(!error.message.includes("fixture-cookie")); return true;
      });
    }
  });

  await t.test("refuses project lists beyond the 10000-project bound", async () => {
    await result({ type: "success", projects: Array.from({ length: 10001 }, (_, index) => ({ id: index.toString(16).padStart(24, "0"), name: "project" })) });
    await assert.rejects(listProjects(server), /无法读取.*项目列表/);
  });
});
