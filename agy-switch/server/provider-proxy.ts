import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
const env = config.agents?.providers?.["antigravity-cli"]?.env;
for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]) {
  const value = env?.[key] ?? env?.[key.toLowerCase()];
  if (typeof value === "string") {
    process.env[key] = value;
    process.env[key.toLowerCase()] = value;
  }
}
