import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, writeFile, rm, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { PullManager, readPullHistory } from "../server/pull.ts";
import type { Project } from "../shared/contracts.ts";
import type { Snapshot } from "../server/archive.ts";

const execute = promisify(execFile);
type RemoteChange = { path: string; before: Buffer | undefined; after: Buffer | undefined };
type WriteResult = { applied: string[]; failure: { path: string; message: string } | null };

await test("manual Overleaf push", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-push-test-"));
  t.after(() => rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  async function put(root: string, path: string, content: string) {
    await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), content);
  }
  async function fixture(name: string) {
    const root = join(temporary, name);
    await put(root, ".overleaf/settings.json", JSON.stringify({ uri: "overleaf-workshop://www.overleaf.com/Paper?project=0123456789abcdef01234567", serverUrl: "https://www.overleaf.com/", projectName: "Paper" }));
    return root;
  }
  function remote(files: Record<string, string>, customWrite?: (changes: RemoteChange[], current: Snapshot) => Promise<WriteResult>) {
    const current: Snapshot = new Map(Object.entries(files).map(([path, content]) => [path, Buffer.from(content)]));
    const writes: RemoteChange[][] = [];
    const manager = new PullManager({
      download: async () => new Map([...current].map(([path, content]) => [path, Buffer.from(content)])),
      write: async (_project: Project, changes: RemoteChange[]): Promise<WriteResult> => {
        writes.push(changes);
        if (customWrite) return customWrite(changes, current);
        const applied: string[] = [];
        for (const change of changes) {
          assert.deepEqual(current.get(change.path), change.before, "Push must compare against the actual remote version");
          if (change.after === undefined) current.delete(change.path); else current.set(change.path, Buffer.from(change.after));
          applied.push(change.path);
        }
        return { applied, failure: null };
      },
    });
    return { manager, current, writes };
  }
  async function initialize(manager: PullManager, root: string) {
    const plan = await manager.preview(root); await manager.apply(root, plan.token);
  }
  const text = (root: string, path: string) => readFile(join(root, path), "utf8");
  const gitShow = async (root: string, repository: string, commit: string, path: string) => (await execute("git", [`--git-dir=${repository}`, "show", `${commit}:${path}`], { cwd: root })).stdout;

  await t.test("Push uploads only selected local additions, edits and deletions and records remote before/after snapshots", async () => {
    const root = await fixture("selected");
    const source = remote({ "edit.tex": "base edit", "delete.tex": "base delete", "unselected.tex": "base unselected", "remote.tex": "base remote" });
    await initialize(source.manager, root);
    await put(root, "edit.tex", "local edit"); await put(root, "new.tex", "local new");
    await put(root, "unselected.tex", "local unselected"); await unlink(join(root, "delete.tex"));
    source.current.set("remote.tex", Buffer.from("remote-only edit"));
    source.current.set("remote-new.tex", Buffer.from("remote-only addition"));
    const plan = await source.manager.previewPush(root);
    assert.equal(plan.operation, "push");
    for (const path of ["remote.tex", "remote-new.tex"]) assert.equal(plan.changes.find(change => change.path === path)?.kind, "remote");
    const result = await source.manager.applyPush(root, plan.token, ["edit.tex", "new.tex", "delete.tex"]);
    assert.equal(result.operation, "push"); assert.equal(result.status, "complete"); assert.equal(result.applied, 3);
    assert.equal(source.current.get("edit.tex")?.toString(), "local edit"); assert.equal(source.current.get("new.tex")?.toString(), "local new");
    assert(!source.current.has("delete.tex")); assert.equal(source.current.get("unselected.tex")?.toString(), "base unselected");
    assert.equal(source.current.get("remote.tex")?.toString(), "remote-only edit");
    assert.deepEqual(source.writes.flat().map(change => change.path).sort(), ["delete.tex", "edit.tex", "new.tex"]);
    assert.equal(await text(root, "edit.tex"), "local edit"); assert.equal(await text(root, "unselected.tex"), "local unselected");
    assert.equal(await text(root, "remote.tex"), "base remote");
    await assert.rejects(text(root, "delete.tex"), { code: "ENOENT" }); await assert.rejects(text(root, "remote-new.tex"), { code: "ENOENT" });
    assert.equal(await gitShow(root, result.repository, result.before, "edit.tex"), "base edit");
    assert.equal(await gitShow(root, result.repository, result.before, "delete.tex"), "base delete");
    assert.equal(await gitShow(root, result.repository, result.after!, "edit.tex"), "local edit");
    assert.equal(await gitShow(root, result.repository, result.after!, "new.tex"), "local new");
    assert.equal(await gitShow(root, result.repository, result.after!, "remote.tex"), "remote-only edit");
    const next = await source.manager.previewPush(root);
    assert.equal(next.changes.find(change => change.path === "unselected.tex")?.kind, "update");
    assert(!next.changes.some(change => ["edit.tex", "new.tex", "delete.tex"].includes(change.path)));
  });

  await t.test("keeping local content during Pull makes it eligible for a later explicit Push", async () => {
    const root = await fixture("keep-local"); const source = remote({ "main.tex": "base" });
    await initialize(source.manager, root); await put(root, "main.tex", "chosen local edit");
    source.current.set("main.tex", Buffer.from("different remote edit"));
    const pull = await source.manager.preview(root); assert.equal(pull.changes[0].kind, "conflict");
    const kept = await source.manager.apply(root, pull.token, { keepLocal: ["main.tex"] });
    assert.equal(kept.keptLocal, 1); assert.equal(kept.applied, 0);
    assert.equal(await text(root, "main.tex"), "chosen local edit");
    assert.equal(source.current.get("main.tex")?.toString(), "different remote edit"); assert.equal(source.writes.length, 0);
    const push = await source.manager.previewPush(root);
    assert.deepEqual(push.changes, [{ path: "main.tex", kind: "update" }]); assert.equal(push.conflicts, 0);
    await source.manager.applyPush(root, push.token, ["main.tex"]);
    assert.equal(source.current.get("main.tex")?.toString(), "chosen local edit");
    assert.equal(await text(root, "main.tex"), "chosen local edit");
  });

  await t.test("changed local or remote contents invalidate a Push preview before any write", async () => {
    for (const side of ["local", "remote"] as const) {
      const root = await fixture(`stale-${side}`); const source = remote({ "main.tex": "base" });
      await initialize(source.manager, root); await put(root, "main.tex", "local preview edit");
      const plan = await source.manager.previewPush(root);
      if (side === "local") await put(root, "main.tex", "newer local edit");
      else source.current.set("main.tex", Buffer.from("newer remote edit"));
      await assert.rejects(source.manager.applyPush(root, plan.token, ["main.tex"]), /变化|失效/);
      assert.equal(source.writes.length, 0);
      assert.equal(await text(root, "main.tex"), side === "local" ? "newer local edit" : "local preview edit");
      assert.equal(source.current.get("main.tex")?.toString(), side === "remote" ? "newer remote edit" : "base");
    }
  });

  await t.test("Push rejects conflicts, remote-only paths and unlisted paths instead of forcing them", async () => {
    const root = await fixture("invalid-selection"); const source = remote({ "conflict.tex": "base", "remote.tex": "base remote" });
    await initialize(source.manager, root); await put(root, "conflict.tex", "local edit"); await put(root, "safe.tex", "safe addition");
    source.current.set("conflict.tex", Buffer.from("remote conflict")); source.current.set("remote.tex", Buffer.from("remote-only edit"));
    for (const path of ["conflict.tex", "remote.tex", "unlisted.tex"]) {
      const plan = await source.manager.previewPush(root);
      assert.equal(plan.changes.find(change => change.path === "conflict.tex")?.kind, "conflict");
      await assert.rejects(source.manager.applyPush(root, plan.token, ["safe.tex", path]));
      assert.equal(source.writes.length, 0); assert(!source.current.has("safe.tex"));
    }
    assert.equal(await text(root, "conflict.tex"), "local edit"); assert.equal(source.current.get("conflict.tex")?.toString(), "remote conflict");
  });

  await t.test("partial remote failure records only successful paths and preserves a recoverable before snapshot", async () => {
    const root = await fixture("partial-failure");
    const source = remote({ "a.tex": "old a", "b.tex": "old b" }, async (changes, current) => {
      const first = changes[0];
      if (first.after === undefined) current.delete(first.path); else current.set(first.path, Buffer.from(first.after));
      return { applied: [first.path], failure: { path: changes[1].path, message: "simulated remote failure" } };
    });
    await initialize(source.manager, root); await put(root, "a.tex", "new a"); await put(root, "b.tex", "new b");
    const plan = await source.manager.previewPush(root);
    await assert.rejects(source.manager.applyPush(root, plan.token, ["a.tex", "b.tex"]), /simulated remote failure|失败|部分/);
    const history = await readPullHistory(root);
    assert(history); assert.equal(history.operation, "push"); assert.equal(history.status, "failed"); assert.equal(history.applied, 1);
    assert.equal(await gitShow(root, history.repository, history.before, "a.tex"), "old a");
    assert.equal(await gitShow(root, history.repository, history.before, "b.tex"), "old b");
    assert.equal(source.current.get("a.tex")?.toString(), "new a"); assert.equal(source.current.get("b.tex")?.toString(), "old b");
    assert.equal(await text(root, "a.tex"), "new a"); assert.equal(await text(root, "b.tex"), "new b");
    const remaining = await source.manager.previewPush(root);
    assert.deepEqual(remaining.changes, [{ path: "b.tex", kind: "update" }]); assert.equal(remaining.conflicts, 0);
  });

  await t.test("a failed remote Git backup prevents Push without modifying local or remote files", async () => {
    const root = await fixture("backup-failure"); const source = remote({ "main.tex": "remote base" });
    await initialize(source.manager, root); await put(root, "main.tex", "local edit");
    const plan = await source.manager.previewPush(root);
    const previousPath = process.env.PATH;
    try {
      process.env.PATH = join(root, "no-executables");
      await assert.rejects(source.manager.applyPush(root, plan.token, ["main.tex"]), /Git|快照/);
    } finally {
      if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    }
    assert.equal(source.writes.length, 0); assert.equal(source.current.get("main.tex")?.toString(), "remote base");
    assert.equal(await text(root, "main.tex"), "local edit");
  });
});
