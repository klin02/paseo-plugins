import type { ChildProcess } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { spawnProcess, type UsageReport, type UsageSourceRegistration } from "@getpaseo/plugin/server";
import { hashAccountKey, windowFromUsedPct } from "@getpaseo/plugin/server/usage";

import { readerSource } from "./reader-source.ts";

const inputSchema = z.object({}).strict();
const snapshotSchema = z.object({
  account: z.string().min(1),
  plan: z.string().nullable(),
  windows: z.array(z.object({
    id: z.string(), label: z.string(), shortLabel: z.string(), summary: z.boolean(),
    remainingPct: z.number().min(0).max(100), resetsAt: z.string().datetime().nullable(),
  })).min(1),
});
type Snapshot = z.infer<typeof snapshotSchema>;

export function reportFromSnapshot(snapshot: Snapshot): UsageReport {
  return {
    status: "available",
    ...(snapshot.plan ? { planLabel: snapshot.plan } : {}),
    windows: snapshot.windows.map(({ remainingPct, ...window }) => windowFromUsedPct({
      ...window,
      utilizationPct: Math.round((100 - remainingPct) * 100) / 100,
    })),
    details: [
      { id: "account", label: "Account", value: snapshot.account },
      { id: "source", label: "Source", value: "Official agy /usage" },
    ],
  };
}

async function launch() {
  const paseoHome = process.env.PASEO_HOME || path.join(homedir(), ".paseo");
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(await readFile(path.join(paseoHome, "config.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const provider = z.object({
    agents: z.object({ providers: z.record(z.string(), z.unknown()).optional() }).optional(),
  }).parse(config).agents?.providers?.antigravity;
  const settings = z.object({
    command: z.array(z.string().min(1)).min(1).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }).parse(provider ?? {});
  return {
    command: settings.command ?? ["agy"],
    env: { ...process.env, ...settings.env },
  };
}

async function executable(command: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const candidates = command.includes(path.sep)
    ? [command]
    : (env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, command));
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); return true; } catch { /* Try the next PATH entry. */ }
  }
  return false;
}

async function readSnapshot(children: Set<ChildProcess>, isClosed: () => boolean): Promise<Snapshot> {
  const { command, env } = await launch();
  if (isClosed()) throw new Error("Antigravity usage source is stopping");
  return new Promise((resolve, reject) => {
    const child = spawnProcess("python3", ["-c", readerSource, ...command], { env, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    let output = "";
    const deadline = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Antigravity quota read timed out"));
    }, 18_000);
    child.stdout?.on("data", (data: Buffer) => {
      output += data.toString();
      if (output.length > 128 * 1024) child.kill("SIGTERM");
    });
    child.stderr?.resume();
    child.on("error", (error: Error) => { clearTimeout(deadline); reject(error); });
    child.on("close", (code) => {
      clearTimeout(deadline);
      children.delete(child);
      try {
        const data: unknown = JSON.parse(output);
        if (code !== 0) {
          const message = z.object({ error: z.string() }).safeParse(data);
          throw new Error(message.success ? message.data.error : "Antigravity quota reader failed");
        }
        resolve(snapshotSchema.parse(data));
      } catch (error) { reject(error); }
    });
  });
}

export function createUsageSource(): UsageSourceRegistration & { close(): Promise<void> } {
  const children = new Set<ChildProcess>();
  let closed = false;
  return {
    async close() {
      closed = true;
      await Promise.all([...children].map((child) => new Promise<void>((resolve) => {
        const kill = setTimeout(() => child.kill("SIGKILL"), 1000);
        child.once("close", () => { clearTimeout(kill); resolve(); });
        child.kill("SIGTERM");
      })));
    },
    id: "klin02-antigravity-usage",
    label: "Antigravity",
    input: inputSchema,
    async discover(scope) {
      if (process.platform !== "linux" || (scope.kind === "session" && scope.provider !== "antigravity")) return [];
      let selected;
      try { selected = await launch(); } catch { return []; }
      const { command, env } = selected;
      if (!await executable(command[0], env)) return [];
      // One CLI login store per home; changing its account keeps the same report identity.
      return [{
        key: hashAccountKey(path.join(env.HOME || homedir(), ".gemini", "antigravity-cli")),
        label: "Google account", harness: "Antigravity", input: {},
      }];
    },
    async fetch(input) {
      inputSchema.parse(input);
      if (closed) return { status: "error", error: "Antigravity usage source is stopping" };
      try { return reportFromSnapshot(await readSnapshot(children, () => closed)); }
      catch (error) {
        return { status: "error", error: error instanceof Error ? error.message : "Cannot read Antigravity quota" };
      }
    },
  };
}
