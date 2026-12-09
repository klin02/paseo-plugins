import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { accounts, listAccounts, readQuota, reloadAgents, saveAccount, switchAccount, usage } from "./shared/accounts";
import { canReload, listLiveAgy, parseOutput, runAuth } from "./server/auth";

export default function contribute(server: PluginServerContext) {
  let changing = false;
  const list = async () => parseOutput(accounts, await runAuth(["list", "--no-sync", "--no-usage"]));
  async function exclusive<T>(action: () => Promise<T>) {
    if (changing) throw new Error("已有账号操作或会话重载正在进行。");
    changing = true;
    try {
      return await action();
    } finally {
      changing = false;
    }
  }

  server.handle(listAccounts, () => list());
  server.handle(readQuota, async () => {
    const result = parseOutput(usage, await runAuth(["usage", "--all"]));
    return { accounts: result.accounts.map((row) => ({
      ...row, usage_error: row.usage_error ? "额度读取失败，请检查该账号的登录状态和网络。" : undefined,
    })) };
  });
  server.handle(saveAccount, () => exclusive(async () => {
    await runAuth(["add", "--target=cli"]);
    return list();
  }));
  server.handle(switchAccount, ({ id }, { paseo }) => exclusive(async () => {
    const before = await list();
    if (!before.accounts.some((row) => row.id === id)) throw new Error("该账号已不在保存列表中。");
    if (before.current && !before.current.stored) throw new Error("请先保存当前 CLI 登录，再切换账号。");
    if ((await listLiveAgy(paseo)).some((agent) => !canReload(agent))) {
      throw new Error("有 Antigravity 会话仍在运行或等待处理，请完成后再切换。");
    }
    const result = parseOutput(z.object({ cli_switched: z.boolean() }), await runAuth(["switch", "--target=cli", id]));
    const after = await list();
    if (!result.cli_switched || after.current?.id !== id) {
      throw new Error("切换后无法确认当前 CLI 账号。请检查 agy-auth status。");
    }
    return after;
  }));
  server.handle(reloadAgents, (_, { paseo }) => exclusive(async () => {
    const live = await listLiveAgy(paseo);
    const candidates = live.filter(canReload);
    const result = { reloaded: 0, skipped: live.length - candidates.length, failed: 0 };
    await Promise.all(candidates.map(async (candidate) => {
      try {
        const agent = paseo.agents.ref(candidate.id);
        const snapshot = await agent.refresh();
        if (!snapshot || !canReload(snapshot.agent) || snapshot.agent.archivedAt) {
          result.skipped++;
          return;
        }
        const reopened = await agent.reload();
        if (!reopened || reopened.agent.status === "error") result.failed++;
        else result.reloaded++;
      } catch {
        result.failed++;
      }
    }));
    return result;
  }));
  return () => {};
}
