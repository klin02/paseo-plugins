import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type UsageBalance,
  type UsageReport,
  type UsageWindow,
  windowFromUsedPct,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";

const amount = z.number().nonnegative().nullish();
const usageSchema = z.object({
  isValid: z.boolean(),
  unit: z.literal("USD").optional(),
  planName: z.string().nullish(),
  subscription: z.object({
    daily_limit_usd: amount,
    daily_usage_usd: amount,
    weekly_limit_usd: amount,
    weekly_usage_usd: amount,
    monthly_limit_usd: amount,
    monthly_usage_usd: amount,
  }).nullish(),
});

const periods = [
  { id: "daily", label: "Daily", shortLabel: "Day" },
  { id: "weekly", label: "Weekly", shortLabel: "Week" },
  { id: "monthly", label: "Monthly", shortLabel: "Month" },
] as const;

const bearerToken = /^[A-Za-z0-9_~+./-]+=*$/;

export function keyFromDshCredentials(content: string): string | undefined {
  // DSH writes refs as a block mapping with scalar values.
  let inRefs = false;
  let key: string | undefined;
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (/^\S/.test(line)) inRefs = /^refs:[ \t]*(?:#.*)?$/.test(line);
    if (!inRefs) continue;
    const match = /^  SUB2API_API_KEY:[ \t]+(?:"([^"]*)"|'([^']*)'|([^\s#]+))[ \t]*(?:#.*)?$/.exec(line);
    if (!match) continue;
    const value = match[1] ?? match[2] ?? match[3];
    if (key || !bearerToken.test(value)) return undefined;
    key = value;
  }
  return key;
}

export async function readApiKey(): Promise<string | undefined> {
  const override = process.env.KXYAI_API_KEY?.trim();
  if (override) return bearerToken.test(override) ? override : undefined;
  try {
    return keyFromDshCredentials(await readFile(join(homedir(), ".dsh", ".credentials.yaml"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function subscriptionReport(raw: unknown): UsageReport {
  const result = usageSchema.safeParse(raw);
  if (!result.success) return { status: "error", error: "KXYAI returned an unexpected usage response." };
  const { isValid, unit, planName, subscription } = result.data;
  if (!isValid || unit !== "USD" || !subscription) {
    return {
      status: "unavailable",
      problem: { kind: "no_quota", detail: "KXYAI did not return a USD subscription for this API key." },
    };
  }

  const windows: UsageWindow[] = [];
  const balances: UsageBalance[] = [];
  for (const period of periods) {
    const limit = subscription[`${period.id}_limit_usd`];
    const used = subscription[`${period.id}_usage_usd`];
    if (limit == null || limit === 0 || used == null) continue;
    windows.push(windowFromUsedPct({
      ...period, summary: true, utilizationPct: Math.min(100, 100 * (used / limit)),
    }));
    balances.push({
      id: period.id, label: period.label, used, limit, unit: "usd",
    });
  }
  if (!windows.length) {
    return {
      status: "unavailable",
      problem: { kind: "no_quota", detail: "KXYAI did not return any finite subscription limits." },
    };
  }
  return { status: "available", planLabel: planName ?? undefined, windows, balances };
}

export async function fetchUsage(
  key: string,
  fetchApi: typeof fetch = fetch,
): Promise<UsageReport> {
  try {
    const response = await fetchApi("https://api.kxyai.top/v1/usage", {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401 || response.status === 403) {
      return { status: "unavailable", problem: { kind: "rejected", status: response.status } };
    }
    if (!response.ok) return { status: "error", error: `KXYAI usage returned HTTP ${response.status}.` };
    return subscriptionReport(await response.json());
  } catch (error) {
    return {
      status: "error",
      error: error instanceof SyntaxError
        ? "KXYAI returned invalid usage JSON."
        : "Could not reach the KXYAI usage API.",
    };
  }
}
