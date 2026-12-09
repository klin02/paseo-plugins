import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { projectSchema, type Project } from "../shared/contracts.ts";
import { createAssociation, inspectProject, parseProjectLink } from "./project.ts";

export type Mapping = { id: string; root: string; project: Project; error: string | null };
type StoredMapping = Omit<Mapping, "error">;
type NewMapping = { directory: string; projectUrl?: string; projectName?: string; ignorePatterns?: string[] };
const MAX_MAPPINGS = 100;
const MAX_REGISTRY_BYTES = 1024 * 1024;
const sameProject = (a: Project, b: Project) => a.id === b.id && new URL(a.serverUrl).origin === new URL(b.serverUrl).origin;
const overlaps = (a: string, b: string) => a === b || a.startsWith(b.endsWith(sep) ? b : `${b}${sep}`) || b.startsWith(a.endsWith(sep) ? a : `${a}${sep}`);

function ignorePatterns(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 500 || value.some(pattern => typeof pattern !== "string" || !pattern || pattern.length > 1024 || pattern.startsWith("!") || pattern.includes("\0"))) throw new Error("ignore 仅支持附加排除规则，最多 500 条，不能使用 ! 重新包含文件。");
  return [...value];
}
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function absoluteDirectory(value: string): string {
  if (!isAbsolute(value) || value.includes("\0") || value.length > 4096 || value.split(/[\\/]/).includes("..")) throw new Error("请选择有效的绝对目录，不能包含 .. 路径。");
  return resolve(value);
}
async function directory(path: string, create = false, allowMissing = false): Promise<void> {
  const parent = dirname(path);
  if (parent !== path) await directory(parent, create, allowMissing);
  let info;
  try { info = await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (allowMissing) return;
    if (!create) throw new Error("本地目录不存在。");
    try { await mkdir(path, { mode: 0o700 }); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause; }
    info = await lstat(path);
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("目录不能包含符号链接或普通文件。");
}
async function linkedProject(root: string): Promise<Project> {
  await directory(root);
  if (await realpath(root) !== root) throw new Error("本地目录已变化，请重新添加对应关系。");
  await directory(join(root, ".overleaf"));
  const info = await lstat(join(root, ".overleaf", "settings.json"));
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("项目关联文件不能是符号链接或特殊文件。");
  const { project, associationError } = await inspectProject(root);
  if (!project) throw new Error(associationError ?? "未找到项目关联。");
  const server = new URL(project.serverUrl);
  if (server.pathname !== "/") throw new Error("暂不支持部署在子路径下的 Overleaf 服务器。");
  return project;
}

export class MappingRegistry {
  readonly registryPath: string;
  private queue = Promise.resolve();
  constructor(path?: string) {
    this.registryPath = resolve(path ?? join(process.env.LEAFRELAY_HOME ?? join(homedir(), ".leafrelay"), "paseo-overleaf", "mappings.json"));
  }
  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.then(operation);
    this.queue = task.then(() => {}, () => {});
    return task;
  }
  private async read(): Promise<StoredMapping[]> {
    let raw;
    try {
      await directory(dirname(this.registryPath));
      const info = await lstat(this.registryPath);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_REGISTRY_BYTES) throw new Error("对应关系登记文件无效或过大。");
      raw = JSON.parse(await readFile(this.registryPath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof Error && error.message === "本地目录不存在。") return [];
      throw new Error("无法读取项目对应关系登记，请检查登记文件。");
    }
    if (raw?.version !== 1 || !Array.isArray(raw.mappings) || raw.mappings.length > MAX_MAPPINGS) throw new Error("项目对应关系登记格式无效。");
    const entries: StoredMapping[] = [];
    try {
      for (const item of raw.mappings) {
        if (!item || typeof item.id !== "string" || !/^[a-f0-9-]{36}$/.test(item.id) || typeof item.root !== "string" || absoluteDirectory(item.root) !== item.root) throw new Error();
        const project = projectSchema.parse(item.project), server = new URL(project.serverUrl);
        if (!["http:", "https:"].includes(server.protocol) || server.username || server.password || server.pathname !== "/" || server.search || server.hash) throw new Error();
        if (entries.some(entry => entry.id === item.id || overlaps(entry.root, item.root) || sameProject(entry.project, project))) throw new Error();
        entries.push({ id: item.id, root: item.root, project });
      }
    } catch { throw new Error("项目对应关系登记内容无效。"); }
    return entries;
  }
  private async save(mappings: StoredMapping[]): Promise<void> {
    await directory(dirname(this.registryPath), true);
    try {
      const info = await lstat(this.registryPath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("对应关系登记文件不能是符号链接或特殊文件。");
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const temporary = `${this.registryPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ version: 1, mappings }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      await rename(temporary, this.registryPath);
    } finally { await rm(temporary, { force: true }); }
  }
  private async verify(mapping: StoredMapping): Promise<void> {
    const current = await linkedProject(mapping.root);
    if (!sameProject(current, mapping.project)) throw new Error("目录关联的 Overleaf 项目已变化，请移除后重新添加对应关系。");
  }
  private async find(id: string): Promise<StoredMapping> {
    const mapping = (await this.read()).find(entry => entry.id === id);
    if (!mapping) throw new Error("项目对应关系不存在，请刷新列表。");
    return mapping;
  }
  private async settings(mapping: StoredMapping) {
    await this.verify(mapping);
    const path = join(mapping.root, ".overleaf", "settings.json");
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_REGISTRY_BYTES) throw new Error("项目关联文件无效或过大。");
    const source = await readFile(path, "utf8");
    if (Buffer.byteLength(source) > MAX_REGISTRY_BYTES) throw new Error("项目关联文件过大。");
    const raw: unknown = JSON.parse(source);
    if (!object(raw) || raw.localReplica !== undefined && !object(raw.localReplica)) throw new Error("项目 ignore 配置格式无效，请检查 settings.json。");
    const replica = raw.localReplica;
    if (object(replica) && replica.settings !== undefined && !object(replica.settings)) throw new Error("项目 ignore 配置格式无效，请检查 settings.json。");
    const settings = object(replica) && object(replica.settings) ? replica.settings : {};
    return { path, source, raw, replica: object(replica) ? replica : {}, settings, patterns: ignorePatterns(settings["ignore-patterns"]) };
  }
  async readIgnore(id: string): Promise<string[]> {
    await this.queue;
    return (await this.settings(await this.find(id))).patterns;
  }
  writeIgnore(id: string, patterns: string[]): Promise<void> {
    return this.mutate(async () => {
      const validated = ignorePatterns(patterns);
      const mapping = await this.find(id), metadata = await this.settings(mapping);
      metadata.raw.localReplica = { ...metadata.replica, settings: { ...metadata.settings, "ignore-patterns": validated } };
      const content = JSON.stringify(metadata.raw, null, 2) + "\n";
      if (Buffer.byteLength(content) > MAX_REGISTRY_BYTES) throw new Error("项目关联文件过大。");
      const temporary = `${metadata.path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
        await this.verify(mapping);
        if (await readFile(metadata.path, "utf8") !== metadata.source) throw new Error("项目配置在保存前已变化，请重新读取 ignore 列表。");
        await rename(temporary, metadata.path);
      } finally { await rm(temporary, { force: true }); }
    });
  }
  importAutomaticRoots(): Promise<void> {
    return this.mutate(async () => {
      const entries = await this.read();
      const path = join(dirname(this.registryPath), "automatic.json");
      let raw;
      try {
        await directory(dirname(path));
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_REGISTRY_BYTES) throw new Error();
        raw = JSON.parse(await readFile(path, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof Error && error.message === "本地目录不存在。") return;
        throw new Error("无法导入原有自动 Pull 目录登记，请检查 automatic.json。");
      }
      if (raw?.version !== 1 || !Array.isArray(raw.roots) || raw.roots.length > 100 || raw.roots.some((root: unknown) => typeof root !== "string")) throw new Error("原有自动 Pull 目录登记格式无效。");
      let changed = false;
      const conflicts: string[] = [];
      for (const value of new Set<string>(raw.roots)) {
        if (entries.some(entry => entry.root === value)) continue;
        let root: string, project: Project;
        try { root = absoluteDirectory(value); project = await linkedProject(root); }
        catch { continue; } // Unavailable roots remain in the original automatic registry for recovery.
        if (entries.length >= MAX_MAPPINGS || entries.some(entry => overlaps(entry.root, root) || sameProject(entry.project, project))) { conflicts.push(root); continue; }
        entries.push({ id: randomUUID(), root, project }); changed = true;
      }
      if (changed) await this.save(entries);
      if (conflicts.length) throw new Error(`有 ${conflicts.length} 个原有自动 Pull 目录与项目对应关系重复或重叠，请停止并重新登记：${conflicts.slice(0, 3).join("；")}`);
    });
  }
  async list(): Promise<Mapping[]> {
    await this.queue;
    return Promise.all((await this.read()).map(async mapping => {
      try { await this.verify(mapping); return { ...mapping, error: null }; }
      catch (error) { return { ...mapping, error: error instanceof Error ? error.message : "目录暂时不可用。" }; }
    }));
  }
  async resolve(id: string): Promise<string> {
    await this.queue;
    const mapping = await this.find(id);
    await this.verify(mapping);
    return mapping.root;
  }
  add(input: NewMapping): Promise<Mapping> {
    return this.mutate(async () => {
      const root = absoluteDirectory(input.directory);
      const patterns = ignorePatterns(input.ignorePatterns);
      if (!input.projectUrl && patterns?.length) throw new Error("导入现有目录时保留原有 ignore 列表，请在项目配置中修改。");
      const entries = await this.read();
      if (entries.length >= MAX_MAPPINGS) throw new Error("最多登记 100 个项目对应关系。");
      if (entries.some(entry => overlaps(entry.root, root))) throw new Error("本地目录与已登记目录重叠，请选择独立目录。");
      await directory(root, false, !!input.projectUrl);
      const project = input.projectUrl ? parseProjectLink(input.projectUrl, input.projectName) : await linkedProject(root);
      if (entries.some(entry => sameProject(entry.project, project))) throw new Error("此 Overleaf 项目已有目录对应关系，请先移除原对应关系。");
      if (input.projectUrl) {
        const base = parse(root).root;
        await createAssociation(base, relative(base, root), input.projectUrl, input.projectName);
        if (patterns?.length) {
          const path = join(root, ".overleaf", "settings.json");
          const metadata = JSON.parse(await readFile(path, "utf8"));
          metadata.localReplica = { settings: { "ignore-patterns": patterns } };
          await writeFile(path, JSON.stringify(metadata, null, 2) + "\n", { mode: 0o600 });
        }
      }
      const mapping: StoredMapping = { id: randomUUID(), root, project };
      await this.save([...entries, mapping]);
      return { ...mapping, error: null };
    });
  }
  remove(id: string): Promise<void> {
    return this.mutate(async () => {
      const entries = await this.read();
      if (!entries.some(entry => entry.id === id)) throw new Error("项目对应关系不存在，请刷新列表。");
      await this.save(entries.filter(entry => entry.id !== id));
    });
  }
}
