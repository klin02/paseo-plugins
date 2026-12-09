import { readFile, realpath, stat, lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Project } from "../shared/contracts.ts";

export async function resolveDirectory(workspaceDirectory: string, directory: string): Promise<string> {
  if (isAbsolute(directory) || directory.includes("\0")) throw new Error("请选择工作区内的相对子目录。");
  const base = await realpath(workspaceDirectory);
  const root = await realpath(resolve(base, directory || "."));
  const path = relative(base, root);
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new Error("同步目录必须位于当前工作区内。");
  if (!(await stat(root)).isDirectory()) throw new Error("同步目标必须是目录。");
  return root;
}

export async function inspectProject(root: string): Promise<{ project: Project | null; associationError: string | null }> {
  try {
    const path = join(root, ".overleaf", "settings.json");
    if ((await stat(path)).size > 1024 * 1024) throw new Error("项目关联文件过大。");
    const raw = JSON.parse(await readFile(path, "utf8"));
    if (typeof raw.uri !== "string") throw new Error("缺少项目 uri。");
    const uri = new URL(raw.uri);
    // Match LeafRelay 0.2.10's encoded project query format.
    const id = new URLSearchParams(decodeURIComponent(uri.search.slice(1))).get("project");
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("无效的项目 ID。");
    const server = new URL(typeof raw.serverUrl === "string" ? raw.serverUrl : `https://${typeof raw.serverName === "string" ? raw.serverName : uri.host}/`);
    if (!["http:", "https:"].includes(server.protocol) || server.username || server.password || server.search || server.hash) throw new Error("无效的 Overleaf 服务器地址。");
    const name = typeof raw.projectName === "string" ? raw.projectName : decodeURIComponent(uri.pathname.split("/").filter(Boolean)[0] ?? id);
    return { project: { id, name, serverUrl: server.href, url: new URL(`project/${encodeURIComponent(id)}`, server.href.endsWith("/") ? server : `${server.href}/`).href }, associationError: null };
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return { project: null, associationError: missing ? "未找到项目关联。可在下面填写 Overleaf 项目链接，为空目录创建关联；也可选择已有 LeafRelay 副本。" : `无法读取项目关联：${error instanceof SyntaxError ? "JSON 格式无效。" : error instanceof Error ? error.message : "未知错误。"}` };
  }
}

export function parseProjectLink(value: string, name = ""): Project {
  const url = new URL(value.trim());
  const match = /^\/project\/([a-fA-F0-9]{24})\/?$/.exec(url.pathname);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !match) {
    throw new Error("请输入完整项目链接，例如 https://www.overleaf.com/project/0123456789abcdef01234567。");
  }
  const server = new URL("/", url.origin);
  return { id: match[1], name: name.trim() || match[1], serverUrl: server.href, url: new URL(`project/${match[1]}`, server).href };
}

export async function createAssociation(workspaceDirectory: string, directory: string, projectUrl: string, projectName = ""): Promise<string> {
  const project = parseProjectLink(projectUrl, projectName);
  if (isAbsolute(directory) || directory.includes("\0") || directory.split(/[\\/]/).includes("..")) throw new Error("请选择工作区内的相对子目录。");
  const base = await realpath(workspaceDirectory);
  const requested = resolve(base, directory || ".");
  const path = relative(base, requested);
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new Error("关联目录必须位于当前工作区内。");
  let current = base;
  for (const part of path.split(sep).filter(Boolean)) {
    current = join(current, part);
    try { await mkdir(current); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("新关联目录不能包含符号链接或文件。");
  }
  const root = await resolveDirectory(base, path);
  if ((await readdir(root)).length) throw new Error("首次关联请选择空目录或新子目录，已有文件不会被覆盖。");
  // Exclusive creation also arbitrates simultaneous association requests.
  const metadata = join(root, ".overleaf");
  await mkdir(metadata, { mode: 0o700 });
  const server = new URL(project.serverUrl);
  const uri = `overleaf-workshop://${server.host}/${encodeURIComponent(project.name)}?${encodeURIComponent(`project=${project.id}`)}`;
  await writeFile(join(metadata, "settings.json"), JSON.stringify({
    uri, serverName: server.host, serverUrl: project.serverUrl, projectName: project.name,
  }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return root;
}
