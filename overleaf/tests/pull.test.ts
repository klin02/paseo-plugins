import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PullManager, readMode, writeMode, readPullHistory } from "../server/pull.ts";
import { extractArchive, type Snapshot } from "../server/archive.ts";

const execute = promisify(execFile);
const projectId = "0123456789abcdef01234567";
const snapshot = (files: Record<string, string>): Snapshot => new Map(Object.entries(files).map(([name, content]) => [name, Buffer.from(content)]));

await test("one-way Overleaf pull", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-pull-test-"));
  t.after(() => rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  async function put(root: string, path: string, content: string) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  async function fixture(name: string) {
    const root = join(temporary, name);
    await put(root, ".overleaf/settings.json", JSON.stringify({
      uri: `overleaf-workshop://www.overleaf.com/Paper?project=${projectId}`,
      serverUrl: "https://www.overleaf.com/", projectName: "Paper",
    }));
    return root;
  }
  function remote(files: Record<string, string>) {
    let current = files, downloads = 0;
    return {
      manager: () => new PullManager({ download: async () => { downloads++; return snapshot(current); } }),
      set: (next: Record<string, string>) => { current = next; },
      downloads: () => downloads,
    };
  }
  async function apply(manager: PullManager, root: string) {
    const preview = await manager.preview(root);
    return manager.apply(root, preview.token);
  }
  const text = (root: string, path: string) => readFile(join(root, path), "utf8");
  const git = (root: string, ...args: string[]) => execute("git", ["-c", "user.name=Test", "-c", "user.email=test@localhost", ...args], { cwd: root });

  await t.test("new mappings default to Pull, status is read-only, and two-way mode blocks Pull", async () => {
    const root = await fixture("modes");
    assert.equal(await readMode(root), "pull");
    assert.equal(await readPullHistory(root), null);
    assert.deepEqual(await readdir(join(root, ".overleaf")), ["settings.json"]);
    await writeMode(root, "two-way");
    assert.equal(await readMode(root), "two-way");
    const source = remote({ "main.tex": "remote" });
    await assert.rejects(source.manager().preview(root), /单向 Pull/);
    assert.equal(source.downloads(), 0);
    await writeMode(root, "pull");
    assert.equal(await readMode(root), "pull");
  });

  await t.test("initial download preserves local-only files and records recoverable before/after Git contents", async () => {
    const root = await fixture("initial");
    await put(root, "notes.txt", "local-only notes\n");
    const source = remote(Object.fromEntries([["source/main.tex", "remote paper\n"], ["figures/chart.pdf", "%PDF-figure"], ["constructor", "ordinary filename"], ["__proto__", "another ordinary filename"]]));
    const manager = source.manager();
    const preview = await manager.preview(root);
    assert.equal(preview.ready, 4);
    assert.equal(preview.operation, "pull"); assert.equal(preview.autoReady, 4); assert.equal(preview.needsReview, 0);
    assert.equal(preview.localOnly, 1);
    await assert.rejects(text(root, "source/main.tex"), { code: "ENOENT" });
    const result = await manager.apply(root, preview.token);
    assert.equal(result.status, "complete");
    assert.equal(result.applied, 4);
    assert.equal(await text(root, "source/main.tex"), "remote paper\n");
    assert.equal(await text(root, "constructor"), "ordinary filename");
    assert.equal(await text(root, "__proto__"), "another ordinary filename");
    assert.equal(await text(root, "notes.txt"), "local-only notes\n");
    assert.match(result.before, /^[a-f0-9]{40,64}$/);
    assert.match(result.after!, /^[a-f0-9]{40,64}$/);
    assert.equal((await git(root, `--git-dir=${result.repository}`, "show", `${result.before}:notes.txt`)).stdout, "local-only notes\n");
    assert.equal((await git(root, `--git-dir=${result.repository}`, "show", `${result.after}:source/main.tex`)).stdout, "remote paper\n");
    const historyPaths = (await git(root, `--git-dir=${result.repository}`, "ls-tree", "-r", "--name-only", result.after!)).stdout;
    assert(!historyPaths.includes(".overleaf"));
    assert.deepEqual(await readPullHistory(root), result);
    assert.equal(source.downloads(), 2, "preview and apply only fetch read-only snapshots");
    await assert.rejects(manager.apply(root, preview.token), /预览已失效/);
    manager.dispose();
    const restarted = source.manager();
    const unchanged = await restarted.preview(root);
    assert.equal(unchanged.unchanged, 4); assert.equal(unchanged.conflicts, 0); assert.equal(unchanged.ready, 0);
    source.set(Object.fromEntries([["source/main.tex", "remote paper\n"], ["figures/chart.pdf", "%PDF-figure"], ["constructor", "updated constructor"], ["__proto__", "updated prototype name"]]));
    const updated = await restarted.preview(root);
    assert.deepEqual(updated.changes.filter(change => change.kind !== "local"), [{ path: "__proto__", kind: "update" }, { path: "constructor", kind: "update" }]);
    await restarted.apply(root, updated.token, { acceptRemote: ["__proto__", "constructor"] });
    assert.equal(await text(root, "constructor"), "updated constructor");
    assert.equal(await text(root, "__proto__"), "updated prototype name");
  });

  await t.test("simultaneous local and remote edits remain conflicts while unrelated remote changes still apply", async () => {
    const root = await fixture("conflicts");
    const source = remote({ "main.tex": "base\n" });
    const manager = source.manager(); await apply(manager, root);
    await put(root, "main.tex", "local edit\n");
    await put(root, "draft.txt", "local draft");
    source.set({ "main.tex": "remote edit\n", "new.tex": "remote addition" });
    const preview = await manager.preview(root);
    assert.equal(preview.conflicts, 1); assert.equal(preview.localOnly, 1); assert.equal(preview.ready, 1);
    assert.deepEqual(preview.changes.find(change => change.path === "main.tex"), { path: "main.tex", kind: "conflict" });
    const history = await manager.apply(root, preview.token);
    assert.equal(history.conflicts, 1); assert.equal(history.applied, 1);
    assert.equal(await text(root, "main.tex"), "local edit\n");
    assert.equal(await text(root, "draft.txt"), "local draft");
    assert.equal(await text(root, "new.tex"), "remote addition");
    assert.equal((await manager.preview(root)).conflicts, 1, "skipped conflict must not advance its baseline");
  });

  await t.test("remote deletion removes only unchanged local files and retains modified or local-only files", async () => {
    const root = await fixture("deletion");
    const source = remote({ "clean.tex": "base clean", "dirty.tex": "base dirty" });
    const manager = source.manager(); await apply(manager, root);
    await put(root, "dirty.tex", "local edit"); await put(root, "local.tex", "local only");
    source.set({});
    const preview = await manager.preview(root);
    assert.deepEqual(preview.changes, [
      { path: "clean.tex", kind: "delete" }, { path: "dirty.tex", kind: "conflict" }, { path: "local.tex", kind: "local" },
    ]);
    const history = await manager.apply(root, preview.token, { acceptRemote: ["clean.tex"] });
    await assert.rejects(text(root, "clean.tex"), { code: "ENOENT" });
    assert.equal(await text(root, "dirty.tex"), "local edit");
    assert.equal(await text(root, "local.tex"), "local only");
    assert.equal((await git(root, `--git-dir=${history.repository}`, "show", `${history.before}:clean.tex`)).stdout, "base clean");
  });

  await t.test("automatic Pull adds new files but never modifies or deletes existing files without an explicit decision", async () => {
    const root = await fixture("review-required");
    const source = remote({ "changed.tex": "base", "deleted.tex": "base delete", "conflicted.tex": "base conflict" });
    const manager = source.manager(); await apply(manager, root);
    await writeMode(root, "auto-pull");
    await put(root, "conflicted.tex", "my important edit");
    source.set({ "changed.tex": "remote update", "conflicted.tex": "remote conflict", "new.tex": "remote new" });
    const preview = await manager.preview(root);
    assert.equal(preview.operation, "pull"); assert.equal(preview.autoReady, 1); assert.equal(preview.needsReview, 3);
    const automatic = await manager.apply(root, preview.token);
    assert.equal(automatic.applied, 1);
    assert.equal(await text(root, "new.tex"), "remote new");
    assert.equal(await text(root, "changed.tex"), "base");
    assert.equal(await text(root, "deleted.tex"), "base delete");
    assert.equal(await text(root, "conflicted.tex"), "my important edit");
    const reviewed = await manager.preview(root);
    assert.equal(reviewed.needsReview, 3, "unconfirmed changes must remain pending");
    const explicit = await manager.apply(root, reviewed.token, { acceptRemote: ["changed.tex", "deleted.tex", "conflicted.tex"] });
    assert.equal(explicit.operation, "pull"); assert.equal(explicit.applied, 3);
    assert.equal(await text(root, "changed.tex"), "remote update");
    await assert.rejects(text(root, "deleted.tex"), { code: "ENOENT" });
    assert.equal(await text(root, "conflicted.tex"), "remote conflict");
    assert.equal((await git(root, `--git-dir=${explicit.repository}`, "show", `${explicit.before}:conflicted.tex`)).stdout, "my important edit");
  });

  await t.test("a local file created while Pull refreshes the remote snapshot is preserved instead of replaced", async () => {
    const root = await fixture("concurrent-new-file"); let downloads = 0;
    const manager = new PullManager({ download: async () => {
      downloads++;
      if (downloads === 2) await put(root, "main.tex", "created by editor during Pull");
      return snapshot({ "main.tex": "remote new file" });
    } });
    const preview = await manager.preview(root);
    assert.equal(preview.autoReady, 1);
    await assert.rejects(manager.apply(root, preview.token), /变化/);
    assert.equal(await text(root, "main.tex"), "created by editor during Pull");
  });

  await t.test("saving local files after preview rejects application without replacing either version", async () => {
    const root = await fixture("stale-local"); const source = remote({ "main.tex": "base" });
    const manager = source.manager(); await apply(manager, root);
    source.set({ "main.tex": "remote update" }); const preview = await manager.preview(root);
    await put(root, "main.tex", "edit after preview");
    await assert.rejects(manager.apply(root, preview.token), /本地文件自预览后发生变化/);
    assert.equal(await text(root, "main.tex"), "edit after preview");
    assert.equal((await readPullHistory(root))?.status, "complete");
  });

  await t.test("remote changes after preview invalidate the plan before changing local contents", async () => {
    const root = await fixture("stale-remote"); const source = remote({ "main.tex": "base" });
    const manager = source.manager(); await apply(manager, root);
    source.set({ "main.tex": "preview version" }); const preview = await manager.preview(root);
    source.set({ "main.tex": "newer remote version" });
    await assert.rejects(manager.apply(root, preview.token), /Overleaf 文件自预览后发生变化/);
    assert.equal(await text(root, "main.tex"), "base");
  });

  await t.test("Pull leaves an existing repository HEAD and staged/unstaged changes untouched", async () => {
    const root = await fixture("existing-git");
    await git(root, "init", "--initial-branch=main");
    await put(root, ".gitignore", ".overleaf/\n"); await put(root, "local.tex", "committed");
    await git(root, "add", "--", ".gitignore", "local.tex"); await git(root, "commit", "-m", "Initial paper");
    await put(root, "local.tex", "staged edit"); await git(root, "add", "--", "local.tex");
    await put(root, "local.tex", "unstaged edit");
    const head = (await git(root, "rev-parse", "HEAD")).stdout;
    const index = await readFile(join(root, ".git", "index"));
    const source = remote({ "remote.tex": "download" }); await apply(source.manager(), root);
    assert.equal((await git(root, "rev-parse", "HEAD")).stdout, head);
    assert.deepEqual(await readFile(join(root, ".git", "index")), index);
    assert.equal((await git(root, "show", ":local.tex")).stdout, "staged edit");
    assert.equal(await text(root, "local.tex"), "unstaged edit");
    assert.equal(await text(root, "remote.tex"), "download");
  });

  await t.test("Git snapshot failure aborts before applying downloaded contents", async () => {
    const root = await fixture("git-failure"); const source = remote({ "main.tex": "remote" });
    const manager = source.manager(); const preview = await manager.preview(root);
    await put(root, ".overleaf/paseo-pull/history.git", "not a repository");
    await assert.rejects(manager.apply(root, preview.token), /Git 历史目录无效|无法创建 Git 快照/);
    await assert.rejects(text(root, "main.tex"), { code: "ENOENT" });
    assert.equal(await readPullHistory(root), null);
  });

  await t.test("default and configured ignores keep generated/private files out of Pull and new ignores never delete local files", async () => {
    const root = await fixture("ignores");
    const settingsPath = join(root, ".overleaf", "settings.json");
    const settings = JSON.parse(await readFile(settingsPath, "utf8"));
    settings.localReplica = { settings: { "ignore-patterns": ["private/**"] } };
    await writeFile(settingsPath, JSON.stringify(settings));
    const source = remote({ "main.tex": "base", "main.pdf": "generated", "build.aux": "generated", "private/notes.txt": "private", ".secret": "secret", "figures/diagram.pdf": "figure PDF" });
    const manager = source.manager(); await apply(manager, root);
    assert.equal(await text(root, "figures/diagram.pdf"), "figure PDF");
    for (const path of ["main.pdf", "build.aux", "private/notes.txt", ".secret"]) await assert.rejects(text(root, path), { code: "ENOENT" });
    settings.localReplica.settings["ignore-patterns"].push("main.tex"); await writeFile(settingsPath, JSON.stringify(settings));
    source.set({ "figures/diagram.pdf": "figure PDF" });
    const preview = await manager.preview(root);
    assert(!preview.changes.some(change => change.path === "main.tex"));
    await manager.apply(root, preview.token);
    assert.equal(await text(root, "main.tex"), "base");
  });

  await t.test("a new manager reuses persisted baseline and identifies later remote updates", async () => {
    const root = await fixture("restart"); const source = remote({ "main.tex": "old" });
    const first = source.manager(); await apply(first, root); first.dispose();
    source.set({ "main.tex": "new" }); const second = source.manager();
    const preview = await second.preview(root);
    assert.deepEqual(preview.changes, [{ path: "main.tex", kind: "update" }]);
    await second.apply(root, preview.token, { acceptRemote: ["main.tex"] });
    assert.equal(await text(root, "main.tex"), "new");
  });

  await t.test("ZIP extraction accepts regular source files but rejects traversal, duplicate paths, and symbolic links", async () => {
    const script = String.raw`
import io, json, stat, sys, zipfile
entries = json.loads(sys.argv[1])
output = io.BytesIO()
with zipfile.ZipFile(output, 'w') as archive:
    for name, content, kind in entries:
        entry = zipfile.ZipInfo(name)
        entry.create_system = 3
        entry.external_attr = ((stat.S_IFLNK if kind == 'symlink' else stat.S_IFREG) | 0o644) << 16
        archive.writestr(entry, content)
sys.stdout.buffer.write(output.getvalue())
`;
    const archive = async (entries: string[][]) => (await execute("python3", ["-c", script, JSON.stringify(entries)], { encoding: "buffer" })).stdout;
    const files = await extractArchive(await archive([["source/main.tex", "paper", "file"], [".git/config", "private", "file"]]));
    assert.equal(files.get("source/main.tex")?.toString(), "paper"); assert(!files.has(".git/config"));
    for (const entries of [
      [["../escape.tex", "escape", "file"]], [["/absolute.tex", "escape", "file"]],
      [["source/link.tex", "../../outside", "symlink"]], [["main.tex", "a", "file"], ["main.tex", "b", "file"]],
    ]) await assert.rejects(extractArchive(await archive(entries)), /无法读取项目 ZIP/);
  });

  await t.test("local symlinks and an active external client block Pull before contents are written", async () => {
    const root = await fixture("local-symlink"); const outside = join(temporary, "outside.tex"); await writeFile(outside, "outside");
    await symlink(outside, join(root, "main.tex"));
    const source = remote({ "main.tex": "remote" });
    await assert.rejects(source.manager().preview(root), /符号链接/);
    assert.equal(await readFile(outside, "utf8"), "outside");
    const other = await fixture("active-client"); let downloads = 0;
    const manager = new PullManager({ download: async () => { downloads++; return snapshot({ "main.tex": "remote" }); }, idle: async () => { throw new Error("external client active"); } });
    await assert.rejects(manager.preview(other), /external client active/);
    assert.equal(downloads, 0);
  });
});
