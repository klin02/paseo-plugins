import { spawn } from "node:child_process";
import { accountServer, listAccounts } from "./accounts.ts";
import { bridgePath } from "./leafrelay.ts";
import type { Project } from "../shared/contracts.ts";

export type HistoryLabel = { id: string; comment: string; version: number; createdAt: string | null };

const LABEL_BRIDGE = String.raw`
import { pathToFileURL } from 'node:url';
let client;
try {
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  const { action, server, projectId, comment } = JSON.parse(Buffer.concat(parts).toString('utf8'));
  const module = await import(pathToFileURL(process.argv[1]).href);
  client = await module.o();
  let result, version;
  if (action === 'create') {
    const history = await client.callServer(server, 'proxyToHistoryApiAndGetUpdates', [projectId]);
    if (history?.type !== 'success' || !Array.isArray(history.updates?.updates)) throw new Error();
    version = history.updates.updates.length ? history.updates.updates[0]?.toV : 0;
    if (!Number.isSafeInteger(version) || version < 0) throw new Error();
    result = await client.callServer(server, 'createLabel', [projectId, comment, version]);
  } else if (action === 'list') {
    result = await client.callServer(server, 'getLabels', [projectId]);
  } else throw new Error();
  if (result?.type !== 'success' || !Array.isArray(result.labels) || result.labels.length > 10000) throw new Error();
  if (action === 'create' && (result.labels.length !== 1 || result.labels[0]?.comment !== comment || result.labels[0]?.version !== version)) throw new Error();
  process.stdout.write(JSON.stringify(result.labels.map(label => ({ id: label?.id, comment: label?.comment, version: label?.version, createdAt: label?.created_at }))));
} catch { process.exitCode = 1; }
finally { if (client) client.close(); }
`;

async function labelsAction(project: Project, action: "list" | "create", comment?: string): Promise<HistoryLabel[]> {
  const server = accountServer(project.serverUrl);
  if (!/^[a-fA-F0-9]{24}$/.test(project.id)) throw new Error("无效的 Overleaf 项目 ID。");
  if (process.env.LEAFRELAY_COOKIE) throw new Error("当前主机使用 LEAFRELAY_COOKIE 覆盖账号，请移除该环境变量后再管理保存账号的 History 标签。");
  if (!(await listAccounts()).some(account => account.serverUrl === server.href)) throw new Error("请先登录此 Overleaf 服务器，或在会话过期后重新登录。");
  const chunk = await bridgePath("leafrelay");
  const failure = () => new Error(action === "list" ? "无法读取 Overleaf History 标签，请检查登录、权限和网络后刷新。"
    : "History 标签创建结果未确认，远端可能已创建；请先刷新标签列表，勿直接重复提交。");
  // LeafRelay can retry HTTP writes internally; this bridge never retries an uncertain creation.
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", LABEL_BRIDGE, chunk], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const parts: Buffer[] = []; let size = 0, settled = false;
    const fail = () => { if (settled) return; settled = true; clearTimeout(timer); child.kill("SIGKILL"); reject(failure()); };
    const timer = setTimeout(fail, 60000);
    child.stdout.on("data", (part: Buffer) => { size += part.length; if (size > 4 * 1024 * 1024) fail(); else parts.push(part); });
    child.stderr.resume();
    child.stdin.on("error", fail); child.on("error", fail);
    child.on("close", code => { clearTimeout(timer); if (settled) return; if (code !== 0) { fail(); return; } settled = true; resolve(Buffer.concat(parts).toString("utf8")); });
    child.stdin.end(JSON.stringify({ action, server: server.href, projectId: project.id, comment }));
  });
  try {
    const rows = JSON.parse(output), ids = new Set<string>();
    if (!Array.isArray(rows) || rows.length > 10000) throw new Error();
    const labels: HistoryLabel[] = rows.map(row => {
      if (!row || typeof row.id !== "string" || !/^[a-fA-F0-9]{24}$/.test(row.id) || ids.has(row.id)
        || typeof row.comment !== "string" || row.comment.length > 10000 || /[\x00-\x1f\x7f]/.test(row.comment)
        || !Number.isSafeInteger(row.version) || row.version < 0) throw new Error();
      ids.add(row.id);
      const createdAt = typeof row.createdAt === "string" && Number.isFinite(Date.parse(row.createdAt)) ? new Date(row.createdAt).toISOString() : null;
      return { id: row.id, comment: row.comment, version: row.version, createdAt };
    });
    return labels.sort((a, b) => b.version - a.version || (b.createdAt ? Date.parse(b.createdAt) : 0) - (a.createdAt ? Date.parse(a.createdAt) : 0));
  } catch { throw failure(); }
}

export function listHistoryLabels(project: Project): Promise<HistoryLabel[]> {
  return labelsAction(project, "list");
}
export async function createHistoryLabel(project: Project, comment: string): Promise<HistoryLabel> {
  if (typeof comment !== "string" || /[\x00-\x1f\x7f]/.test(comment) || !comment.trim() || comment.trim().length > 200) throw new Error("请输入 1–200 个字符的 History 标签名称，请勿包含换行或控制字符。");
  const labels = await labelsAction(project, "create", comment.trim());
  return labels[0];
}
