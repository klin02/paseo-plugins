import type { PluginServerContext } from "@getpaseo/plugin/server";
import { mihomoSettings } from "./shared/settings.ts";
import { registerMihomoHandlers } from "./server/handlers.ts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(mihomoSettings);
  registerMihomoHandlers(server, settings);
  return () => {};
}
