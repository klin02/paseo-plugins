import { spawn } from "node:child_process";
import { accountServer, listAccounts } from "./accounts.ts";
import { bridgePath } from "./leafrelay.ts";
import type { RemoteProject } from "../shared/contracts.ts";

const LIST_BRIDGE = String.raw`
import { pathToFileURL } from 'node:url';
let client;
try {
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  const { server, projectIds } = JSON.parse(Buffer.concat(parts).toString('utf8'));
  const module = await import(pathToFileURL(process.argv[1]).href);
  client = await module.o();
  const result = await client.callServer(server, 'getProjectsJson', []);
  if (result?.type !== 'success' || !Array.isArray(result.projects)) throw new Error();
  const selected = projectIds === undefined ? null : new Set(projectIds);
  const rows = selected ? result.projects.filter(project => selected.has(project?.id ?? project?._id)) : result.projects;
  const projects = rows.map(project => {
    const updated = typeof project.lastUpdated === 'string' ? Date.parse(project.lastUpdated) : NaN;
    return { project, updated: Number.isFinite(updated) ? updated : -Infinity };
  });
  projects.sort((a, b) => a.updated === b.updated ? 0 : a.updated > b.updated ? -1 : 1);
  process.stdout.write(JSON.stringify(projects.map(({ project }) => ({ id: project.id ?? project._id, name: project.name, lastUpdated: typeof project.lastUpdated === 'string' && Number.isFinite(Date.parse(project.lastUpdated)) ? new Date(project.lastUpdated).toISOString() : null }))));
} catch { process.exitCode = 1; }
finally { if (client) client.close(); }
`;

export async function listProjects(serverUrl: string, projectIds?: string[]): Promise<RemoteProject[]> {
  const server = accountServer(serverUrl);
  if (process.env.LEAFRELAY_COOKIE) throw new Error("当前主机使用 LEAFRELAY_COOKIE 覆盖账号，请移除该环境变量后再读取保存账号的项目列表。");
  if (projectIds !== undefined) {
    if (!Array.isArray(projectIds) || projectIds.length > 100 || projectIds.some(id => typeof id !== "string" || !/^[a-fA-F0-9]{24}$/.test(id))) throw new Error("无效的已绑定项目 ID 列表。");
    if (!projectIds.length) return [];
  }
  if (!(await listAccounts()).some(account => account.serverUrl === server.href)) throw new Error("请先登录此 Overleaf 服务器，或在会话过期后重新登录。");
  const chunk = await bridgePath("leafrelay");
  const failure = () => new Error("无法读取 Overleaf 项目列表，请检查登录、权限和网络后刷新。");
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", LIST_BRIDGE, chunk], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const parts: Buffer[] = []; let size = 0, settled = false;
    const fail = () => { if (settled) return; settled = true; child.kill("SIGKILL"); reject(failure()); };
    const timer = setTimeout(fail, 60000);
    child.stdout.on("data", (part: Buffer) => { size += part.length; if (size > 4 * 1024 * 1024) fail(); else parts.push(part); });
    child.stderr.resume();
    child.stdin.on("error", fail); child.on("error", fail);
    child.on("close", code => { clearTimeout(timer); if (settled) return; if (code !== 0) { fail(); return; } settled = true; resolve(Buffer.concat(parts).toString("utf8")); });
    child.stdin.end(JSON.stringify({ server: server.href, projectIds }));
  });
  try {
    const rows = JSON.parse(output), ids = new Set<string>();
    if (!Array.isArray(rows) || rows.length > 10000) throw new Error();
    return rows.map(row => {
      if (!row || typeof row.id !== "string" || !/^[a-fA-F0-9]{24}$/.test(row.id) || ids.has(row.id) || typeof row.name !== "string" || row.name.length > 1000) throw new Error();
      ids.add(row.id);
      const lastUpdated = typeof row.lastUpdated === "string" && Number.isFinite(Date.parse(row.lastUpdated)) ? new Date(row.lastUpdated).toISOString() : null;
      return { id: row.id, name: row.name, lastUpdated, serverUrl: server.href, url: new URL(`project/${row.id}`, server).href };
    });
  } catch { throw failure(); }
}
