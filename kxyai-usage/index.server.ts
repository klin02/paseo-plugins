import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { getAgyUsage } from "./shared/agy.ts";
import { createAgyReader } from "./server/agy.ts";
import { getQuota } from "./shared/quota.ts";
import { getTelemetry } from "./shared/telemetry.ts";
import { createAccountReader } from "./server/account.ts";
import { configureProxy } from "./server/network.ts";
import { fetchUsage, readApiKey } from "./server/usage.ts";

export default function contribute(server: PluginServerContext) {
  const restoreProxy = configureProxy();
  const missingKey = "KXYAI API key is missing from the daemon credential store.";
  const { readTelemetry, readCosts } = createAccountReader();
  server.handle(getAgyUsage, createAgyReader());
  server.handle(getTelemetry, async ({ refreshDetails }) => {
    const key = await readApiKey();
    return key ? readTelemetry(key, refreshDetails) : { status: "unauthorized" as const };
  });
  server.registerUsageSource({
    id: "kxyai",
    label: "KXYAI",
    input: z.null(),
    async discover(scope) {
      if (scope.kind !== "global" || !(await readApiKey())) return [];
      return [{ key: "default", input: null }];
    },
    async fetch() {
      const key = await readApiKey();
      return key ? fetchUsage(key) : { status: "error", error: missingKey };
    },
  });
  server.handle(getQuota, async () => {
    const [costs, report] = await Promise.all([
      readCosts(),
      readApiKey().catch(() => undefined).then(key => key ? fetchUsage(key) : undefined),
    ]);
    const periods = (report?.status === "available" ? report.balances ?? [] : []).flatMap(({ id, label, used, limit }) =>
      used == null || limit == null ? [] : [{ id, label, used, limit }]
    );
    return { periods, ...costs };
  });
  return () => { restoreProxy?.(); };
}
