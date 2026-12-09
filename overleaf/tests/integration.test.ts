import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadProject } from "../server/archive.ts";
import { createAssociation } from "../server/project.ts";
import { SyncManager } from "../server/sync.ts";
import { PullManager, readMode, writeMode } from "../server/pull.ts";
const execute = promisify(execFile);

await test("read-only HTTP and mode integration", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-http-"));
  const original = { config: process.env.LEAFRELAY_CONFIG, cookie: process.env.LEAFRELAY_COOKIE, home: process.env.LEAFRELAY_HOME, status: process.env.PASEO_OVERLEAF_TEST_STATUS };
  process.env.LEAFRELAY_CONFIG = join(temporary, "config.json");
  process.env.LEAFRELAY_HOME = join(temporary, "leafrelay-home");
  delete process.env.LEAFRELAY_COOKIE;
  const requests: { method: string; path: string; cookie: string | undefined }[] = [];
  let code = 200, location = "", body: Buffer;
  const server = createServer((req, res) => {
    requests.push({ method: req.method!, path: req.url!, cookie: req.headers.cookie });
    res.writeHead(code, location ? { location } : { "content-type": "application/zip" }); res.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address !== "string");
  const serverUrl = `http://127.0.0.1:${address.port}/`;
  const id = "0123456789abcdef01234567";
  const project = { name: "Paper", id, serverUrl, url: `${serverUrl}project/${id}` };
  t.after(async () => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    const restore = (name: string, value: string | undefined) => value === undefined ? delete process.env[name] : process.env[name] = value;
    restore("LEAFRELAY_CONFIG", original.config); restore("LEAFRELAY_COOKIE", original.cookie); restore("LEAFRELAY_HOME", original.home); restore("PASEO_OVERLEAF_TEST_STATUS", original.status);
    await rm(temporary, { force: true, recursive: true });
  });
  await writeFile(process.env.LEAFRELAY_CONFIG!, JSON.stringify({ version: 1, servers: { [new URL(serverUrl).host]: { url: serverUrl, identity: { cookies: "session=fake-private-cookie" } } } }), { mode: 0o600 });
  const zip = join(temporary, "fixture.zip");
  await execute("python3", ["-c", "import zipfile,sys\nwith zipfile.ZipFile(sys.argv[1],'w') as z: z.writestr('main.tex','remote source')", zip]);
  body = await readFile(zip);

  await t.test("Cookie session download uses exactly one source ZIP GET without write calls", async () => {
    const files = await downloadProject(project);
    assert.equal(files.get("main.tex")?.toString(), "remote source");
    assert.deepEqual(requests, [{ method: "GET", path: `/project/${id}/download/zip`, cookie: "session=fake-private-cookie" }]);
  });
  await t.test("redirects are not followed and auth errors never expose the Cookie", async () => {
    requests.length = 0; code = 302; location = `${serverUrl}unexpected-target`;
    await assert.rejects(downloadProject(project), error => error instanceof Error && /登录/.test(error.message) && !error.message.includes("fake-private-cookie"));
    assert.equal(requests.length, 1); assert(!requests.some(req => req.path === "/unexpected-target"));
    code = 403; location = "";
    await assert.rejects(downloadProject(project), /HTTP 403/);
    code = 200;
  });
  await t.test("saved HTTPS sessions cannot send credentials to an HTTP project origin", async () => {
    const configPath = process.env.LEAFRELAY_CONFIG!;
    const originalConfig = await readFile(configPath);
    const config = JSON.parse(originalConfig.toString());
    config.servers[new URL(serverUrl).host].url = serverUrl.replace("http:", "https:");
    await writeFile(configPath, JSON.stringify(config));
    const count = requests.length;
    await assert.rejects(downloadProject(project), /登录会话/);
    assert.equal(requests.length, count);
    await writeFile(configPath, originalConfig);
  });
  await t.test("HTML login responses and missing sessions fail before touching paper files", async () => {
    const archive = body; body = Buffer.from("<html>login required</html>");
    await assert.rejects(downloadProject(project), /未返回项目 ZIP/); body = archive;
    await writeFile(process.env.LEAFRELAY_CONFIG!, JSON.stringify({ version: 1, servers: {} }));
    const count = requests.length;
    await assert.rejects(downloadProject(project), /登录会话/);
    assert.equal(requests.length, count);
  });

  const executable = join(temporary, "leafrelay");
  await writeFile(executable, `#!/usr/bin/env node\nif(process.argv[2]==='--version') console.log('0.2.10');\nelse if(process.argv[2]==='daemon') console.log(process.env.PASEO_OVERLEAF_TEST_STATUS);\nelse { console.error('unexpected serve'); process.exit(99); }\n`, { mode: 0o700 });
  const manager = new SyncManager(executable); t.after(() => manager.dispose());
  const workspace = join(temporary, "workspace"); await mkdir(workspace);
  const root = await createAssociation(workspace, "paper", project.url);
  process.env.PASEO_OVERLEAF_TEST_STATUS = JSON.stringify({ replicas: [] });
  await t.test("default Pull mode refuses continuous serve and persists explicit two-way selection", async () => {
    assert.equal(await readMode(root), "pull");
    await assert.rejects(manager.start(root), /单向 Pull/);
    assert.equal((await manager.status(root)).phase, "stopped");
    await writeMode(root, "two-way"); assert.equal((await manager.status(root)).mode, "two-way");
    await writeMode(root, "pull");
  });
  await t.test("same project and overlapping directory replicas block Pull, unrelated replicas do not", async () => {
    const replica = { root, projectId: id, serverName: new URL(serverUrl).host };
    process.env.PASEO_OVERLEAF_TEST_STATUS = JSON.stringify({ replicas: [replica] });
    await assert.rejects(manager.assertPullIdle(root, project), /仍有 LeafRelay/);
    process.env.PASEO_OVERLEAF_TEST_STATUS = JSON.stringify({ replicas: [{ ...replica, root: workspace, projectId: "unrelated" }] });
    await assert.rejects(manager.assertPullIdle(root, project), /仍有 LeafRelay/);
    process.env.PASEO_OVERLEAF_TEST_STATUS = JSON.stringify({ replicas: [{ ...replica, root: join(temporary, "other"), projectId: "unrelated" }] });
    await manager.assertPullIdle(root, project);
  });
  await t.test("individually valid snapshots cannot produce an oversized combined project", async () => {
    await writeFile(join(root, "local-only.tex"), "keep local");
    const remote = new Map(Array.from({ length: 10000 }, (_, index) => [`remote-${index}.tex`, Buffer.from("r")]));
    const pulls = new PullManager({ download: async () => remote });
    await assert.rejects(pulls.preview(root), /Pull 后的项目会超过/);
    assert.deepEqual((await readdir(root)).sort(), [".overleaf", "local-only.tex"]);
    assert.equal(await readFile(join(root, "local-only.tex"), "utf8"), "keep local");
    pulls.dispose();
  });
  await t.test("Push preview remains available when only a selected subset fits the remote limit", async () => {
    const partial = await createAssociation(workspace, "partial-push", project.url);
    await writeFile(join(partial, "one.tex"), "one"); await writeFile(join(partial, "two.tex"), "two");
    const remote = new Map(Array.from({ length: 9999 }, (_, index) => [`remote-${index}.tex`, Buffer.from("r")]));
    const pulls = new PullManager({ download: async () => remote });
    const plan = await pulls.previewPush(partial);
    assert.equal(plan.ready, 2);
    assert.deepEqual(plan.changes.filter(change => change.kind === "add").map(change => change.path), ["one.tex", "two.tex"]);
    pulls.dispose();
  });
  await t.test("unparseable daemon status and stale sockets fail closed; missing daemon permits Pull", async () => {
    process.env.PASEO_OVERLEAF_TEST_STATUS = "unexpected status";
    await assert.rejects(manager.assertPullIdle(root, project), /无法解析/);
    process.env.PASEO_OVERLEAF_TEST_STATUS = "LeafRelay daemon is not running.";
    await manager.assertPullIdle(root, project);
    await mkdir(process.env.LEAFRELAY_HOME!, { recursive: true }); await writeFile(join(process.env.LEAFRELAY_HOME!, "daemon.sock"), "stale");
    await assert.rejects(manager.assertPullIdle(root, project), /socket 仍存在/);
  });
});
