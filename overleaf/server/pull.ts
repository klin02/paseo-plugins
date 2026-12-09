import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, readFile, writeFile, readdir, mkdir, realpath, mkdtemp, rename, link, unlink, rm, chmod } from "node:fs/promises";
import { dirname, join, matchesGlob } from "node:path";
import { tmpdir } from "node:os";
import { writeRemote, type RemoteChange, type RemoteWriteResult } from "./leafrelay.ts";
import { inspectProject } from "./project.ts";
import { downloadProject, MAX_BYTES, MAX_FILES, validatePath, type Snapshot } from "./archive.ts";
import { pullHistorySchema, syncModeSchema, type Project, type PullHistory, type PullPreview, type SyncMode } from "../shared/contracts.ts";

const execute = promisify(execFile);
const hash = (content: Buffer | undefined) => content === undefined ? undefined : createHash("sha256").update(content).digest("hex");
const defaults = ["**/*.aux", "**/__latexindent*", "**/*.bbl", "**/*.bcf", "**/*.blg", "**/*.fdb_latexmk", "**/*.fls", "**/*.lof", "**/*.log", "**/*.lot", "**/*.out", "**/*.run.xml", "**/*.synctex(busy)", "**/*.synctex.gz", "**/*.toc", "**/*.xdv", "**/main.pdf", "**/output.pdf"];
const key = (project: Project) => `${project.serverUrl}project/${project.id}`;

type State = { version: 1; project: string; files: Record<string, string>; lastPull: PullHistory | null };
type Plan = {
  operation: "pull" | "push"; root: string; project: Project; settings: string; stateFingerprint: string; state: State;
  local: Snapshot; remote: Snapshot; ignored: (path: string) => boolean; preview: PullPreview;
};

async function regularFile(path: string): Promise<Buffer | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("同步不支持符号链接或特殊文件。");
    if (info.size > MAX_BYTES) throw new Error("文件超过 128 MiB 上限。");
    return await readFile(path);
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
}
async function directory(path: string) {
  try { await mkdir(path, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("同步元数据目录不能是符号链接或文件。");
}
async function storage(root: string) {
  await directory(join(root, ".overleaf"));
  const path = join(root, ".overleaf", "paseo-pull"); await directory(path); return path;
}
async function readJson(path: string) {
  const content = await regularFile(path);
  if (!content) return;
  if (content.length > 4 * 1024 * 1024) throw new Error("同步状态文件过大。");
  return JSON.parse(content.toString("utf8"));
}
async function atomicJson(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 }); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }); }
}
export async function readMode(root: string): Promise<SyncMode> {
  const metadata = join(root, ".overleaf");
  try { const info = await lstat(metadata); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("项目元数据目录无效。"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "pull"; throw error; }
  const raw = await readJson(join(metadata, "paseo.json"));
  return raw === undefined ? "pull" : syncModeSchema.parse(raw.mode);
}
export async function writeMode(root: string, mode: SyncMode) {
  await directory(join(root, ".overleaf"));
  await atomicJson(join(root, ".overleaf", "paseo.json"), { mode: syncModeSchema.parse(mode) });
}
async function loadState(root: string, project: Project): Promise<State> {
  const path = await storage(root);
  const raw = await readJson(join(path, "state.json"));
  if (!raw) return { version: 1, project: key(project), files: Object.create(null), lastPull: null };
  if (raw.version !== 1 || raw.project !== key(project) || !raw.files || typeof raw.files !== "object" || Array.isArray(raw.files) || Object.keys(raw.files).length > MAX_FILES) throw new Error("同步检查点与当前项目不匹配或已损坏。");
  for (const [name, value] of Object.entries(raw.files)) {
    validatePath(name);
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("同步文件检查点无效。");
  }
  return { version: 1, project: raw.project, files: Object.assign(Object.create(null), raw.files), lastPull: raw.lastPull ? pullHistorySchema.parse(raw.lastPull) : null };
}
export async function readPullHistory(root: string): Promise<PullHistory | null> {
  const { project } = await inspectProject(root);
  if (!project) return null;
  // Status reads never create metadata or a Git repository.
  for (const path of [join(root, ".overleaf"), join(root, ".overleaf", "paseo-pull")]) {
    try { const info = await lstat(path); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("同步元数据目录无效。"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  return (await loadState(root, project)).lastPull;
}
async function settings(root: string) {
  const content = await regularFile(join(root, ".overleaf", "settings.json"));
  if (!content || content.length > 1024 * 1024) throw new Error("项目关联文件无效。");
  const patterns = JSON.parse(content.toString("utf8")).localReplica?.settings?.["ignore-patterns"];
  const configured: string[] = Array.isArray(patterns) ? patterns.filter((p: unknown): p is string => typeof p === "string") : [];
  if (configured.length > 500 || configured.some(p => p.length > 1024 || p.startsWith("!"))) throw new Error("同步 ignore 仅支持附加排除规则，不能使用 ! 重新包含文件。");
  return { fingerprint: hash(content)!, ignored: (path: string) => path.split("/").some(p => p.startsWith(".")) || [...defaults, ...configured].some(p => matchesGlob(path, p)) };
}
async function localSnapshot(root: string, ignored: (path: string) => boolean): Promise<Snapshot> {
  const files: Snapshot = new Map(); let bytes = 0;
  async function visit(prefix = "") {
    for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (ignored(name)) continue;
      validatePath(name);
      const info = await lstat(join(root, name));
      if (info.isSymbolicLink() || !info.isDirectory() && !info.isFile()) throw new Error(`同步不支持特殊文件或符号链接：${name}`);
      if (info.isDirectory()) await visit(`${name}/`);
      else {
        const content = await regularFile(join(root, name));
        if (content === undefined) throw new Error("本地文件正在变化，请重新检查。");
        files.set(name, content); bytes += content.length;
        if (files.size > MAX_FILES || bytes > MAX_BYTES) throw new Error("本地项目超过 10000 文件或 128 MiB 上限。");
      }
    }
  }
  await visit(); return files;
}
function fingerprint(files: Snapshot) {
  return createHash("sha256").update(JSON.stringify([...files].sort(([a], [b]) => a.localeCompare(b)).map(([name, content]) => [name, hash(content)]))).digest("hex");
}
async function safeParents(root: string, path: string, create: boolean) {
  const parts = path.split("/").slice(0, -1); let current = root;
  for (const part of parts) {
    current = join(current, part);
    if (create) { try { await mkdir(current); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; } }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`本地目录结构已变化：${path}`);
  }
}

// Work only in a private repository/work tree. Never stage or commit the user's repository.
async function commitSnapshot(repository: string, files: Snapshot, message: string): Promise<string> {
  const work = await mkdtemp(join(tmpdir(), "paseo-overleaf-git-"));
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))) as NodeJS.ProcessEnv;
  Object.assign(environment, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "Paseo Overleaf", GIT_AUTHOR_EMAIL: "paseo-overleaf@localhost", GIT_COMMITTER_NAME: "Paseo Overleaf", GIT_COMMITTER_EMAIL: "paseo-overleaf@localhost" });
  const args = ["--no-pager", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", "-c", "core.attributesFile=/dev/null", "-c", "commit.gpgsign=false", `--git-dir=${repository}`, `--work-tree=${work}`];
  const git = (...command: string[]) => execute("git", [...args, ...command], { env: environment, cwd: work, timeout: 60000, maxBuffer: 1024 * 1024 });
  try {
    try {
      const info = await lstat(repository);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Git 历史目录无效。");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await execute("git", ["-c", "init.templateDir=", "init", "--bare", "--initial-branch=history", repository], { env: environment, cwd: work, timeout: 10000 });
      await chmod(repository, 0o700);
    }
    for (const [name, content] of files) {
      validatePath(name); const target = join(work, name);
      await mkdir(dirname(target), { recursive: true }); await writeFile(target, content, { mode: 0o600 });
    }
    await git("add", "--all", "--force", "--", ".");
    await git("commit", "--no-verify", "--allow-empty", "-m", message);
    return (await git("rev-parse", "HEAD")).stdout.trim();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Git 历史")) throw error;
    throw new Error("无法创建 Git 快照，同步操作已中止；请检查 Git、磁盘空间和历史仓库权限。");
  } finally { await rm(work, { recursive: true, force: true }); }
}

export type PullDecisions = { acceptRemote?: string[]; keepLocal?: string[] };

function kindFor(base: string | undefined, local: Buffer | undefined, remote: Buffer | undefined, operation: "pull" | "push"): PullPreview["changes"][number]["kind"] | null {
  const left = hash(local), right = hash(remote);
  if (left === right) return null;
  if (operation === "pull") {
    if (right === base) return "local";
    if (left !== base) return "conflict";
    return right === undefined ? "delete" : left === undefined ? "add" : "update";
  }
  if (left === base) return "remote";
  if (right !== base) return "conflict";
  return left === undefined ? "delete" : right === undefined ? "add" : "update";
}
function requireSize(files: Snapshot, description: string) {
  if (files.size > MAX_FILES || [...files.values()].reduce((sum, content) => sum + content.length, 0) > MAX_BYTES) throw new Error(`${description}超过 10000 文件或 128 MiB 上限。`);
}
function changedFile(files: Snapshot, name: string, content: Buffer | undefined) {
  if (content === undefined) files.delete(name); else files.set(name, content);
}
function text(content: Buffer | undefined): { value: string | null; binary: boolean; truncated: boolean } {
  if (content === undefined) return { value: null, binary: false, truncated: false };
  if (content.includes(0)) return { value: null, binary: true, truncated: false };
  try {
    const value = new TextDecoder("utf-8", { fatal: true }).decode(content);
    return { value: value.slice(0, 16000), binary: false, truncated: value.length > 16000 };
  } catch { return { value: null, binary: true, truncated: false }; }
}

export class PullManager {
  private plans = new Map<string, Plan>();
  private download: (project: Project) => Promise<Snapshot>;
  private write: (project: Project, changes: RemoteChange[]) => Promise<RemoteWriteResult>;
  private idle: (root: string, project: Project) => Promise<void>;
  constructor(options: {
    download?: (project: Project) => Promise<Snapshot>;
    write?: (project: Project, changes: RemoteChange[]) => Promise<RemoteWriteResult>;
    idle?: (root: string, project: Project) => Promise<void>;
  } = {}) {
    this.download = options.download ?? downloadProject;
    this.write = options.write ?? writeRemote;
    this.idle = options.idle ?? (async () => {});
  }
  private async project(root: string) {
    if (await readMode(root) === "two-way") throw new Error("请先切换到手动同步或自动 Pull 模式（单向 Pull）。");
    const { project, associationError } = await inspectProject(root);
    if (!project) throw new Error(associationError!);
    await this.idle(root, project); return project;
  }
  private async remoteSnapshot(project: Project, ignored: (path: string) => boolean) {
    const downloaded = await this.download(project); const files: Snapshot = new Map();
    for (const [name, content] of downloaded) {
      validatePath(name); if (!ignored(name)) files.set(name, content);
    }
    requireSize(files, "远端项目"); return files;
  }
  preview(directory: string) { return this.createPreview(directory, "pull"); }
  previewPush(directory: string) { return this.createPreview(directory, "push"); }
  private async createPreview(directory: string, operation: "pull" | "push"): Promise<PullPreview> {
    const root = await realpath(directory), project = await this.project(root);
    const state = await loadState(root, project), config = await settings(root);
    const remote = await this.remoteSnapshot(project, config.ignored), local = await localSnapshot(root, config.ignored);
    const cacheKey = `${operation}:${root}`, existing = this.plans.get(cacheKey);
    if (existing && key(existing.project) === key(project) && existing.settings === config.fingerprint
      && existing.stateFingerprint === JSON.stringify(state) && Date.now() - Date.parse(existing.preview.createdAt) < 600000
      && fingerprint(existing.local) === fingerprint(local) && fingerprint(existing.remote) === fingerprint(remote)) return existing.preview;
    const changes: PullPreview["changes"] = [];
    let ready = 0, conflicts = 0, localOnly = 0, unchanged = 0, autoReady = 0, needsReview = 0;
    const final = new Map(operation === "pull" ? local : remote);
    const names = [...new Set([...Object.keys(state.files), ...local.keys(), ...remote.keys()])].sort();
    for (const name of names) {
      if (config.ignored(name)) continue;
      const kind = kindFor(state.files[name], local.get(name), remote.get(name), operation);
      if (kind === null) { unchanged++; continue; }
      changes.push({ path: name, kind });
      if (kind === "local" || kind === "remote") localOnly++;
      else if (kind === "conflict") { conflicts++; needsReview++; }
      else {
        ready++;
        if (operation === "pull" && kind === "add") autoReady++; else needsReview++;
        changedFile(final, name, operation === "pull" ? remote.get(name) : local.get(name));
      }
    }
    if (operation === "pull") requireSize(final, "Pull 后的项目会");
    const preview: PullPreview = { token: randomUUID(), createdAt: new Date().toISOString(), operation,
      changes, total: changes.length, ready, conflicts, localOnly, unchanged, autoReady, needsReview };
    for (const [id, plan] of this.plans) if (Date.now() - Date.parse(plan.preview.createdAt) > 600000) this.plans.delete(id);
    this.plans.delete(cacheKey);
    let bytes = [...local.values(), ...remote.values()].reduce((sum, content) => sum + content.length, 0);
    for (const plan of this.plans.values()) bytes += [...plan.local.values(), ...plan.remote.values()].reduce((sum, content) => sum + content.length, 0);
    while (this.plans.size && (this.plans.size >= 4 || bytes > MAX_BYTES * 2)) {
      const oldest = this.plans.keys().next().value!, plan = this.plans.get(oldest)!;
      bytes -= [...plan.local.values(), ...plan.remote.values()].reduce((sum, content) => sum + content.length, 0); this.plans.delete(oldest);
    }
    this.plans.set(cacheKey, { operation, root, project, settings: config.fingerprint, stateFingerprint: JSON.stringify(state), state, local, remote, ignored: config.ignored, preview });
    return preview;
  }
  async difference(directory: string, token: string, path: string) {
    const root = await realpath(directory); validatePath(path);
    const plan = [...this.plans.values()].find(plan => plan.root === root && plan.preview.token === token);
    if (!plan || Date.now() - Date.parse(plan.preview.createdAt) > 600000) throw new Error("预览已失效，请重新检查。");
    if (!plan.preview.changes.some(change => change.path === path)) throw new Error("该文件不在当前变化列表中。");
    const local = text(plan.local.get(path)), remote = text(plan.remote.get(path));
    return { local: local.value, remote: remote.value, localBytes: plan.local.get(path)?.length ?? null,
      remoteBytes: plan.remote.get(path)?.length ?? null, binary: local.binary || remote.binary, truncated: local.truncated || remote.truncated };
  }
  private async locked<T>(directory: string, action: (root: string) => Promise<T>): Promise<T> {
    const root = await realpath(directory); await this.project(root);
    const metadata = await storage(root), lock = join(metadata, "apply.lock");
    try { await mkdir(lock, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("此目录已有同步操作或遗留 apply.lock，请确认没有操作运行后清理该锁。");
      throw error;
    }
    try { return await action(root); }
    finally { await rm(lock, { recursive: true, force: true }); }
  }
  private async checkedPlan(root: string, token: string, operation: "pull" | "push") {
    const project = await this.project(root), cacheKey = `${operation}:${root}`, plan = this.plans.get(cacheKey);
    if (!plan || plan.preview.token !== token || Date.now() - Date.parse(plan.preview.createdAt) > 600000) throw new Error("预览已失效，请重新检查变化。");
    this.plans.delete(cacheKey);
    const config = await settings(root), state = await loadState(root, project);
    if (key(project) !== key(plan.project) || config.fingerprint !== plan.settings || JSON.stringify(state) !== plan.stateFingerprint) throw new Error("项目设置或同步检查点已变化，请重新检查。");
    if (fingerprint(await localSnapshot(root, config.ignored)) !== fingerprint(plan.local)) throw new Error("本地文件自预览后发生变化，请重新检查，尚未修改文件。");
    if (fingerprint(await this.remoteSnapshot(project, config.ignored)) !== fingerprint(plan.remote)) throw new Error("Overleaf 文件自预览后发生变化，请重新检查，尚未修改文件。");
    await this.idle(root, project);
    return { project, plan, config, state };
  }
  apply(directory: string, token: string, decisions: PullDecisions = {}): Promise<PullHistory> {
    return this.locked(directory, root => this.applyPlan(root, token, decisions));
  }
  private async applyPlan(root: string, token: string, decisions: PullDecisions): Promise<PullHistory> {
    const { project, plan, config, state } = await this.checkedPlan(root, token, "pull");
    const accept = new Set(decisions.acceptRemote ?? []), keep = new Set(decisions.keepLocal ?? []);
    if (accept.size !== (decisions.acceptRemote?.length ?? 0) || keep.size !== (decisions.keepLocal?.length ?? 0)) throw new Error("文件决策包含重复路径。");
    const review = new Set(plan.preview.changes.filter(change => ["update", "delete", "conflict"].includes(change.kind)).map(change => change.path));
    for (const name of [...accept, ...keep]) if (!review.has(name) || accept.has(name) && keep.has(name)) throw new Error("请只为待处理文件选择一种处理方式。");
    const final = new Map(plan.local);
    for (const change of plan.preview.changes) if (change.kind === "add" || accept.has(change.path)) changedFile(final, change.path, plan.remote.get(change.path));
    requireSize(final, "Pull 后的项目会");
    const metadata = await storage(root), repository = join(metadata, "history.git");
    const before = await commitSnapshot(repository, plan.local, `Preserve local files before Overleaf pull\n\nProject: ${project.id}`);
    const history: PullHistory = { repository, before, after: null, at: new Date().toISOString(), status: "applying", applied: 0,
      conflicts: plan.preview.needsReview - accept.size - keep.size, operation: "pull", keptLocal: 0 };
    state.lastPull = history;
    const save = () => atomicJson(join(metadata, "state.json"), state);
    await save();
    try {
      if (fingerprint(await localSnapshot(root, config.ignored)) !== fingerprint(plan.local)) throw new Error("本地文件在备份期间发生变化，请重新检查。");
      for (const name of [...new Set([...Object.keys(state.files), ...plan.remote.keys(), ...plan.local.keys()])].sort()) {
        if (config.ignored(name)) { delete state.files[name]; continue; }
        const previous = plan.local.get(name), remote = plan.remote.get(name), left = hash(previous), right = hash(remote);
        if (left === right || keep.has(name)) {
          if (right) state.files[name] = right; else delete state.files[name];
          if (keep.has(name)) { history.keptLocal++; await save(); }
          continue;
        }
        const kind = kindFor(state.files[name], previous, remote, "pull");
        if (kind !== "add" && !accept.has(name)) continue;
        await safeParents(root, name, remote !== undefined);
        if (hash(await regularFile(join(root, name))) !== left) throw new Error(`文件在 Pull 期间发生变化：${name}`);
        if (remote === undefined) await unlink(join(root, name));
        else {
          const target = join(root, name), temporary = join(dirname(target), `.paseo-pull-${randomUUID()}`);
          const mode = previous === undefined ? 0o644 : (await lstat(target)).mode & 0o777;
          try {
            await writeFile(temporary, remote, { flag: "wx", mode });
            if (hash(await regularFile(target)) !== left) throw new Error(`文件在 Pull 期间发生变化：${name}`);
            // A hard link creates a new file exclusively: automatic Pull can never replace a file created concurrently.
            if (previous === undefined) { await link(temporary, target); await unlink(temporary); }
            else await rename(temporary, target);
          } finally { await rm(temporary, { force: true }); }
        }
        if (right) state.files[name] = right; else delete state.files[name];
        history.applied++; await save();
      }
      history.after = await commitSnapshot(repository, await localSnapshot(root, config.ignored), `Record files after Overleaf pull\n\nProject: ${project.id}\nApplied: ${history.applied}\nPending-review: ${history.conflicts}`);
      history.status = "complete"; await save(); return history;
    } catch (error) {
      history.status = "failed"; await save();
      throw new Error(`${error instanceof Error ? error.message : "未知错误"} 已保留 Pull 前 Git 快照 ${before.slice(0, 12)}；部分文件可能已更新，请检查历史后重新预览。`);
    }
  }
  applyPush(directory: string, token: string, paths: string[]): Promise<PullHistory> {
    return this.locked(directory, root => this.pushPlan(root, token, paths));
  }
  private async pushPlan(root: string, token: string, paths: string[]): Promise<PullHistory> {
    const { project, plan, config, state } = await this.checkedPlan(root, token, "push");
    const selected = new Set(paths), permitted = new Set(plan.preview.changes.filter(change => ["add", "update", "delete"].includes(change.kind)).map(change => change.path));
    if (!paths.length || selected.size !== paths.length || paths.some(path => !permitted.has(path))) throw new Error("请选择可上传的本地变化；远端变化和冲突必须先通过 Pull 人工处理。");
    const final = new Map(plan.remote), changes: RemoteChange[] = [];
    for (const name of paths) {
      changes.push({ path: name, before: plan.remote.get(name), after: plan.local.get(name) });
      changedFile(final, name, plan.local.get(name));
    }
    requireSize(final, "Push 后的项目会");
    const metadata = await storage(root), repository = join(metadata, "history.git");
    const before = await commitSnapshot(repository, plan.remote, `Preserve remote files before explicit Overleaf push\n\nProject: ${project.id}`);
    const history: PullHistory = { repository, before, after: null, at: new Date().toISOString(), status: "applying", applied: 0, conflicts: plan.preview.conflicts, operation: "push", keptLocal: 0 };
    state.lastPull = history;
    const save = () => atomicJson(join(metadata, "state.json"), state);
    await save();
    try {
      if (fingerprint(await localSnapshot(root, config.ignored)) !== fingerprint(plan.local)) throw new Error("本地文件在备份期间发生变化，请重新检查。");
      const result = await this.write(project, changes);
      if (new Set(result.applied).size !== result.applied.length || result.applied.some(path => !selected.has(path))) throw new Error("Push 返回了无效的文件执行结果，写入状态需要人工检查。");
      for (const name of result.applied) {
        const value = hash(plan.local.get(name));
        if (value) state.files[name] = value; else delete state.files[name];
        history.applied++; await save();
      }
      if (result.failure || result.applied.length !== paths.length) throw new Error(result.failure?.message ?? "Push 未确认全部文件，禁止自动重试。");
      const after = await this.remoteSnapshot(project, config.ignored);
      if (paths.some(name => hash(after.get(name)) !== hash(plan.local.get(name)))) throw new Error("Push 后远端文件已再次变化，请检查远端，禁止自动重试。");
      history.after = await commitSnapshot(repository, after, `Record remote files after explicit Overleaf push\n\nProject: ${project.id}\nApplied: ${history.applied}`);
      history.status = "complete"; await save(); return history;
    } catch (error) {
      history.status = "failed"; await save();
      throw new Error(`${error instanceof Error ? error.message : "未知错误"} 已保留远端写入前 Git 快照 ${before.slice(0, 12)}；远端可能已部分更新，请重新检查，勿直接重试旧预览。`);
    }
  }
  dispose() { this.plans.clear(); }
}
