import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { cachedWeeklyReset } from "./agy-windows.ts";
import { agySnapshot } from "../shared/agy.ts";
import { geminiRate } from "../shared/gemini-cost.ts";
import { createPriceReader } from "./gemini-prices.ts";

const run = promisify(execFile);
type Snapshot = z.infer<typeof agySnapshot>;

async function scan() {
  // Paseo evaluates server bundles in memory. Resolve the sidecar from its directory installation.
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const config = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
  const root = config.plugins?.["kxyai-usage"]?.path;
  if (typeof root !== "string" || !isAbsolute(root)) throw new Error("Missing KXYAI plugin directory");
  const cache = join(homedir(), ".cache", "kxyai-usage", "agy-steps.json");
  const weeklyReset = await cachedWeeklyReset(join(home, "agy-switch"));
  const args = [join(root, "server", "agy_token_stats.py"), "--cache", cache];
  if (weeklyReset) args.push("--weekly-reset", weeklyReset);
  const { stdout } = await run("python3", args, { timeout: 300_000, maxBuffer: 1024 * 1024 });
  return agySnapshot.parse({ ...JSON.parse(stdout), weeklyReset });
}

export function createAgyReader() {
  const readPrices = createPriceReader();
  let current: { data: Snapshot; at: number; generation: number } | undefined;
  let pending: Promise<Snapshot> | undefined;
  let failedAt = 0;
  return async () => {
    const accountFile = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "agy-switch", "config.json");
    const generation = await stat(accountFile).then(info => info.mtimeMs, () => 0);
    if (current && current.generation === generation && Date.now() - current.at < 30_000 &&
        [current.data.dailyReset, current.data.weeklyReset].every(end => !end || Date.parse(end) > Date.now())) {
      return { status: "ready" as const, data: current.data };
    }
    const failure = "无法读取本机 agy 用量，请检查会话目录及 Python 环境。";
    if (Date.now() - failedAt < 15_000) throw new Error(failure);
    if (!pending) {
      pending = Promise.all([scan(), readPrices()]).then(([data, rates]) => {
        for (const row of data.models) row.rate = geminiRate(row.model, row.displayModel, rates);
        current = { data, at: Date.now(), generation };
        return data;
      }).catch(() => {
        failedAt = Date.now();
        throw new Error(failure);
      }).finally(() => { pending = undefined; });
    }
    // A cold scan may exceed the plugin RPC deadline. Clients poll the same scan.
    const controller = new AbortController();
    try {
      const data = await Promise.race([
        pending,
        delay(1500, undefined, { signal: controller.signal }),
      ]);
      return data ? { status: "ready" as const, data } : { status: "scanning" as const };
    } finally {
      controller.abort();
    }
  };
}
