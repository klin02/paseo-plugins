import { spawn } from "node:child_process";
import { access, readFile, readdir, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { validatePath, MAX_BYTES, MAX_FILES } from "./archive.ts";
import type { Project } from "../shared/contracts.ts";

export type RemoteChange = { path: string; before: Buffer | undefined; after: Buffer | undefined };
export type RemoteWriteResult = { applied: string[]; failure: { path: string; message: string } | null };

export async function bridgePath(executable: string): Promise<string> {
  let binary: string | undefined;
  const candidates = isAbsolute(executable) || executable.includes("/") ? [resolve(executable)]
    : (process.env.PATH ?? "").split(delimiter).map(directory => resolve(directory || ".", executable));
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); binary = await realpath(candidate); break; }
    catch { /* Continue looking on PATH. */ }
  }
  if (!binary) throw new Error("无法找到 LeafRelay，请安装 leafrelay@0.2.10。");
  try {
    const distribution = dirname(binary);
    const metadata = JSON.parse(await readFile(join(distribution, "..", "package.json"), "utf8"));
    if (metadata.name !== "leafrelay" || metadata.version !== "0.2.10") throw new Error();
    const chunks = (await readdir(distribution)).filter(name => /^serve-[a-zA-Z0-9_-]+\.js$/.test(name));
    if (chunks.length !== 1) throw new Error();
    return join(distribution, chunks[0]);
  } catch { throw new Error("手动 Push 仅支持已验证的 leafrelay@0.2.10 安装包。"); }
}

// This private export is pinned to 0.2.10. It opens a project without attaching a local replica.
// OT transforms are not CAS; binary replacement/removal also has no server-side CAS guarantee.
// LeafRelay can retry HTTP writes internally; this bridge never retries a failed operation.
const BRIDGE = String.raw`
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
let client, projectKey, currentPath = '', stage = 'connect';
const result = { applied: [], failure: null };
const checksum = value => value === undefined ? null : createHash('sha256').update(value).digest('hex');
const bytes = value => value === null ? undefined : Buffer.from(value, 'base64');
const decode = value => {
  if (value.includes(0)) return undefined;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(value); }
  catch { return undefined; }
};
const report = message => { result.failure = { path: currentPath, message }; };
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const module = await import(pathToFileURL(process.argv[1]).href);
  if (typeof module.o !== 'function') throw new Error('bridge unavailable');
  client = await module.o();
  ({ projectKey } = await client.openProject(request.serverUrl, request.projectId));
  const call = (operation, args) => client.callProject(projectKey, operation, args);
  const readCurrent = async path => {
    const entry = await call('remote.entry', [path]);
    if (entry?.type === 'folder') throw new Error('folder is not a file');
    return { entry, content: entry ? Buffer.from(await call('remote.read', [path])) : undefined };
  };
  for (const change of request.changes) {
    currentPath = change.path; stage = 'check';
    const before = bytes(change.before), after = bytes(change.after);
    let current;
    try { current = await readCurrent(currentPath); }
    catch { report('无法读取远端文件，已停止后续 Push。'); break; }
    if (checksum(current.content) !== checksum(before)) {
      report('远端文件已变化，请重新检查后再 Push。'); break;
    }
    if (checksum(before) === checksum(after)) { result.applied.push(currentPath); continue; }
    if (current.entry?.type === 'doc' && after !== undefined && decode(after) !== undefined) {
      let joined;
      try { joined = await call('joinDoc', [current.entry.entity._id]); }
      catch { report('无法读取远端文档版本，已停止后续 Push。'); break; }
      const previous = joined.docLines.join('\n'), next = decode(after);
      if (checksum(Buffer.from(previous, 'utf8')) !== checksum(before)) {
        report('远端文档在写入前已变化，请重新检查后再 Push。'); break;
      }
      const op = [];
      if (previous.length) op.push({ p: 0, d: previous });
      if (next.length) op.push({ p: 0, i: next });
      stage = 'write';
      await call('applyOtUpdate', [current.entry.entity._id, {
        doc: current.entry.entity._id, v: joined.version,
        hash: createHash('sha1').update('blob ' + next.length + '\x00' + next).digest('hex'), op,
      }]);
    } else {
      stage = 'write';
      if (after === undefined) await call('remote.remove', [currentPath]);
      else await call('remote.write', [currentPath, after]);
    }
    stage = 'verify';
    const verified = await readCurrent(currentPath);
    if (checksum(verified.content) !== checksum(after)) {
      report('远端写入结果未确认，可能已有修改；请检查远端后再操作。'); break;
    }
    result.applied.push(currentPath);
  }
} catch {
  report(stage === 'connect' ? '无法连接 LeafRelay 项目，请检查登录、权限和版本。'
    : stage === 'check' ? '无法确认远端版本，已停止后续 Push。'
    : '远端写入结果未确认，可能已有修改；请检查远端后再操作。');
} finally {
  if (client) {
    if (projectKey) { try { await client.closeProject(projectKey); } catch {} }
    client.close();
  }
}
process.stdout.write(JSON.stringify(result));
`;

export async function writeRemote(project: Project, changes: RemoteChange[], executable = "leafrelay"): Promise<RemoteWriteResult> {
  const server = new URL(project.serverUrl);
  if (!["https:", "http:"].includes(server.protocol) || server.username || server.password || server.pathname !== "/" || server.search || server.hash || !/^[a-zA-Z0-9_-]+$/.test(project.id)) throw new Error("无效的 Overleaf 项目地址。");
  const names = new Set<string>(); let size = 0;
  if (changes.length > MAX_FILES) throw new Error("Push 文件数超过上限。");
  for (const change of changes) {
    validatePath(change.path);
    if (change.path.split("/").some(part => part.startsWith(".")) || names.has(change.path)) throw new Error("Push 包含隐藏或重复的文件路径。");
    names.add(change.path); size += (change.before?.length ?? 0) + (change.after?.length ?? 0);
    if (size > MAX_BYTES * 2) throw new Error("Push 文件内容超过大小上限。");
  }
  if (!changes.length) return { applied: [], failure: null };
  const chunk = await bridgePath(executable);
  const input = JSON.stringify({ serverUrl: server.href, projectId: project.id, changes: changes.map(change => ({ path: change.path, before: change.before?.toString("base64") ?? null, after: change.after?.toString("base64") ?? null })) });
  const output = await new Promise<string>((resolveOutput, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", BRIDGE, chunk], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const chunks: Buffer[] = []; let outputSize = 0, failed = false;
    const uncertain = () => {
      if (failed) return; failed = true; child.kill("SIGKILL");
      reject(new Error("Push 执行结果未确认，远端可能已更新；请重新检查远端，勿直接重试上传。"));
    };
    const timer = setTimeout(uncertain, 120000);
    child.stdout.on("data", (data: Buffer) => { outputSize += data.length; if (outputSize > 4 * 1024 * 1024) uncertain(); else chunks.push(data); });
    child.stderr.resume(); // Never return daemon diagnostics or session details to the UI.
    child.stdin.on("error", uncertain);
    child.on("error", uncertain);
    child.on("close", code => {
      clearTimeout(timer);
      if (failed) return;
      if (code !== 0) { uncertain(); return; }
      resolveOutput(Buffer.concat(chunks).toString("utf8"));
    });
    child.stdin.end(input);
  });
  try {
    const result = JSON.parse(output);
    if (!Array.isArray(result.applied) || result.applied.some((path: unknown) => typeof path !== "string" || !names.has(path)) || new Set(result.applied).size !== result.applied.length
      || result.failure !== null && (!result.failure || typeof result.failure.path !== "string" || result.failure.path !== "" && !names.has(result.failure.path) || typeof result.failure.message !== "string")) throw new Error();
    return result as RemoteWriteResult;
  } catch { throw new Error("Push 执行结果无法解析，远端可能已更新；请重新检查远端。"); }
}
