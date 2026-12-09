import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createUsageSource } from "./server/source.ts";

export default function contribute(server: PluginServerContext) {
  const source = createUsageSource();
  server.registerUsageSource(source);
  return () => source.close();
}
