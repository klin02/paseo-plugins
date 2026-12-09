import assert from "node:assert/strict";
import { test } from "node:test";
import { lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MappingRegistry } from "../server/mappings.ts";
import { createAssociation } from "../server/project.ts";

const projectUrl = (id = "0123456789abcdef01234567") => `https://www.overleaf.com/project/${id}`;
await test("standalone project-directory mappings", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-mappings-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const registryPath = join(temporary, "state", "mappings.json");
  const registry = new MappingRegistry(registryPath);
  await t.test("creates native metadata with ignores and reloads persistent mappings", async () => {
    assert.deepEqual(await registry.list(), []);
    const directory = join(temporary, "papers", "first");
    const mapping = await registry.add({ directory, projectUrl: projectUrl(), projectName: "论文", ignorePatterns: ["scratch/**", "*.log"] });
    assert.equal(mapping.project.name, "论文"); assert.equal(mapping.error, null);
    assert.equal(await registry.resolve(mapping.id), directory);
    assert.deepEqual(await new MappingRegistry(registryPath).list(), [mapping]);
    assert.equal((await lstat(registryPath)).mode & 0o777, 0o600);
    const raw = JSON.parse(await readFile(join(directory, ".overleaf/settings.json"), "utf8"));
    assert.deepEqual(raw.localReplica.settings["ignore-patterns"], ["scratch/**", "*.log"]);
  });
  await t.test("rejects overlaps, duplicate projects and concurrent duplicate registrations", async () => {
    await assert.rejects(registry.add({ directory: join(temporary, "papers"), projectUrl: projectUrl("1123456789abcdef01234567") }), /重叠/);
    await assert.rejects(registry.add({ directory: join(temporary, "papers/first/nested"), projectUrl: projectUrl("1123456789abcdef01234567") }), /重叠/);
    await assert.rejects(registry.add({ directory: join(temporary, "other"), projectUrl: projectUrl() }), /已有目录/);
    const results = await Promise.allSettled([0, 1].map(() => registry.add({ directory: join(temporary, "concurrent"), projectUrl: projectUrl("2123456789abcdef01234567") })));
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  });
  await t.test("imports existing associations without modifying files, checkpoints or ignores", async () => {
    const root = await createAssociation(temporary, "existing", projectUrl("3123456789abcdef01234567"), "现有项目");
    await writeFile(join(root, "main.tex"), "precious paper");
    const settings = await readFile(join(root, ".overleaf/settings.json"));
    await assert.rejects(registry.add({ directory: root, ignorePatterns: ["*.tmp"] }), /保留原有/);
    const mapping = await registry.add({ directory: root });
    assert.equal(mapping.project.name, "现有项目");
    assert.deepEqual(await readFile(join(root, ".overleaf/settings.json")), settings);
    await registry.remove(mapping.id);
    assert.equal(await readFile(join(root, "main.tex"), "utf8"), "precious paper");
    assert.deepEqual(await readFile(join(root, ".overleaf/settings.json")), settings);
    await assert.rejects(registry.resolve(mapping.id), /不存在/);
  });
  await t.test("rejects relative paths, traversal, symlink components and nonempty creation", async () => {
    for (const directory of ["relative", `${temporary}/../escape`, `${temporary}/bad\0name`]) await assert.rejects(registry.add({ directory, projectUrl: projectUrl() }), /绝对目录/);
    const actual = join(temporary, "actual"); await mkdir(actual); await symlink(actual, join(temporary, "alias"));
    await assert.rejects(registry.add({ directory: join(temporary, "alias", "new"), projectUrl: projectUrl("4123456789abcdef01234567") }), /符号链接/);
    await writeFile(join(actual, "main.tex"), "precious");
    await assert.rejects(registry.add({ directory: actual, projectUrl: projectUrl("4123456789abcdef01234567") }), /空目录/);
    assert.equal(await readFile(join(actual, "main.tex"), "utf8"), "precious");
  });
  await t.test("validates ignore exclusions before creating any directory", async () => {
    const directory = join(temporary, "invalid-ignore");
    for (const ignorePatterns of [["!main.tex"], [""], ["bad\0rule"]]) await assert.rejects(registry.add({ directory, projectUrl: projectUrl("5123456789abcdef01234567"), ignorePatterns }), /ignore/);
    await assert.rejects(lstat(directory), { code: "ENOENT" });
  });
  await t.test("reads and atomically saves ignore rules while preserving unrelated metadata and files", async () => {
    const root = join(temporary, "ignore-edit"), manager = new MappingRegistry(join(temporary, "ignore-state.json"));
    const mapping = await manager.add({ directory: root, projectUrl: projectUrl("7123456789abcdef01234567") });
    assert.deepEqual(await manager.readIgnore(mapping.id), []);
    const path = join(root, ".overleaf/settings.json"), original = JSON.parse(await readFile(path, "utf8"));
    original.extra = { preserve: true };
    original.localReplica = { compiler: "xelatex", settings: { existing: "keep", "ignore-patterns": ["old/**"] } };
    await writeFile(path, JSON.stringify(original));
    await mkdir(join(root, ".overleaf/paseo-pull/history.git"), { recursive: true });
    const retained = [join(root, "main.tex"), join(root, ".overleaf/paseo-pull/state.json"), join(root, ".overleaf/paseo-pull/history.git/object")];
    for (const file of retained) await writeFile(file, "unchanged");
    assert.deepEqual(await manager.readIgnore(mapping.id), ["old/**"]);
    await manager.writeIgnore(mapping.id, ["draft/**", "*.tmp"]);
    assert.deepEqual(await new MappingRegistry(manager.registryPath).readIgnore(mapping.id), ["draft/**", "*.tmp"]);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { ...original, localReplica: { ...original.localReplica, settings: { ...original.localReplica.settings, "ignore-patterns": ["draft/**", "*.tmp"] } } });
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    for (const file of retained) assert.equal(await readFile(file, "utf8"), "unchanged");
    await Promise.all([manager.writeIgnore(mapping.id, ["first/**"]), manager.writeIgnore(mapping.id, ["second/**"])]);
    assert.deepEqual(await manager.readIgnore(mapping.id), ["second/**"]);
    await manager.writeIgnore(mapping.id, []); assert.deepEqual(await manager.readIgnore(mapping.id), []);
  });
  await t.test("rejects invalid or malformed ignore lists without overwriting project settings", async () => {
    const manager = new MappingRegistry(join(temporary, "bad-ignore-state.json"));
    const mapping = await manager.add({ directory: join(temporary, "bad-ignore-edit"), projectUrl: projectUrl("8123456789abcdef01234567") });
    const path = join(mapping.root, ".overleaf/settings.json"), original = await readFile(path, "utf8");
    for (const patterns of [["!main.tex"], [""], ["bad\0rule"], Array(501).fill("*.tmp")]) await assert.rejects(manager.writeIgnore(mapping.id, patterns), /ignore/);
    assert.equal(await readFile(path, "utf8"), original);
    for (const localReplica of [null, "invalid", { settings: [] }, { settings: { "ignore-patterns": "*.tmp" } }, { settings: { "ignore-patterns": [1] } }]) {
      const malformed = JSON.stringify({ ...JSON.parse(original), localReplica });
      await writeFile(path, malformed);
      await assert.rejects(manager.readIgnore(mapping.id), /ignore/);
      await assert.rejects(manager.writeIgnore(mapping.id, ["*.log"]), /ignore/);
      assert.equal(await readFile(path, "utf8"), malformed);
    }
    await writeFile(path, original + " ".repeat(1024 * 1024));
    await assert.rejects(manager.readIgnore(mapping.id), /过大/);
    await assert.rejects(manager.writeIgnore(mapping.id, []), /过大/);
  });
  await t.test("ignore operations reject missing or retargeted mappings", async () => {
    const manager = new MappingRegistry(join(temporary, "stale-ignore-state.json"));
    await assert.rejects(manager.readIgnore("missing"), /不存在/);
    await assert.rejects(manager.writeIgnore("missing", []), /不存在/);
    const mapping = await manager.add({ directory: join(temporary, "stale-ignore-edit"), projectUrl: projectUrl("9123456789abcdef01234567") });
    const path = join(mapping.root, ".overleaf/settings.json"), raw = JSON.parse(await readFile(path, "utf8"));
    raw.uri = "overleaf-workshop://www.overleaf.com/other?project=aaaaaaaaaaaaaaaaaaaaaaaa";
    await writeFile(path, JSON.stringify(raw));
    await assert.rejects(manager.readIgnore(mapping.id), /项目已变化/);
    await assert.rejects(manager.writeIgnore(mapping.id, []), /项目已变化/);
  });
  await t.test("fails closed on retargeted metadata while listing other mappings", async () => {
    const mappings = await registry.list(), first = mappings[0];
    const path = join(first.root, ".overleaf/settings.json");
    const raw = JSON.parse(await readFile(path, "utf8"));
    raw.uri = `overleaf-workshop://www.overleaf.com/other?project=ffffffffffffffffffffffff`;
    await writeFile(path, JSON.stringify(raw));
    await assert.rejects(registry.resolve(first.id), /项目已变化/);
    const listed = await registry.list();
    assert.match(listed[0].error!, /项目已变化/); assert.equal(listed[1].error, null);
    await rm(listed[1].root, { recursive: true });
    assert.match((await registry.list())[1].error!, /目录不存在/);
    await registry.remove(first.id);
    assert.equal((await registry.list()).length, 1);
  });
  await t.test("imports healthy automatic roots without altering mode, metadata or unavailable registrations", async () => {
    const path = join(temporary, "migration", "mappings.json"), automatic = join(temporary, "migration", "automatic.json");
    await mkdir(join(temporary, "migration"));
    const root = await createAssociation(temporary, "legacy-auto", projectUrl("6123456789abcdef01234567"), "自动项目");
    const settings = await readFile(join(root, ".overleaf/settings.json"));
    const saved = JSON.stringify({ version: 1, roots: [join(temporary, "unavailable"), root] });
    await writeFile(automatic, saved);
    const migrated = new MappingRegistry(path);
    await migrated.importAutomaticRoots();
    const list = await migrated.list(); assert.equal(list.length, 1); assert.equal(list[0].root, root);
    await migrated.importAutomaticRoots(); assert.equal((await migrated.list()).length, 1);
    assert.deepEqual(await readFile(join(root, ".overleaf/settings.json")), settings);
    assert.equal(await readFile(automatic, "utf8"), saved);
  });
  await t.test("refuses corrupted and symlinked registry files instead of replacing them", async () => {
    const path = join(temporary, "corrupt.json"); await writeFile(path, "{");
    const corrupt = new MappingRegistry(path);
    await assert.rejects(corrupt.list(), /无法读取/);
    await assert.rejects(corrupt.add({ directory: join(temporary, "never-created"), projectUrl: projectUrl() }), /无法读取/);
    assert.equal(await readFile(path, "utf8"), "{");
    await symlink(path, join(temporary, "registry-link.json"));
    await assert.rejects(new MappingRegistry(join(temporary, "registry-link.json")).list(), /无法读取/);
  });
});
