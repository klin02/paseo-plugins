import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { inspectProject, resolveDirectory, parseProjectLink, createAssociation } from "../server/project.ts";
import { writeMode } from "../server/pull.ts";
import { SyncManager, redact } from "../server/sync.ts";

await test("LeafRelay wrapper", async t => {
const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-test-"));
const managers: SyncManager[] = [];
t.after(async () => {
  await Promise.all(managers.map(manager => manager.dispose()));
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
function makeManager(...args: ConstructorParameters<typeof SyncManager>) {
  const manager = new SyncManager(...args); managers.push(manager); return manager;
}
const id = "0123456789abcdef01234567";
async function fixture(name: string) {
  const root = join(temporary, name);
  await mkdir(join(root, ".overleaf"), { recursive: true });
  await writeFile(join(root, ".overleaf/settings.json"), JSON.stringify({ uri: `overleaf-workshop://www.overleaf.com/Paper?${encodeURIComponent(`project=${id}&user=abc`)}` }));
  await writeMode(root, "two-way");
  return root;
}
const executable = join(temporary, "leafrelay");
await writeFile(executable, String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
if (process.argv[2] === '--version') { console.log('0.2.10'); process.exit(); }
const root = process.argv[3];
fs.appendFileSync(path.join(root, 'starts'), String(process.pid) + '\n');
if (root.endsWith('exit-error')) { console.error('No login is stored'); process.exit(1); }
if (root.endsWith('hang')) process.on('SIGTERM', () => {});
else process.on('SIGTERM', () => process.exit(0));
process.stdout.write('Replica sample: ac');
setTimeout(() => {
  console.log('tive');
  console.log('Started Paper at ' + root + '.');
  process.stdout.write('Cookie: ');
  setTimeout(() => {
    console.log('split-secret-value');
    console.log('Authorization: Bearer fake-token');
    if (root.endsWith('conflict')) console.error('Conflict in main.tex: simultaneous edits');
    if (root.endsWith('flood')) { for (let i=0;i<300;i++) console.log('event ' + i); }
  }, 20);
}, 30);
setInterval(() => {}, 1000);
`, { mode: 0o700 });
async function until(check: () => Promise<boolean>, description = "condition") {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.fail(`Timed out waiting for ${description}`);
}

await t.test("association parsing matches encoded LeafRelay URI and custom server base", async () => {
  const root = await fixture("association");
  const result = await inspectProject(root);
  assert.deepEqual(result.project, { id, name: "Paper", serverUrl: "https://www.overleaf.com/", url: `https://www.overleaf.com/project/${id}` });
  await writeFile(join(root, ".overleaf/settings.json"), JSON.stringify({ uri: `overleaf-workshop://overleaf.example/Paper?project=${id}`, serverUrl: "https://overleaf.example/latex/", projectName: "论文" }));
  assert.equal((await inspectProject(root)).project?.url, `https://overleaf.example/latex/project/${id}`);
});

await t.test("native association creates only metadata, without requiring a VS Code user id", async () => {
  const base = join(temporary, "native-workspace"); await mkdir(base);
  const root = await createAssociation(base, "papers/new", `https://www.overleaf.com/project/${id}`, "测试论文");
  assert.equal(root, join(base, "papers/new"));
  const project = (await inspectProject(root)).project!;
  assert.equal(project.id, id); assert.equal(project.name, "测试论文");
  const metadata = JSON.parse(await readFile(join(root, ".overleaf/settings.json"), "utf8"));
  assert.equal(metadata.serverName, "www.overleaf.com");
  assert(!metadata.uri.includes("user"));
  assert.deepEqual(await (await import("node:fs/promises")).readdir(root), [".overleaf"]);
});

await t.test("native association rejects nonempty directories and never replaces their contents", async () => {
  const base = join(temporary, "native-existing"); await mkdir(base);
  await writeFile(join(base, "main.tex"), "precious paper");
  await assert.rejects(createAssociation(base, "", `https://www.overleaf.com/project/${id}`), /请选择空目录/);
  assert.equal(await readFile(join(base, "main.tex"), "utf8"), "precious paper");
});

await t.test("native association rejects traversal and symlinks, and arbitrates duplicate requests", async () => {
  const base = join(temporary, "native-paths"); await mkdir(base);
  await assert.rejects(createAssociation(base, "../escape", `https://www.overleaf.com/project/${id}`), /相对子目录/);
  const outside = join(temporary, "native-outside"); await mkdir(outside);
  await symlink(outside, join(base, "link"));
  await assert.rejects(createAssociation(base, "link/paper", `https://www.overleaf.com/project/${id}`), /符号链接/);
  const results = await Promise.allSettled([0, 1].map(() => createAssociation(base, "same", `https://www.overleaf.com/project/${id}`)));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal((await inspectProject(join(base, "same"))).project?.id, id);
});

await t.test("project links preserve self-hosted origins and reject unsupported prefixes, credentials and share URLs", () => {
  assert.deepEqual(parseProjectLink(`https://overleaf.example:8443/project/${id}`), { id, name: id, serverUrl: "https://overleaf.example:8443/", url: `https://overleaf.example:8443/project/${id}` });
  for (const link of [`https://overleaf.example/latex/project/${id}`, "https://www.overleaf.com/read/token", `https://user:secret@example.com/project/${id}`, `https://example.com/project/${id}?token=secret`, `ftp://example.com/project/${id}`]) assert.throws(() => parseProjectLink(link));
});

await t.test("missing and invalid association never creates or edits project files", async () => {
  const root = join(temporary, "unlinked"); await mkdir(root);
  assert.match((await inspectProject(root)).associationError!, /未找到/);
  const manager = makeManager(executable);
  await assert.rejects(manager.start(root), /未找到/);
  await manager.dispose();
  await mkdir(join(root, ".overleaf"));
  await writeFile(join(root, ".overleaf/settings.json"), "{");
  assert.match((await inspectProject(root)).associationError!, /JSON/);
});

await t.test("unsafe server URLs are rejected without returning credentials", async () => {
  const root = await fixture("unsafe");
  for (const serverUrl of ["javascript:alert(1)", "https://user:secret@example.com/", "https://example.com/?token=secret"]) {
    await writeFile(join(root, ".overleaf/settings.json"), JSON.stringify({ uri: `overleaf-workshop://example.com/Paper?project=${id}`, serverUrl }));
    const status = await inspectProject(root);
    assert.equal(status.project, null); assert(!JSON.stringify(status).includes("secret"));
  }
});

await t.test("directory selection rejects traversal, files and symlink escapes", async () => {
  const base = await fixture("workspace"); const outside = await fixture("outside");
  await mkdir(join(base, "source"));
  assert.equal(await resolveDirectory(base, "source"), join(base, "source"));
  await assert.rejects(resolveDirectory(base, "../outside"), /当前工作区/);
  await assert.rejects(resolveDirectory(base, outside), /相对子目录/);
  await symlink(outside, join(base, "escape"));
  await assert.rejects(resolveDirectory(base, "escape"), /当前工作区/);
  await writeFile(join(base, "plain"), "text");
  await assert.rejects(resolveDirectory(base, "plain"), /必须是目录/);
});

await t.test("simultaneous starts share one child; split output, status and secrets are handled", async () => {
  const root = await fixture("normal"); const manager = makeManager(executable, 500);
  try {
    await Promise.all([manager.start(root), manager.start(root), manager.start(root)]);
    await until(async () => (await manager.status(root)).logs.some(l => l.text.includes("[redacted]")));
    const status = await manager.status(root);
    assert.equal(status.phase, "running"); assert.equal(status.syncState, "active"); assert(status.pid);
    assert.equal((await readFile(join(root, "starts"), "utf8")).trim().split("\n").length, 1);
    assert(!JSON.stringify(status).includes("split-secret-value"));
    assert(!JSON.stringify(status).includes("fake-token"));
    await manager.stop(root);
    assert.equal((await manager.status(root)).phase, "stopped");
    assert.equal((await manager.status(root)).pid, null);
    await manager.start(root);
    await until(async () => (await manager.status(root)).phase === "running");
    assert.equal((await readFile(join(root, "starts"), "utf8")).trim().split("\n").length, 2);
  } finally { await manager.dispose(); }
});

await t.test("stop waits for a concurrent pending start and leaves no client running", async () => {
  const root = await fixture("pending-start"); const manager = makeManager(executable, 500);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const probe = manager.cli.bind(manager);
  manager.cli = async () => { await gate; return probe(); };
  const start = manager.start(root);
  const stop = manager.stop(root);
  release();
  await Promise.all([start, stop]);
  assert.equal((await manager.status(root)).phase, "stopped");
  assert.equal((await manager.status(root)).pid, null);
});

await t.test("dispose cancels starts that have not finished validating", async () => {
  const root = await fixture("pending-dispose"); const manager = makeManager(executable, 500);
  const start = manager.start(root);
  const rejected = assert.rejects(start, /正在停止/);
  await manager.dispose(); await rejected;
  assert.equal((await manager.status(root)).phase, "stopped");
});

await t.test("conflicts show paused and keep the client attached", async () => {
  const root = await fixture("conflict"); const manager = makeManager(executable, 500);
  try {
    await manager.start(root);
    await until(async () => (await manager.status(root)).syncState === "paused");
    assert.equal((await manager.status(root)).phase, "running");
  } finally { await manager.dispose(); }
});

await t.test("failed CLI exits become an error and remain retryable", async () => {
  const root = await fixture("exit-error"); const manager = makeManager(executable, 500);
  try {
    await manager.start(root);
    await until(async () => (await manager.status(root)).phase === "error");
    assert.match((await manager.status(root)).error!, /No login/);
    await manager.start(root);
    await until(async () => (await readFile(join(root, "starts"), "utf8")).trim().split("\n").length === 2);
  } finally { await manager.dispose(); }
});

await t.test("a missing or unsupported CLI is actionable without starting synchronization", async () => {
  const root = await fixture("missing-cli");
  const manager = makeManager(join(temporary, "nonexistent"));
  assert.equal((await manager.cli()).available, false);
  await assert.rejects(manager.start(root), /无法运行 LeafRelay/);
  const other = join(temporary, "old-leafrelay");
  await writeFile(other, "#!/usr/bin/env node\nconsole.log('0.2.9');\n", { mode: 0o700 });
  const old = makeManager(other);
  assert.equal((await old.cli()).available, false);
  await assert.rejects(old.start(root), /0.2.10/);
});

await t.test("logs stay bounded and dispose stops every owned client", async () => {
  const root = await fixture("flood"); const other = await fixture("second");
  const manager = makeManager(executable, 500);
  await manager.start(root); await manager.start(other);
  await until(async () => (await manager.status(root)).logs.some(l => l.text === "event 299"));
  assert.equal((await manager.status(root)).logs.length, 160);
  await manager.dispose();
  assert.equal((await manager.status(root)).phase, "stopped");
  assert.equal((await manager.status(other)).phase, "stopped");
  await assert.rejects(manager.start(root), /正在停止/);
});

await t.test("an unresponsive client is killed after the grace period", async () => {
  const root = await fixture("hang"); const manager = makeManager(executable, 300);
  await manager.start(root);
  await until(async () => (await manager.status(root)).phase === "running");
  const before = Date.now();
  await manager.stop(root);
  assert(Date.now() - before < 3000);
  assert.equal((await manager.status(root)).phase, "stopped");
  const pid = Number((await readFile(join(root, "starts"), "utf8")).trim());
  assert.throws(() => process.kill(pid, 0));
  await manager.dispose();
});

await t.test("parent death closes the ownership pipe and stops the CLI client", async () => {
  const root = await fixture("parent-death");
  const module = resolve("server/sync.ts");
  const owner = spawn(process.execPath, ["--input-type=module", "-e", `import { SyncManager } from ${JSON.stringify(module)}; const m = new SyncManager(${JSON.stringify(executable)},500); await m.start(${JSON.stringify(root)}); setInterval(()=>{},1000);`], { stdio: "ignore" });
  let pid: number | undefined;
  try {
    await until(async () => { try { pid = Number((await readFile(join(root, "starts"), "utf8")).trim()); return !!pid; } catch { return false; } });
    owner.kill("SIGKILL");
    await until(async () => { try { process.kill(pid!, 0); return false; } catch { return true; } }, "orphan cleanup");
  } finally { owner.kill("SIGKILL"); if (pid) { try { process.kill(pid, "SIGKILL"); } catch {} } }
});

await t.test("log redaction strips ANSI, control codes, header secrets and URL passwords", () => {
  assert.equal(redact("\u001b[31mCookie: private; other=secret\u001b[0m"), "Cookie: [redacted]");
  assert(!redact("https://user:pass@server/ Bearer abc").includes("pass"));
  assert.equal(redact("Authorization: Bearer abc"), "Authorization: [redacted]");
  assert.equal(redact("x".repeat(5000)).length, 2000);
});

});
