import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";
import { inspectProject } from "./project.ts";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, isAbsolute, sep } from "node:path";
import { readMode, readPullHistory } from "./pull.ts";
import type { Project } from "../shared/contracts.ts";
import type { SyncStatus } from "../shared/contracts.ts";

const execute = promisify(execFile);
const VERSION = "0.2.10";

// stdin is the ownership lease: daemon/plugin crashes close it and detach this client.
const SUPERVISOR = String.raw`
const { spawn } = require("node:child_process");
const child = spawn(process.argv[1], ["serve", process.argv[2]], {
  cwd: process.argv[2], stdio: ["ignore", "inherit", "inherit"], windowsHide: true
});
let stopping = false;
let timer;
function stop() {
  if (stopping) return;
  stopping = true;
  child.kill("SIGTERM");
  timer = setTimeout(() => child.kill("SIGKILL"), Number(process.argv[3]));
}
process.stdin.resume();
process.stdin.on("end", stop);
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
child.on("error", error => console.error(error.message));
child.on("close", code => { clearTimeout(timer); process.exit(stopping ? 0 : code ?? 1); });
`;
export function redact(value: string): string {
  return stripVTControlCharacters(value).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .replace(/((?:set-cookie|cookie|authorization|password|passwd|token|secret)\s*[=:]\s*).*/gi, "$1[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@").slice(0, 2000);
}
type Entry = {
  child: ChildProcess; phase: SyncStatus["phase"]; syncState: SyncStatus["syncState"];
  startedAt: string; updatedAt: string | null; error: string | null;
  logs: SyncStatus["logs"]; done: Promise<void>; stopRequested: boolean;
};

export class SyncManager {
  private entries = new Map<string, Entry>();
  private controls = new Map<string, Promise<void>>();
  private closed = false;
  private probe: { at: number; value: SyncStatus["cli"] } | null = null;
  readonly executable: string;
  private stopTimeout: number;
  constructor(executable = "leafrelay", stopTimeout = 4000) {
    this.executable = executable; this.stopTimeout = stopTimeout;
  }

  async cli(): Promise<SyncStatus["cli"]> {
    if (process.platform === "win32") return { available: false, version: null, error: "此版本请使用 Linux 或 macOS Paseo 主机运行 LeafRelay。" };
    if (this.probe && Date.now() - this.probe.at < 5000) return this.probe.value;
    let value: SyncStatus["cli"];
    try {
      const { stdout } = await execute(this.executable, ["--version"], { timeout: 5000, maxBuffer: 8192, windowsHide: true });
      const version = stdout.trim();
      const available = version === VERSION;
      value = { available, version, error: available ? null : "当前已验证的版本是 LeafRelay 0.2.10，请安装 leafrelay@0.2.10。" };
    } catch {
      value = { available: false, version: null, error: "无法运行 LeafRelay。请在此主机安装 Node.js 24+ 和 npm install -g leafrelay@0.2.10，并确保 daemon 的 PATH 可找到它。" };
    }
    this.probe = { at: Date.now(), value };
    return value;
  }

  async status(root: string): Promise<SyncStatus> {
    const [association, cli] = await Promise.all([inspectProject(root), this.cli()]);
    const entry = this.entries.get(root);
    return { root, ...association, cli, mode: await readMode(root), automatic: { enabled: false, running: false, lastCheckAt: null, error: null, preview: null }, pullHistory: await readPullHistory(root), phase: entry?.phase ?? "stopped", syncState: entry?.syncState ?? "unknown",
      pid: entry?.child.exitCode === null && entry.child.signalCode === null ? entry.child.pid ?? null : null,
      startedAt: entry?.startedAt ?? null, updatedAt: entry?.updatedAt ?? null, error: entry?.error ?? null,
      logs: entry ? [...entry.logs] : [] };
  }

  exclusive<T>(root: string, operation: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("插件正在停止。"));
    return this.serialize(root, operation);
  }

  private serialize<T>(root: string, operation: () => Promise<T>): Promise<T> {
    const next = (this.controls.get(root) ?? Promise.resolve()).catch(() => {}).then(operation);
    const completion = next.then(() => {}, () => {});
    this.controls.set(root, completion);
    void completion.then(() => { if (this.controls.get(root) === completion) this.controls.delete(root); });
    return next;
  }

  start(root: string): Promise<void> { return this.serialize(root, () => this.startClient(root)); }
  stop(root: string): Promise<void> { return this.serialize(root, () => this.stopClient(root)); }

  private async startClient(root: string): Promise<void> {
    if (this.closed) throw new Error("插件正在停止。");
    const { project, associationError } = await inspectProject(root);
    if (!project) throw new Error(associationError!);
    const cli = await this.cli();
    if (!cli.available) throw new Error(cli.error!);
    if (await readMode(root) !== "two-way") throw new Error("当前是单向 Pull 模式，请明确切换到自动双向同步后再启动。");
    // Recheck after awaits, so simultaneous clients cannot spawn duplicate replicas.
    if (this.closed) throw new Error("插件正在停止。");
    const previous = this.entries.get(root);
    if (previous && ["starting", "running", "stopping"].includes(previous.phase)) return;
    const child = spawn(process.execPath, ["-e", SUPERVISOR, this.executable, root, String(Math.max(25, this.stopTimeout - 500))], { cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let finish!: () => void;
    const entry: Entry = { child, phase: "starting", syncState: "unknown", startedAt: new Date().toISOString(), updatedAt: null,
      error: null, logs: [], done: new Promise<void>(resolve => { finish = resolve; }), stopRequested: false };
    this.entries.set(root, entry);
    const log = (text: string, level: "info" | "error") => {
      text = redact(text); if (!text) return;
      const time = new Date().toISOString();
      entry.updatedAt = time;
      entry.logs.push({ time, text, level });
      if (entry.logs.length > 160) entry.logs.splice(0, entry.logs.length - 160);
      if (!entry.stopRequested) {
        if (/^(Started|Attached to) .+ at .+\.$/.test(text)) entry.phase = "running";
        const state = /^Replica [^:]+: (starting|syncing|active|paused|stopping|error)(?: |$)/.exec(text);
        if (state) entry.syncState = state[1] as Entry["syncState"];
        if (text.startsWith("Conflict in ")) entry.syncState = "paused";
      }
    };
    for (const [stream, level] of [[child.stdout, "info"], [child.stderr, "error"]] as const) {
      let buffer = "", dropping = false;
      stream?.setEncoding("utf8");
      stream?.on("data", (chunk: string) => {
        buffer += chunk;
        let end: number;
        while ((end = buffer.indexOf("\n")) >= 0) { log(dropping ? "[oversized log line omitted]" : buffer.slice(0, end), level); buffer = buffer.slice(end + 1); dropping = false; }
        // Never publish an unterminated fragment: the next chunk may finish a credential header.
        if (buffer.length > 8192) { dropping = true; buffer = ""; }
      });
      stream?.on("end", () => { if (dropping) log("[oversized log line omitted]", level); else if (buffer) log(buffer, level); });
    }
    child.once("error", error => { entry.error = redact(error.message); entry.phase = "error"; log(entry.error, "error"); });
    child.once("close", (code, signal) => {
      entry.phase = entry.stopRequested || code === 0 ? "stopped" : "error";
      entry.syncState = "unknown";
      if (entry.phase === "error") entry.error ??= entry.logs.filter(item => item.level === "error").at(-1)?.text ?? `LeafRelay 已退出（${code ?? signal}）。`;
      log(entry.stopRequested ? "已断开本插件的同步客户端。" : `LeafRelay 客户端已退出（${code ?? signal}）。`, "info");
      finish();
    });
  }

  async assertPullIdle(root: string, project: Project): Promise<void> {
    const entry = this.entries.get(root);
    if (entry && ["starting", "running", "stopping"].includes(entry.phase)) throw new Error("请先停止双向同步，再执行单向 Pull 或切换模式。");
    const cli = await this.cli();
    if (!cli.available) throw new Error(cli.error!);
    let text: string;
    try { text = (await execute(this.executable, ["daemon", "status"], { timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true })).stdout.trim(); }
    catch { throw new Error("无法确认 LeafRelay 是否仍在同步，请检查 daemon 状态。"); }
    if (text === "LeafRelay daemon is not running.") {
      const socket = join(process.env.LEAFRELAY_HOME ?? join(homedir(), ".leafrelay"), "daemon.sock");
      try { await lstat(socket); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
      throw new Error("LeafRelay socket 仍存在，无法确认双向同步已停止。");
    }
    try {
      const status = JSON.parse(text);
      if (!Array.isArray(status.replicas)) throw new Error();
      for (const replica of status.replicas) {
        if (typeof replica.root !== "string" || typeof replica.projectId !== "string" || typeof replica.serverName !== "string") throw new Error();
        const within = (base: string, target: string) => { const path = relative(base, target); return !path || path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path); };
        if (within(root, replica.root) || within(replica.root, root) || replica.projectId === project.id && replica.serverName === new URL(project.serverUrl).host) {
          throw new Error("此目录或项目仍有 LeafRelay 双向同步客户端，请先停止对应客户端。");
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("此目录")) throw error;
      throw new Error("无法解析 LeafRelay 复本状态，已拒绝 Pull；请检查 daemon 状态。");
    }
  }

  private async stopClient(root: string): Promise<void> {
    const entry = this.entries.get(root);
    if (!entry || ["stopped", "error"].includes(entry.phase)) return;
    entry.stopRequested = true; entry.phase = "stopping";
    entry.child.stdin?.end();
    const timer = setTimeout(() => entry.child.kill("SIGKILL"), this.stopTimeout);
    try { await entry.done; } finally { clearTimeout(timer); }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    await Promise.all([...new Set([...this.entries.keys(), ...this.controls.keys()])].map(root => this.stop(root)));
  }
}
