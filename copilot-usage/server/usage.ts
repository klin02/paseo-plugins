import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { UsageAccount, UsageBalance, UsageDetail, UsageReport, UsageWindow } from "@getpaseo/plugin/server/usage";

export const inputSchema = z.object({
  store: z.enum(["env", "file"]),
  locator: z.string().min(1),
}).strict();
type UsageInput = z.infer<typeof inputSchema>;

const number = z.number().finite().nonnegative().nullish();
const quotaSchema = z.object({
  unlimited: z.boolean().nullish(),
  token_based_billing: z.boolean().nullish(),
  entitlement: number,
  quota_remaining: number,
  remaining: number,
  percent_remaining: number,
  quota_reset_at: number,
});
const responseSchema = z.object({
  login: z.string().nullish(),
  copilot_plan: z.string().nullish(),
  token_based_billing: z.boolean().nullish(),
  quota_reset_date: z.string().nullish(),
  quota_reset_date_utc: z.string().nullish(),
  quota_snapshots: z.record(z.string(), quotaSchema).nullish(),
});

async function readToken(input: UsageInput): Promise<string | undefined> {
  if (input.store === "env") return process.env[input.locator];
  try {
    const raw = await fs.readFile(input.locator, "utf8");
    return raw.match(/oauth_token:\s*["']?([a-zA-Z0-9_-]+)["']?/)?.[1];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function discover(): Promise<UsageAccount[]> {
  const candidates: UsageInput[] = ["COPILOT_TOKEN", "GITHUB_TOKEN", "GITHUB_PAT"]
    .map((locator) => ({ store: "env", locator }));
  if (process.env.APPDATA) candidates.push({
    store: "file", locator: join(process.env.APPDATA, "GitHub CLI", "hosts.yml"),
  });
  candidates.push({ store: "file", locator: join(homedir(), ".config", "gh", "hosts.yml") });
  for (const input of candidates) {
    if (await readToken(input)) return [{ key: "default", input }];
  }
  return [];
}

function isoDate(value: string | number | null | undefined): string | null {
  if (value == null) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
const clamp = (value: number) => Math.max(0, Math.min(100, value));

export function quotaReport(raw: unknown): UsageReport {
  const response = responseSchema.parse(raw);
  const reset = isoDate(response.quota_reset_date_utc) ?? isoDate(response.quota_reset_date);
  const windows: UsageWindow[] = [];
  const balances: UsageBalance[] = [];
  const details: UsageDetail[] = [];
  let hasUnlimitedQuota = false;
  if (response.login) details.push({ id: "account", label: "Account", value: response.login });
  if (reset) details.push({ id: "reset", label: "Quota reset (UTC)", value: reset });

  for (const [id, defaultLabel] of [
    ["premium_interactions", "Premium requests"], ["chat", "Chat"], ["completions", "Completions"],
  ] as const) {
    const quota = response.quota_snapshots?.[id];
    if (!quota) continue;
    const credits = id === "premium_interactions" && (quota.token_based_billing ?? response.token_based_billing ?? false);
    const label = credits ? "AI credits" : defaultLabel;
    if (quota.unlimited) {
      hasUnlimitedQuota = true;
      details.push({ id, label, value: "Unlimited" });
      continue;
    }
    const resetsAt = quota.quota_reset_at
      ? isoDate(quota.quota_reset_at * 1000) ?? reset : reset;
    const limit = quota.entitlement ?? undefined;
    // VS Code uses quota_remaining with entitlement; credits_used has a different basis.
    const remaining = quota.quota_remaining ?? quota.remaining ?? (
      limit != null && quota.percent_remaining != null ? limit * clamp(quota.percent_remaining) / 100 : undefined
    );
    const remainingPct = quota.percent_remaining != null ? clamp(quota.percent_remaining)
      : limit && remaining != null ? clamp(100 * remaining / limit) : undefined;
    if (remainingPct != null) windows.push({
      id, label, shortLabel: credits ? "Credits" : label, summary: true,
      usedPct: Number((100 - remainingPct).toPrecision(12)), remainingPct, resetsAt,
    });
    if (remaining != null || limit != null) balances.push({
      id, label, unit: credits ? "credits" : "requests", limit, remaining,
      used: limit != null && remaining != null ? Math.max(0, limit - remaining) : undefined,
      resetsAt,
    });
  }
  if (!windows.length && !balances.length && !hasUnlimitedQuota) return {
    status: "unavailable", problem: { kind: "no_quota", detail: "GitHub did not return a finite Copilot quota for this account." },
  };
  return { status: "available", planLabel: response.copilot_plan ?? undefined, windows, balances, details };
}

export async function fetchUsage(input: UsageInput, fetchApi: typeof fetch = fetch): Promise<UsageReport> {
  const token = await readToken(input);
  if (!token) throw new Error("Copilot quota login store no longer exists");
  const result = await fetchApi("https://api.github.com/copilot_internal/user", {
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `token ${token}`, Accept: "application/json",
      "Editor-Version": "vscode/1.96.2", "Editor-Plugin-Version": "copilot-chat/0.26.7",
      "User-Agent": "GitHubCopilotChat/0.26.7", "X-Github-Api-Version": "2025-04-01",
    },
  });
  if (result.status === 401 || result.status === 403) return {
    status: "unavailable", problem: { kind: "rejected", status: result.status },
  };
  if (!result.ok) throw new Error(`Copilot quota API returned ${result.status}`);
  return quotaReport(await result.json());
}
