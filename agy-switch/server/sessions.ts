import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { findRunningAgyPids } from "./credentials";

type Paseo = PluginHandlerContext["paseo"];
type Agent = NonNullable<Awaited<ReturnType<ReturnType<Paseo["agents"]["ref"]>["refresh"]>>>["agent"];

const persistenceSchema = z.object({
  version: z.literal(1),
  data: z.object({
    accountId: z.string().min(1).optional(),
    conversationId: z.string().min(1).nullable(),
  }),
});

async function workers() {
  const pids = await findRunningAgyPids();
  const result = [];
  for (const pid of pids) {
    let agentId: string | undefined;
    let home: string | undefined;
    if (process.platform === "linux") {
      try {
        const env = (await readFile(`/proc/${pid}/environ`, "utf8")).split("\0");
        agentId = env.find(v => v.startsWith("PASEO_AGENT_ID="))?.slice("PASEO_AGENT_ID=".length);
        home = env.find(v => v.startsWith("HOME="))?.slice(5);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        // Inaccessible ownership is handled like a standalone terminal.
      }
    }
    result.push({ pid, agentId, home });
  }
  return result;
}

function persistence(agent: Agent) {
  if (agent.provider !== "antigravity-cli" || agent.archivedAt || agent.status === "closed") return;
  const parsed = persistenceSchema.safeParse(agent.persistence?.metadata?.pluginProviderPersistence);
  return parsed.success ? parsed.data.data : undefined;
}

function requireIdle(agent: Agent) {
  if ((agent.status !== "idle" && agent.status !== "error") || agent.activeTurn ||
      agent.pendingPermissions?.length || agent.backgroundWork?.count) {
    throw new Error(`请等待 agy 会话「${agent.title || agent.id}」完成当前任务或处理待确认操作，再切换账号（${agent.id}）。`);
  }
}

type Worker = Awaited<ReturnType<typeof workers>>[number];

async function affectedSessions(paseo: Paseo, processes: Worker[]) {
  const sessions = new Map<string, string>();
  const unknown: number[] = [];
  for (const { pid, agentId, home } of processes) {
    const agent = agentId ? (await paseo.agents.ref(agentId).refresh())?.agent : undefined;
    const binding = agent && persistence(agent);
    if (!agent || !binding) {
      unknown.push(pid);
      continue;
    }
    if (binding.accountId && binding.accountId !== "default") {
      const base = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
      if (home !== join(base, "plugin-data", "antigravity-cli", "accounts", binding.accountId, "home")) {
        unknown.push(pid);
      }
      continue;
    }
    requireIdle(agent);
    if (!binding.conversationId) {
      throw new Error(`agy 会话 ${agent.id} 尚未保存对话 ID，请稍后重试。`);
    }
    sessions.set(agent.id, binding.conversationId);
  }
  if (unknown.length) {
    throw new Error(`请先退出使用当前凭据的独立 agy，或检查未能识别的进程（PID ${unknown.join(", ")}），然后重试。`);
  }
  return sessions;
}

export async function restartAgySessions(paseo: Paseo, scan = workers) {
  const targets = await affectedSessions(paseo, await scan());
  for (const [id, conversationId] of targets) {
    const ref = paseo.agents.ref(id);
    const current = (await ref.refresh())?.agent;
    if (current?.status === "closed") continue;
    if (!current || persistence(current)?.conversationId !== conversationId) {
      throw new Error(`agy 会话 ${id} 已发生变化，请重试切号。`);
    }
    requireIdle(current);
    // The CLI provider only starts its new worker on the next turn.
    const reopened = (await ref.reload())?.agent;
    if (reopened?.id !== id || reopened.status !== "idle" ||
        persistence(reopened)?.conversationId !== conversationId) {
      throw new Error(`未能恢复原 agy 会话 ${id}，已取消切号。`);
    }
  }
  if ((await affectedSessions(paseo, await scan())).size) {
    throw new Error("切号期间有 agy 会话重新开始工作，请等当前任务完成后重试。");
  }
}
