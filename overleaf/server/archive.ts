import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, rm, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import type { Project } from "../shared/contracts.ts";

const execute = promisify(execFile);
export const MAX_BYTES = 128 * 1024 * 1024;
export const MAX_FILES = 10000;
export type Snapshot = Map<string, Buffer>;

export function validatePath(path: string): void {
  if (!path || path.length > 4096 || path.startsWith("/") || /^[a-zA-Z]:/.test(path) || path.includes("\\") || /[\x00-\x1f\x7f]/.test(path)
    || path.split("/").some(part => !part || part === "." || part === "..")) throw new Error("项目包含不安全的文件路径。");
}

// Python's standard zipfile reader validates CRCs and avoids an added archive dependency.
const EXTRACT = String.raw`
import json, os, pathlib, stat, sys, zipfile
source, target = sys.argv[1:3]
limit = 128 * 1024 * 1024
with zipfile.ZipFile(source) as archive:
    entries = archive.infolist()
    if len(entries) > 10000 or sum(e.file_size for e in entries) > limit:
        raise ValueError('archive exceeds file or size limit')
    seen = set()
    for entry in entries:
        name = entry.filename.rstrip('/')
        parts = name.split('/')
        if not name or name.startswith('/') or '\\' in name or any(p in ('', '.', '..') for p in parts) or ':' in parts[0] or any(ord(c) < 32 or ord(c) == 127 for c in name):
            raise ValueError('unsafe archive path')
        if name in seen:
            raise ValueError('duplicate archive path')
        seen.add(name)
        kind = stat.S_IFMT(entry.external_attr >> 16)
        if kind not in (0, stat.S_IFREG, stat.S_IFDIR) or entry.flag_bits & 1:
            raise ValueError('unsupported archive entry')
        if any(p.startswith('.') for p in parts):
            continue
        dest = pathlib.Path(target).joinpath(*parts)
        if entry.is_dir():
            dest.mkdir(parents=True, exist_ok=True)
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            data = archive.read(entry)
            if len(data) != entry.file_size:
                raise ValueError('invalid archive length')
            with dest.open('xb') as output:
                output.write(data)
`;

export async function extractArchive(content: Buffer): Promise<Snapshot> {
  if (content.length > MAX_BYTES) throw new Error("下载包超过 128 MiB 上限。");
  const directory = await mkdtemp(join(tmpdir(), "paseo-overleaf-zip-"));
  try {
    const archive = join(directory, "project.zip");
    const output = join(directory, "files");
    await writeFile(archive, content, { mode: 0o600 });
    try { await execute("python3", ["-c", EXTRACT, archive, output], { timeout: 60000, maxBuffer: 16384 }); }
    catch { throw new Error("无法读取项目 ZIP：需要 Python 3，且压缩包必须包含安全的普通文件（最多 10000 项、解压后 128 MiB）。"); }
    const files: Snapshot = new Map();
    async function visit(path: string, prefix = "") {
      let entries;
      try { entries = await readdir(path, { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
      for (const entry of entries) {
        const name = prefix + entry.name;
        if (entry.isDirectory()) await visit(join(path, entry.name), `${name}/`);
        else files.set(name, await readFile(join(path, entry.name)));
      }
    }
    await visit(output);
    return files;
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function downloadProject(project: Project): Promise<Snapshot> {
  const server = new URL(project.serverUrl);
  if (server.pathname !== "/") throw new Error("单向 Pull 暂只支持部署在域名根目录的 Overleaf。");
  let cookie = process.env.LEAFRELAY_COOKIE;
  if (!cookie) {
    const config = process.env.LEAFRELAY_CONFIG ?? join(process.env.LEAFRELAY_HOME ?? join(homedir(), ".leafrelay"), "config.json");
    try {
      if ((await stat(config)).size > 4 * 1024 * 1024) throw new Error();
      const raw = JSON.parse(await readFile(config, "utf8"));
      const session = raw.servers?.[server.host];
      if (!session || typeof session.url !== "string" || new URL(session.url).origin !== server.origin) throw new Error();
      cookie = session.identity?.cookies;
    } catch { throw new Error("无法读取 LeafRelay 登录会话，请先登录 Overleaf。"); }
  }
  if (typeof cookie !== "string" || !cookie || /[\r\n]/.test(cookie)) throw new Error("没有有效的登录 Cookie，请先登录 Overleaf。");
  const url = new URL(`project/${encodeURIComponent(project.id)}/download/zip`, server);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    let response: Response;
    try {
      response = await fetch(url, { method: "GET", headers: { Cookie: cookie }, redirect: "manual", signal: controller.signal });
    } catch { throw new Error("无法下载 Overleaf 项目，请检查网络后重试。"); }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(response.status >= 300 && response.status < 400 || response.status === 401
        ? "Overleaf 登录已失效或需要重新登录。" : `Overleaf 下载失败（HTTP ${response.status}），请检查项目权限。`);
    }
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      for await (const chunk of response.body!) {
        size += chunk.length;
        if (size > MAX_BYTES) throw new Error("项目 ZIP 超过 128 MiB 上限。");
        chunks.push(chunk);
      }
    } catch { throw new Error("项目下载不完整或超过 128 MiB 上限，请重试。"); }
    const archive = Buffer.concat(chunks);
    if (archive.length < 4 || archive.readUInt32LE(0) !== 0x04034b50 && archive.readUInt32LE(0) !== 0x06054b50) throw new Error("Overleaf 未返回项目 ZIP，请重新登录并检查项目权限。");
    return await extractArchive(archive);
  } finally { clearTimeout(timer); }
}
