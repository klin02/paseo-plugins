import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import { proxySettings } from "../shared/proxy";

// Each installation runs in its own plugin process. Only agy children get the override.
let settings: PluginSettings<typeof proxySettings.schema>;
export function registerProxy(server: PluginServerContext) {
  settings = server.registerSettings(proxySettings);
  return settings;
}

export async function configuredPort(): Promise<string> {
  const state = await settings.read();
  if (state.status !== "ready") throw new Error("Invalid agy proxy settings. Reset them in Settings → Plugins.");
  return state.values.port;
}

export function localProxy(port: string): Record<string, string> {
  if (!port) return {};
  const http = `http://127.0.0.1:${port}`;
  const socks = `socks5h://127.0.0.1:${port}`;
  const bypass = "localhost,127.0.0.1,::1";
  return {
    HTTP_PROXY: http, http_proxy: http, HTTPS_PROXY: http, https_proxy: http,
    ALL_PROXY: socks, all_proxy: socks, NO_PROXY: bypass, no_proxy: bypass,
    GRPC_PROXY: http, grpc_proxy: http, NO_GRPC_PROXY: bypass, no_grpc_proxy: bypass,
  };
}

// Model, quota and login commands don't receive a Paseo session environment.
// Read only the provider's proxy keys; never forward unrelated provider secrets.
export async function agyEnv(): Promise<NodeJS.ProcessEnv> {
  const port = await configuredPort();
  const env = { ...process.env };
  if (port) return { ...env, ...localProxy(port) };
  const file = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "config.json");
  let provider: Record<string, unknown> | undefined;
  try {
    const raw = await readFile(file, "utf8");
    provider = JSON.parse(raw).agents?.providers?.["antigravity-cli"]?.env;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return env;
    // A parse error can contain fragments of the private config.
    throw new Error("Cannot read proxy settings from Paseo config.json. Check its permissions and JSON syntax.");
  }
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "GRPC_PROXY", "NO_GRPC_PROXY"]) {
    const value = provider?.[key] ?? provider?.[key.toLowerCase()];
    if (typeof value === "string") env[key] = env[key.toLowerCase()] = value;
  }
  return env;
}
