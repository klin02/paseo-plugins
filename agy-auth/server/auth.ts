import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";

type Paseo = PluginHandlerContext["paseo"];
const exec = promisify(execFile);
const proxyKeys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"] as const;

// The public config RPC omits provider environments. Read the daemon's provider
// proxy for network requests and inherit the process environment for local operations.
async function quotaProxy(): Promise<NodeJS.ProcessEnv> {
  const daemonHome = process.env.PASEO_HOME || join(homedir(), ".paseo");
  let config;
  try {
    config = JSON.parse(await readFile(join(daemonHome, "config.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("无法读取 Paseo 主机配置中的 Antigravity 代理。");
  }
  const providerEnv = config?.agents?.providers?.["antigravity-cli"]?.env;
  const proxy: NodeJS.ProcessEnv = {};
  for (const key of proxyKeys) {
    const value = providerEnv?.[key] ?? providerEnv?.[key.toLowerCase()];
    if (typeof value === "string") proxy[key] = proxy[key.toLowerCase()] = value;
  }
  return proxy;
}

export async function runAuth(args: string[]) {
  const env = {
    ...process.env,
    ...(args[0] === "usage" ? await quotaProxy() : {}),
    AGY_AUTH_NO_UPDATE_CHECK: "1",
    AGY_AUTH_AGY_PATH: process.env.AGY_AUTH_AGY_PATH ?? join(homedir(), ".local", "bin", "agy"),
  };
  try {
    const { stdout } = await exec(
      join(homedir(), ".local", "bin", "agy-auth"),
      [...args, "--json"],
      { env, timeout: 25_000, maxBuffer: 1024 * 1024 },
    );
    return z.object({ schema_version: z.literal(1), data: z.unknown() }).parse(JSON.parse(stdout)).data;
  } catch (error) {
    const failure = error as { code?: string; killed?: boolean; stdout?: string };
    if (failure.code === "ENOENT") throw new Error("此主机未安装 ~/.local/bin/agy-auth。");
    if (failure.killed) throw new Error("agy-auth 请求超时，请重试。");
    // Child diagnostics may contain credentials or proxy URLs.
    const code = cliErrorCode(failure.stdout);
    if (code === "credential_not_found") throw new Error("请先在这台主机用 agy 登录。");
    if (code === "account_not_found") throw new Error("请先保存至少一个账号。");
    if (code === "credential_write_failed" || code === "backup_error") {
      throw new Error("凭据写入失败。请在主机上运行 agy-auth status 检查存储。");
    }
    throw new Error("agy-auth 执行失败。请在主机上运行 agy-auth status 检查。");
  }
}

function cliErrorCode(stdout?: string) {
  if (!stdout) return undefined;
  try {
    return z.object({ error: z.object({ code: z.string() }) }).safeParse(JSON.parse(stdout)).data?.error.code;
  } catch {
    return undefined;
  }
}

export function parseOutput<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error("agy-auth 返回了无法识别的数据。");
  return result.data;
}

const agyProviders = new Set(["antigravity-cli", "antigravity", "better-paseo-antigravity", "better-paseo-antigravity-custom"]);

export async function listLiveAgy(paseo: Paseo) {
  const live = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({
      filter: { includeArchived: false, includeBackground: true, statuses: ["idle", "initializing", "running", "error"] },
      page: { limit: 100, cursor },
    });
    for (const { agent } of page.entries) {
      if (agyProviders.has(agent.provider.split("/")[0]) && !agent.archivedAt && agent.status !== "closed") {
        live.push(agent);
      }
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return live;
}

type LiveAgent = Awaited<ReturnType<typeof listLiveAgy>>[number];
export function canReload(agent: LiveAgent) {
  return (agent.status === "idle" || agent.status === "error") &&
    !agent.activeTurn && !agent.pendingPermissions?.length && !agent.backgroundWork?.count;
}
