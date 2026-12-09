import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import type { AutomaticStatus } from "../shared/contracts.ts";
import { readMode, type PullManager } from "./pull.ts";

const MAX_ROOTS = 20;
const MAX_REGISTRY_BYTES = 256 * 1024;
type Entry = AutomaticStatus & { root: string; timer?: ReturnType<typeof setTimeout>; task?: Promise<void> };
type Options = {
  pulls: Pick<PullManager, "preview" | "apply">;
  exclusive: <T>(root: string, operation: () => Promise<T>) => Promise<T>;
  registryPath?: string;
  intervalMs?: number;
  validateRoot?: (root: string) => Promise<void>;
};

async function checkDirectory(path: string, create: boolean): Promise<void> {
  const parent = dirname(path);
  if (parent !== path) await checkDirectory(parent, create);
  let info;
  try { info = await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) throw error;
    try { await mkdir(path, { mode: 0o700 }); }
    catch (mkdirError) { if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError; }
    info = await lstat(path);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("自动 Pull 注册目录不能包含符号链接或普通文件。");
}

async function canonicalRoot(root: string): Promise<string> {
  if (!isAbsolute(root) || root.includes("\0") || root.length > 4096) throw new Error("自动 Pull 需要有效的绝对目录。");
  const canonical = await realpath(root);
  if (canonical !== root) throw new Error("自动 Pull 目录已变化或含符号链接，请重新选择目录。");
  return canonical;
}

export class AutomaticPull {
  private entries = new Map<string, Entry>();
  private restoreFailures = new Map<string, string>();
  private jobs = new Set<Promise<void>>();
  private registryQueue = Promise.resolve();
  private closed = false;
  private readonly pulls: Options["pulls"];
  private readonly exclusive: Options["exclusive"];
  private readonly validateRoot: Options["validateRoot"];
  readonly registryPath: string;
  readonly intervalMs: number;

  constructor(options: Options) {
    this.pulls = options.pulls;
    this.exclusive = options.exclusive;
    this.validateRoot = options.validateRoot;
    this.registryPath = resolve(options.registryPath ?? join(process.env.LEAFRELAY_HOME ?? join(homedir(), ".leafrelay"), "paseo-overleaf", "automatic.json"));
    this.intervalMs = options.intervalMs ?? 60000;
    if (!Number.isFinite(this.intervalMs) || this.intervalMs < 1) throw new Error("自动 Pull 检查间隔无效。");
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.registryQueue.then(operation);
    this.registryQueue = task.then(() => {}, () => {});
    return task;
  }

  private async saveRegistry(): Promise<void> {
    await checkDirectory(dirname(this.registryPath), true);
    try {
      const info = await lstat(this.registryPath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("自动 Pull 注册文件不能是符号链接或特殊文件。");
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const roots = [...new Set([...this.entries.keys(), ...this.restoreFailures.keys()])].sort();
    if (roots.length > MAX_ROOTS) throw new Error("最多同时登记 20 个自动 Pull 目录。");
    const temporary = `${this.registryPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ version: 1, roots }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      await rename(temporary, this.registryPath);
    } finally { await rm(temporary, { force: true }); }
  }

  async restore(): Promise<void> {
    await this.mutate(async () => {
      if (this.closed) throw new Error("自动 Pull 已关闭。");
      let raw;
      try {
        await checkDirectory(dirname(this.registryPath), false);
        const info = await lstat(this.registryPath);
        if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_REGISTRY_BYTES) throw new Error("自动 Pull 注册文件无效或过大。");
        raw = JSON.parse(await readFile(this.registryPath, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw new Error(`无法恢复自动 Pull 登记：${error instanceof Error ? error.message : "未知错误"}`);
      }
      if (raw?.version !== 1 || !Array.isArray(raw.roots) || raw.roots.length > MAX_ROOTS || raw.roots.some((root: unknown) => typeof root !== "string")) throw new Error("自动 Pull 注册格式无效。");
      const roots: string[] = [], failures = new Map<string, string>();
      const registered = new Set<string>(raw.roots);
      for (const root of registered) {
        try {
          await canonicalRoot(root);
          if (await readMode(root) === "auto-pull") {
            await this.validateRoot?.(root);
            roots.push(root);
          }
        } catch (error) {
          failures.set(root, (error instanceof Error ? error.message : "目录暂时不可用").slice(0, 2000));
        }
      }
      if (this.closed) return;
      for (const root of registered) {
        this.restoreFailures.delete(root);
        if (!roots.includes(root)) {
          const entry = this.entries.get(root);
          if (entry) { this.cancel(entry); this.entries.delete(root); }
        }
      }
      for (const [root, error] of failures) this.restoreFailures.set(root, error);
      const added: Entry[] = [];
      for (const root of roots) {
        if (this.entries.has(root)) continue;
        const entry = this.newEntry(root); this.entries.set(root, entry); added.push(entry);
      }
      try { await this.saveRegistry(); }
      catch (error) { for (const entry of added) this.entries.delete(entry.root); throw error; }
      for (const entry of added) if (this.active(entry)) this.schedule(entry, 0);
      if (failures.size) {
        const detail = [...failures].slice(0, 3).map(([root, error]) => `${root}：${error}`).join("；").slice(0, 6000);
        throw new Error(`有 ${failures.size} 个自动 Pull 目录暂未恢复，登记已保留；其他有效目录继续运行。${detail}`);
      }
    });
  }

  async start(root: string): Promise<void> {
    await canonicalRoot(root);
    await this.validateRoot?.(root);
    if (await readMode(root) !== "auto-pull") throw new Error("请先选择自动 Pull 模式。");
    await this.mutate(async () => {
      if (this.closed) throw new Error("自动 Pull 已关闭。");
      if (this.entries.has(root)) return;
      if (this.entries.size + this.restoreFailures.size >= MAX_ROOTS && !this.restoreFailures.has(root)) throw new Error("最多同时登记 20 个自动 Pull 目录。");
      await this.validateRoot?.(root);
      if (await readMode(root) !== "auto-pull") throw new Error("自动 Pull 模式已变化。");
      const entry = this.newEntry(root), previousFailure = this.restoreFailures.get(root);
      this.entries.set(root, entry); this.restoreFailures.delete(root);
      try { await this.saveRegistry(); }
      catch (error) {
        this.entries.delete(root);
        if (previousFailure !== undefined) this.restoreFailures.set(root, previousFailure);
        throw error;
      }
      if (this.active(entry)) this.schedule(entry, 0);
    });
  }

  async stop(root: string): Promise<void> {
    const entry = this.entries.get(root);
    if (entry) this.cancel(entry);
    await this.mutate(async () => {
      if (this.entries.get(root) !== entry) return;
      const failed = this.restoreFailures.delete(root);
      if (!entry && !failed) return;
      this.entries.delete(root);
      await this.saveRegistry();
    });
  }

  status(root: string): AutomaticStatus {
    const entry = this.entries.get(root);
    return entry ? { enabled: entry.enabled, running: entry.running, lastCheckAt: entry.lastCheckAt, error: entry.error, preview: entry.preview }
      : { enabled: false, running: false, lastCheckAt: null, error: this.restoreFailures.get(root) ?? null, preview: null };
  }

  clearPreview(root: string): void {
    const entry = this.entries.get(root);
    if (entry) entry.preview = null;
  }

  private newEntry(root: string): Entry {
    return { root, enabled: true, running: false, lastCheckAt: null, error: null, preview: null };
  }
  private active(entry: Entry): boolean {
    return !this.closed && entry.enabled && this.entries.get(entry.root) === entry;
  }
  private cancel(entry: Entry): void {
    entry.enabled = false;
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = undefined; }
  }
  private schedule(entry: Entry, delay: number): void {
    if (!this.active(entry) || entry.timer || entry.task) return;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (!this.active(entry)) return;
      const task = this.tick(entry);
      entry.task = task; this.jobs.add(task);
      void task.finally(() => {
        this.jobs.delete(task); entry.task = undefined;
        if (this.active(entry)) this.schedule(entry, this.intervalMs);
      });
    }, delay);
    entry.timer.unref();
  }
  private async allowed(entry: Entry): Promise<boolean> {
    if (!this.active(entry)) return false;
    await canonicalRoot(entry.root);
    await this.validateRoot?.(entry.root);
    if (!this.active(entry)) return false;
    const mode = await readMode(entry.root);
    return this.active(entry) && mode === "auto-pull";
  }
  private async tick(entry: Entry): Promise<void> {
    entry.running = true;
    try {
      await this.exclusive(entry.root, async () => {
        if (!await this.allowed(entry)) { if (this.active(entry)) await this.stop(entry.root); return; }
        let preview = await this.pulls.preview(entry.root);
        if (!await this.allowed(entry)) { if (this.active(entry)) await this.stop(entry.root); return; }
        entry.preview = preview;
        if (preview.autoReady > 0) {
          // No approval paths are ever passed from a background job.
          await this.pulls.apply(entry.root, preview.token);
          if (!await this.allowed(entry)) { if (this.active(entry)) await this.stop(entry.root); return; }
          preview = await this.pulls.preview(entry.root);
          if (!await this.allowed(entry)) { if (this.active(entry)) await this.stop(entry.root); return; }
          entry.preview = preview;
        }
        entry.error = null;
        entry.lastCheckAt = new Date().toISOString();
      });
    } catch (error) {
      if (this.active(entry)) {
        entry.error = (error instanceof Error ? error.message : "自动 Pull 检查失败，请手动刷新状态。").slice(0, 2000);
        entry.lastCheckAt = new Date().toISOString();
      }
    } finally { entry.running = false; }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    for (const entry of this.entries.values()) this.cancel(entry);
    await this.registryQueue;
    await Promise.all(this.jobs);
    this.entries.clear();
  }
}
