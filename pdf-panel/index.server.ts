import type { PluginServerContext, PluginServerContribution } from "@getpaseo/plugin/server";
import { logDownload } from "./shared/download";
export default function contribute(server: PluginServerContext): ReturnType<PluginServerContribution> {
  server.handle(logDownload, async (event) => {
    console.log("[pdf-download] " + JSON.stringify(event));
    return { ok: true };
  });
  return () => {};
}
