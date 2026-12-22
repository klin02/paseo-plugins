// Modified from yantaolu/paseo-agy-switch 0.1.1 for session-aware switching. See README.md.
import { registerProxy } from "./server/provider-proxy";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  cancelAddAccountRpc,
  completeAddAccountRpc,
  deleteAccountRpc,
  getStateRpc,
  saveAccountRpc,
  startAddAccountRpc,
  switchAccountRpc,
} from "./shared/contracts";
import { restartAgySessions } from "./server/sessions";
import { SwitcherService } from "./server/service";
import { createAntigravityUsageSource } from "./server/usage";

export default function contribute(server: PluginServerContext) {
  registerProxy(server);
  const service = new SwitcherService();

  server.handle(getStateRpc, async (input) => service.getState(input));
  server.handle(saveAccountRpc, async ({ alias }) => service.saveCurrentAccount(alias));
  server.handle(switchAccountRpc, async ({ accountId }, { paseo }) =>
    service.switchAccount(accountId, () => restartAgySessions(paseo)));
  server.handle(deleteAccountRpc, async ({ accountId }) => service.deleteAccount(accountId));
  server.handle(startAddAccountRpc, async () => service.startAddAccount());
  server.handle(completeAddAccountRpc, async (input) => service.completeAddAccount(input));
  server.handle(cancelAddAccountRpc, async ({ loginId }) => service.cancelAddAccount(loginId));
  server.registerUsageSource(createAntigravityUsageSource(service));

  return async () => {
    await service.dispose();
  };
}
