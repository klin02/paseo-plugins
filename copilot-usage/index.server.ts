import type { PluginServerContext } from "@getpaseo/plugin/server";
import { inputSchema, discover, fetchUsage } from "./server/usage.ts";

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "copilot-quota",
    label: "GitHub Copilot quota",
    input: inputSchema,
    discover: (scope) => scope.kind === "global" ? discover() : Promise.resolve([]),
    fetch: (input) => fetchUsage(inputSchema.parse(input)),
  });
  return () => {};
}
