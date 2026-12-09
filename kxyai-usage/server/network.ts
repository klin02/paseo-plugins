import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as http from "node:http";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

const networkConfig = z.object({ proxyFile: z.string().trim().min(1) });
const defaultConfigPath = join(homedir(), ".config", "kxyai-usage", "network.json");

export function configureProxy(configPath = defaultConfigPath) {
  let content: string;
  try {
    content = readFileSync(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }

  try {
    const { proxyFile } = networkConfig.parse(JSON.parse(content));
    const path = proxyFile.startsWith("~/") ? join(homedir(), proxyFile.slice(2))
      : isAbsolute(proxyFile) ? proxyFile : resolve(dirname(configPath), proxyFile);
    const source = readFileSync(path, "utf8");
    const firstLine = source.split(/\r?\n/).map(line => line.trim())
      .find(line => line && !line.startsWith("#") && !line.startsWith(";"));
    const address = firstLine?.startsWith("[")
      ? execFileSync("git", ["config", "--file", path, "--get-urlmatch", "http.proxy", "https://github.com/"], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2_000,
      }).trim()
      : firstLine;
    const proxy = new URL(address ?? "");
    if (!["http:", "https:"].includes(proxy.protocol) || proxy.pathname !== "/" || proxy.search || proxy.hash) {
      throw new Error();
    }
    return http.setGlobalProxyFromEnv({ HTTPS_PROXY: proxy.href, NO_PROXY: "" });
  } catch {
    throw new Error("KXYAI proxy configuration is invalid or unavailable. Check network.json, its proxyFile, and the Node.js version.");
  }
}
