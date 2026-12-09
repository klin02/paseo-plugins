import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm, lstat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { AutomaticPull } from "../server/automatic.ts";
import { writeMode, type PullManager } from "../server/pull.ts";
import type { PullHistory, PullPreview } from "../shared/contracts.ts";

const preview = (values: Partial<PullPreview> = {}): PullPreview => ({
  token: randomUUID(), createdAt: new Date().toISOString(), operation: "pull",
  changes: [], autoReady: 0, needsReview: 0, total: 0, ready: 0, conflicts: 0, localOnly: 0, unchanged: 0,
  ...values,
});
const history: PullHistory = { repository: "fixture.git", before: "a".repeat(40), after: "b".repeat(40), at: new Date().toISOString(), status: "complete", applied: 1, conflicts: 0, operation: "pull", keptLocal: 0 };
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 3000;
  while (!await check()) { if (Date.now() > deadline) assert.fail("Timed out waiting for automatic Pull state"); await delay(5); }
}

await test("automatic Pull scheduler", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-auto-"));
  const runners: AutomaticPull[] = [];
  t.after(async () => { await Promise.all(runners.map(runner => runner.dispose())); await rm(temporary, { recursive: true, force: true }); });
  async function fixture(name: string) {
    const root = join(temporary, name); await mkdir(join(root, ".overleaf"), { recursive: true });
    await writeMode(root, "auto-pull"); return root;
  }
  function make(name: string, pulls: Pick<PullManager, "preview" | "apply">, options: Partial<ConstructorParameters<typeof AutomaticPull>[0]> = {}) {
    const runner = new AutomaticPull({
      pulls, registryPath: join(temporary, "registry", name, "automatic.json"), intervalMs: 30,
      exclusive: async (_root, operation) => operation(), ...options,
    });
    runners.push(runner); return runner;
  }

  await t.test("only additions are automatically applied without approval arguments; updates remain pending", async () => {
    const root = await fixture("additions"); let reads = 0;
    const pending = preview({ changes: [{ path: "existing.tex", kind: "update" }, { path: "deleted.tex", kind: "delete" }, { path: "conflict.tex", kind: "conflict" }], total: 3, ready: 2, needsReview: 3, conflicts: 1 });
    const initial = preview({ ...pending, token: randomUUID(), changes: [{ path: "new.tex", kind: "add" }, ...pending.changes], total: 4, ready: 3, autoReady: 1 });
    const applied: unknown[][] = [];
    const runner = make("additions", {
      preview: async () => ++reads === 1 ? initial : pending,
      apply: async (...args) => { applied.push(args); return history; },
    });
    await runner.start(root);
    await until(() => runner.status(root).lastCheckAt !== null);
    assert.deepEqual(applied, [[root, initial.token]], "background tasks must not pass acceptRemote/keepLocal decisions");
    assert.equal(runner.status(root).preview?.needsReview, 3);
    assert.equal(runner.status(root).preview?.autoReady, 0);
    assert.equal(runner.status(root).error, null);
    runner.clearPreview(root);
    assert.equal(runner.status(root).preview, null, "manual operations invalidate cached pending tokens");
    assert.deepEqual(JSON.parse(await readFile(runner.registryPath, "utf8")), { version: 1, roots: [root] });
    assert.equal((await lstat(runner.registryPath)).mode & 0o777, 0o600);
    assert.equal((await lstat(join(runner.registryPath, ".."))).mode & 0o777, 0o700);
    await runner.stop(root);
  });

  await t.test("pending changes never apply; failures remain visible and retry on the configured interval", async () => {
    const root = await fixture("pending-errors"); let calls = 0, writes = 0, fail = false;
    const checks: number[] = [];
    const runner = make("pending-errors", {
      preview: async () => { calls++; checks.push(Date.now()); if (fail) throw new Error("fixture offline"); return preview({ needsReview: 1, total: 1, conflicts: 1, changes: [{ path: "main.tex", kind: "conflict" }] }); },
      apply: async () => { writes++; return history; },
    }, { intervalMs: 40 });
    await runner.start(root); await until(() => calls > 0 && !runner.status(root).running);
    assert.equal(writes, 0); assert.equal(runner.status(root).preview?.needsReview, 1);
    fail = true; await until(() => runner.status(root).error === "fixture offline");
    assert(runner.status(root).lastCheckAt); assert.equal(writes, 0);
    assert(checks[1] - checks[0] >= 35, "failures must not trigger a busy retry loop");
    fail = false; await until(() => calls >= 3 && runner.status(root).error === null);
    assert.equal(writes, 0); await runner.stop(root);
  });

  await t.test("slow checks and repeated starts stay single-flight", async () => {
    const root = await fixture("single-flight"), blocked = gate(); let calls = 0, active = 0, maximum = 0;
    const runner = make("single-flight", {
      preview: async () => { calls++; active++; maximum = Math.max(maximum, active); await blocked.promise; active--; return preview(); },
      apply: async () => history,
    }, { intervalMs: 10 });
    await runner.start(root); await until(() => calls === 1);
    await Promise.all([runner.start(root), runner.start(root)]);
    await delay(35); assert.equal(calls, 1);
    blocked.release(); await until(() => calls >= 2);
    assert.equal(maximum, 1); await runner.stop(root);
  });

  await t.test("stop cancels a queued tick without awaiting its exclusive lock", async () => {
    const root = await fixture("queued-stop"), blocked = gate(); let entered = false, reads = 0;
    const runner = make("queued-stop", {
      preview: async () => { reads++; return preview({ autoReady: 1 }); }, apply: async () => history,
    }, { exclusive: async (_root, operation) => { entered = true; await blocked.promise; return operation(); } });
    await runner.start(root); await until(() => entered);
    await runner.stop(root);
    assert.equal(runner.status(root).enabled, false);
    blocked.release(); await delay(30);
    assert.equal(reads, 0);
    assert.deepEqual(JSON.parse(await readFile(runner.registryPath, "utf8")).roots, []);
  });

  await t.test("stop after a download blocks apply; dispose waits for in-flight checks", async () => {
    const root = await fixture("cancel-download"); let blocked = gate(), reads = 0, writes = 0;
    const runner = make("cancel-download", {
      preview: async () => { reads++; await blocked.promise; return preview({ autoReady: 1 }); },
      apply: async () => { writes++; return history; },
    });
    await runner.start(root); await until(() => reads === 1);
    await runner.stop(root); blocked.release(); await delay(25); assert.equal(writes, 0);
    blocked = gate(); await runner.start(root); await until(() => reads === 2);
    let closed = false; const closing = runner.dispose().then(() => { closed = true; });
    await delay(20); assert.equal(closed, false);
    blocked.release(); await closing; assert.equal(writes, 0);
    assert.equal(runner.status(root).enabled, false);
    assert.deepEqual(JSON.parse(await readFile(runner.registryPath, "utf8")).roots, [root], "disposing preserves explicit opt-in for reload");
  });

  await t.test("restore isolates unavailable roots, preserves their opt-in, and still starts healthy projects", async () => {
    const left = await fixture("restore-left"), right = await fixture("restore-right"), unavailable = await fixture("restore-unavailable");
    const pulls = { preview: async () => preview(), apply: async () => history };
    const first = make("restore", pulls);
    await Promise.all([first.start(left), first.start(right), first.start(unavailable)]);
    assert.deepEqual(JSON.parse(await readFile(first.registryPath, "utf8")).roots, [left, right, unavailable].sort());
    await first.dispose(); await writeMode(right, "pull"); await rm(unavailable, { recursive: true });
    const second = make("restore", pulls);
    await assert.rejects(second.restore(), /有 1 个自动 Pull 目录暂未恢复.*其他有效目录继续运行/);
    await until(() => second.status(left).lastCheckAt !== null);
    assert.equal(second.status(left).enabled, true); assert.equal(second.status(right).enabled, false);
    assert.equal(second.status(unavailable).enabled, false); assert.match(second.status(unavailable).error!, /ENOENT/);
    assert.deepEqual(JSON.parse(await readFile(second.registryPath, "utf8")).roots, [left, unavailable].sort());
    await second.dispose();
    assert.deepEqual(JSON.parse(await readFile(second.registryPath, "utf8")).roots, [left, unavailable].sort(), "dispose retains unavailable registrations for a later retry");
    const third = make("restore", pulls);
    await assert.rejects(third.restore(), /有 1 个自动 Pull 目录暂未恢复/);
    await until(() => third.status(left).lastCheckAt !== null);
    await third.stop(unavailable);
    assert.equal(third.status(unavailable).error, null);
    assert.deepEqual(JSON.parse(await readFile(third.registryPath, "utf8")).roots, [left]);
    await third.stop(left);
  });

  await t.test("mapping identity failures preserve opt-ins and do not block healthy roots during restore", async () => {
    const healthy = await fixture("mapping-healthy"), changed = await fixture("mapping-changed");
    const reads: string[] = [];
    const pulls = { preview: async (root: string) => { reads.push(root); return preview(); }, apply: async () => history };
    const first = make("mapping-restore", pulls);
    await first.start(healthy); await first.start(changed); await first.dispose(); reads.length = 0;
    const validateRoot = async (root: string) => { if (root === changed) throw new Error("project mapping identity changed"); };
    const second = make("mapping-restore", pulls, { validateRoot });
    await assert.rejects(second.restore(), /project mapping identity changed/);
    await until(() => second.status(healthy).lastCheckAt !== null);
    assert.equal(second.status(healthy).enabled, true);
    assert.equal(second.status(changed).enabled, false);
    assert.equal(second.status(changed).error, "project mapping identity changed");
    assert(reads.length > 0); assert(reads.every(root => root === healthy));
    assert.deepEqual(JSON.parse(await readFile(second.registryPath, "utf8")).roots, [healthy, changed].sort());
    await assert.rejects(second.start(changed), /project mapping identity changed/);
    await second.dispose();
    assert.deepEqual(JSON.parse(await readFile(second.registryPath, "utf8")).roots, [healthy, changed].sort());
  });

  await t.test("mapping identity changed during download prevents apply and later reads", async () => {
    const root = await fixture("mapping-download"), blocked = gate();
    let valid = true, reads = 0, writes = 0, checks = 0;
    const runner = make("mapping-download", {
      preview: async () => { reads++; await blocked.promise; return preview({ autoReady: 1 }); },
      apply: async () => { writes++; return history; },
    }, { validateRoot: async () => { checks++; if (!valid) throw new Error("project mapping identity changed"); } });
    await runner.start(root); await until(() => reads === 1);
    valid = false; blocked.release();
    await until(() => runner.status(root).error === "project mapping identity changed");
    const failedChecks = checks;
    await until(() => checks > failedChecks);
    assert.equal(reads, 1); assert.equal(writes, 0);
    assert.equal(runner.status(root).enabled, true, "identity errors preserve opt-in for recovery");
    assert.equal(runner.status(root).preview, null);
    assert.deepEqual(JSON.parse(await readFile(runner.registryPath, "utf8")).roots, [root]);
    await runner.stop(root);
  });

  await t.test("a changed mapping blocks the next scheduled preview without a busy retry loop", async () => {
    const root = await fixture("mapping-next-tick"); let valid = true, reads = 0, checks = 0;
    const runner = make("mapping-next-tick", {
      preview: async () => { reads++; return preview(); }, apply: async () => history,
    }, { intervalMs: 40, validateRoot: async () => { checks++; if (!valid) throw new Error("mapping unavailable"); } });
    await runner.start(root); await until(() => runner.status(root).lastCheckAt !== null && !runner.status(root).running);
    valid = false; const previousReads = reads;
    await until(() => runner.status(root).error === "mapping unavailable");
    const failedChecks = checks;
    await until(() => checks > failedChecks);
    assert.equal(reads, previousReads);
    assert(checks <= failedChecks + 1, "guard failures follow the existing polling interval");
    await runner.stop(root);
  });

  await t.test("malformed/oversized registries and symlinked registry or project metadata are rejected", async () => {
    const root = await fixture("invalid-storage"); let calls = 0;
    const pulls = { preview: async () => { calls++; return preview(); }, apply: async () => history };
    const malformed = make("invalid", pulls); await mkdir(join(malformed.registryPath, ".."), { recursive: true });
    await writeFile(malformed.registryPath, JSON.stringify({ version: 1, roots: Array(21).fill(root) }));
    await assert.rejects(malformed.restore(), /注册格式无效/);
    await writeFile(malformed.registryPath, "x".repeat(256 * 1024 + 1));
    await assert.rejects(malformed.restore(), /注册文件无效或过大/);
    const target = join(temporary, "external-registry.json"); await writeFile(target, JSON.stringify({ version: 1, roots: [root] }));
    await rm(malformed.registryPath); await symlink(target, malformed.registryPath);
    await assert.rejects(malformed.restore(), /注册文件无效/);
    await assert.rejects(malformed.start(root), /注册文件不能是符号链接/);
    const linked = join(temporary, "linked-project"); await symlink(root, linked);
    await assert.rejects(make("linked-root", pulls).start(linked), /目录已变化或含符号链接/);
    const metadataRoot = join(temporary, "linked-metadata"); await mkdir(metadataRoot);
    await symlink(join(root, ".overleaf"), join(metadataRoot, ".overleaf"));
    await assert.rejects(make("linked-metadata", pulls).start(metadataRoot), /项目元数据目录无效/);
    assert.equal(calls, 0);
  });
});
