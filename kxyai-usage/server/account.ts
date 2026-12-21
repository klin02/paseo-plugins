import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { addOnFunds, performanceSnapshot } from "../shared/telemetry.ts";
import { parseChannels, parseErrors, summarizeUsage } from "./telemetry.ts";

const origin = "https://kxyai.top/api/v1";
const detailsRefreshMs = 5 * 60_000;
const credentialPath = join(homedir(), ".config", "kxyai-usage", "session.json");
const token = z.string().min(1).max(8192).regex(/^[A-Za-z0-9._~+/-]+=*$/);
const tokens = z.object({ access_token: token, refresh_token: token });
const envelope = z.object({ code: z.literal(0), data: z.unknown() });
const dailySpending = z.object({ total_actual_cost: z.number().nonnegative() });
const modelSpending = z.object({
  start_date: z.string(),
  end_date: z.string(),
  models: z.array(z.object({ model: z.string().min(1), actual_cost: z.number().nonnegative() })),
});
const usageDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
const page = z.object({ items: z.array(z.unknown()), pages: z.number().int().optional() });
const keyRow = z.object({ id: z.number().int().positive(), key: z.string() });
const concurrencyValue = z.object({ current_concurrency: z.number().int().nonnegative() });
const accountFunds = z.object({
  balance: z.number(),
  total_recharged: z.number().nonnegative().nullable().optional().catch(undefined),
});
const redeemHistory = z.object({
  items: z.array(z.object({
    type: z.string(),
    value: z.number(),
    used_at: z.iso.datetime({ offset: true }).nullish().catch(undefined),
    notes: z.string().nullish().catch(undefined),
  })),
  page: z.number().int().positive(),
  pages: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
type BalanceChange = z.infer<typeof redeemHistory>["items"][number];
const savedPerformance = z.object({
  keyHash: z.string(),
  keyId: z.number().int().positive(),
  usage: performanceSnapshot,
});

class PanelError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("KXYAI account request failed.");
    this.status = status;
  }
}

function needsRenewal(error: unknown) {
  return error instanceof PanelError && error.status === 401;
}

function requireValidSession(results: PromiseSettledResult<unknown>[]) {
  for (const result of results) {
    if (result.status === "rejected" && needsRenewal(result.reason)) throw result.reason;
  }
}

async function request(path: string, init: RequestInit, fetchApi = fetch) {
  const response = await fetchApi(origin + path, {
    ...init, redirect: "error", signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new PanelError(response.status);
  return envelope.parse(await response.json()).data;
}

async function readPrivateJson(path: string): Promise<unknown> {
  try {
    const info = await stat(path);
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) return null;
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writePrivateJson(path: string, value: unknown) {
  const directory = dirname(path);
  await mkdir(directory, { mode: 0o700, recursive: true });
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export async function authorizeAccount(email: string, password: string) {
  const result = await request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  await writePrivateJson(credentialPath, tokens.parse(result));
}

function creditedAddOnFunds(changes: BalanceChange[], totalRecharged: number) {
  let latestReset: { change: BalanceChange; time: number } | undefined;
  for (const change of changes) {
    if (change.type !== "admin_balance" || change.value >= 0 ||
        !/历史余额清理|余额清零|余额清空|清空余额|余额重置/.test(change.notes ?? "")) continue;
    if (!change.used_at) return null;
    const time = Date.parse(change.used_at);
    if (!latestReset || time > latestReset.time) latestReset = { change, time };
  }

  if (!latestReset) {
    return changes.reduce((credited, change) => credited + Math.min(0, change.value), totalRecharged);
  }

  // KXYAI can expire older credits while retaining redemptions from the same Beijing day.
  const notes = latestReset.change.notes ?? "";
  const boundary = notes.match(/北京时间\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s*前余额失效/);
  if (!boundary && notes.includes("保留")) return null;
  const cutoff = boundary ? Date.parse(`${boundary[1]}T${boundary[2]}:00+08:00`) : latestReset.time;
  if (!Number.isFinite(cutoff) || cutoff > latestReset.time) return null;

  let credited = 0;
  for (const change of changes) {
    if (change === latestReset.change) continue;
    if (!change.used_at) return null;
    const time = Date.parse(change.used_at);
    if (boundary ? time >= cutoff : time > cutoff) credited += change.value;
  }
  return credited;
}

async function readAddOnFunds(get: (endpoint: string) => Promise<unknown>): Promise<z.infer<typeof addOnFunds>> {
  const { balance, total_recharged } = accountFunds.parse(await get("/auth/me"));
  if (total_recharged == null) return { balance, used: null };

  try {
    const readPage = async (number: number) =>
      redeemHistory.parse(await get(`/redeem/history?page=${number}&page_size=100`));
    const first = await readPage(1);
    let count = 0;
    const changes: BalanceChange[] = [];
    for (let number = 1; number <= Math.max(first.pages, 1); number++) {
      const history = number === 1 ? first : await readPage(number);
      if (history.page !== number || history.total !== first.total || history.pages !== first.pages) {
        return { balance, used: null };
      }
      count += history.items.length;
      changes.push(...history.items.filter(({ type }) => type === "balance" || type === "admin_balance"));
    }
    const credited = count === first.total ? creditedAddOnFunds(changes, total_recharged) : null;
    const used = credited == null ? null : credited - balance;
    return { balance, used: used != null && Number.isFinite(used) && used >= -1e-8 ? Math.max(0, used) : null };
  } catch (error) {
    if (error instanceof PanelError && error.status === 401) throw error;
    return { balance, used: null };
  }
}

function collectDetails(get: (endpoint: string) => Promise<unknown>, query: string) {
  return Promise.allSettled([
    get(`/usage?${query}&page_size=100`).then(value => summarizeUsage(page.parse(value).items)),
    get("/channel-monitors").then(value => parseChannels(page.parse(value).items)),
    get(`/usage/errors?${query}&page_size=5`).then(value => parseErrors(page.parse(value).items)),
    readAddOnFunds(get),
  ]);
}

type Detail<T> = { value: T | undefined; stale: boolean };
type DetailSnapshot = {
  usage: Detail<ReturnType<typeof summarizeUsage>>;
  channels: Detail<ReturnType<typeof parseChannels>>;
  errors: Detail<ReturnType<typeof parseErrors>>;
  addOnFunds: Detail<z.infer<typeof addOnFunds>>;
};

function hasPerformance(usage: DetailSnapshot["usage"]["value"]) {
  return usage?.averageUploadMs != null || usage?.averageFirstMs != null || usage?.averageTps != null;
}

function keepLastDetail<T>(latest: PromiseSettledResult<T>, previous?: T): Detail<T> {
  return latest.status === "fulfilled"
    ? { value: latest.value, stale: false }
    : { value: previous, stale: previous !== undefined };
}

function mergeDetails(
  [usage, channels, errors, funds]: Awaited<ReturnType<typeof collectDetails>>,
  previous?: DetailSnapshot,
): DetailSnapshot {
  return {
    usage: keepLastDetail(usage, previous?.usage.value),
    channels: keepLastDetail(channels, previous?.channels.value),
    errors: keepLastDetail(errors, previous?.errors.value),
    addOnFunds: keepLastDetail(funds, previous?.addOnFunds.value),
  };
}

async function collectCosts(get: (endpoint: string) => Promise<unknown>, today: string) {
  const month = `${today.slice(0, 7)}-01`;
  const range = (start: string) => new URLSearchParams({
    start_date: start, end_date: today, timezone: "Asia/Shanghai",
  });
  const readModels = async (start: string) => {
    const report = modelSpending.parse(await get(`/usage/dashboard/models?${range(start)}`));
    if (report.start_date !== start || report.end_date !== today) {
      throw new Error("KXYAI returned model costs for an unexpected date range.");
    }
    return report.models.map(({ model, actual_cost }) => ({ model, cost: actual_cost }))
      .sort((a, b) => b.cost - a.cost || a.model.localeCompare(b.model));
  };
  const todayModels = readModels(today);
  const [spending, dailyModels, monthlyModels] = await Promise.allSettled([
    get(`/usage/stats?${range(today)}`).then(value => dailySpending.parse(value).total_actual_cost),
    todayModels,
    month === today ? todayModels : readModels(month),
  ]);
  requireValidSession([spending, dailyModels, monthlyModels]);
  return { spending, dailyModels, monthlyModels };
}

type AccountCosts = {
  todayActualCost?: number;
  modelCosts: { today?: { model: string; cost: number }[]; month?: { model: string; cost: number }[] };
  stale?: { spending: boolean; today: boolean; month: boolean };
  accountError?: string;
};

export function createAccountReader(path = credentialPath, fetchApi = fetch) {
  const performancePath = join(dirname(path), "performance.json");
  let matched: {
    apiKey: string;
    accessToken: string;
    id: number;
    details?: { fetchedAt: number; result: DetailSnapshot };
  } | undefined;
  let pending: { apiKey: string; refreshDetails: boolean; result: ReturnType<typeof read> } | undefined;
  let renewal: Promise<z.infer<typeof tokens>> | undefined;
  let lastCosts: { accessToken: string; day: string; value: AccountCosts } | undefined;

  const withToken = (accessToken: string) => (endpoint: string) => request(endpoint, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  }, fetchApi);

  async function renewSession(expired: z.infer<typeof tokens>) {
    const current = tokens.parse(await readPrivateJson(path));
    if (current.access_token !== expired.access_token || current.refresh_token !== expired.refresh_token) return current;
    const renewed = tokens.parse(await request("/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: current.refresh_token }),
    }, fetchApi));
    await writePrivateJson(path, renewed);
    return renewed;
  }

  async function withSession<T>(collect: (accessToken: string) => Promise<T>) {
    const rawSession = await readPrivateJson(path);
    if (rawSession == null) throw new PanelError(401);
    const session = tokens.parse(rawSession);
    try {
      return await collect(session.access_token);
    } catch (error) {
      if (!needsRenewal(error)) throw error;
    }
    renewal ??= renewSession(session).finally(() => { renewal = undefined; });
    const renewed = await renewal;
    return collect(renewed.access_token);
  }

  async function collect(apiKey: string, accessToken: string, refreshDetails: boolean) {
    const get = withToken(accessToken);
    if (matched?.apiKey !== apiKey || matched.accessToken !== accessToken) {
      let id: number | undefined;
      for (let number = 1; ; number++) {
        const { items, pages } = page.parse(await get(`/keys?page=${number}&page_size=100`));
        for (const row of items) {
          const result = keyRow.safeParse(row);
          if (result.success && result.data.key === apiKey) {
            id = result.data.id;
            break;
          }
        }
        if (id || number >= (pages ?? 1)) break;
      }
      if (!id) return { status: "unauthorized" as const };
      matched = { apiKey, accessToken, id };
    }
    const query = `api_key_id=${matched.id}&page=1&sort_by=created_at&sort_order=desc`;
    const fetchedAt = Date.now();
    const cached = matched.details;
    const useCache = !refreshDetails && cached && fetchedAt - cached.fetchedAt < detailsRefreshMs;
    const [[key], fresh] = await Promise.all([
      Promise.allSettled([get(`/keys/${matched.id}`).then(value => concurrencyValue.parse(value).current_concurrency)]),
      useCache ? undefined : collectDetails(get, query),
    ]);
    requireValidSession([key, ...(fresh ?? [])]);
    if (key.status === "rejected" && key.reason instanceof PanelError &&
        (key.reason.status === 403 || key.reason.status === 404)) {
      matched = undefined;
      return { status: "unauthorized" as const };
    }
    if (fresh) {
      const result = mergeDetails(fresh, cached?.result);
      const keyHash = createHash("sha256").update(apiKey).digest("hex");
      const [current] = fresh;
      const previous = cached?.result.usage.value;
      if (current.status === "fulfilled" && hasPerformance(current.value)) {
        await writePrivateJson(performancePath, { keyHash, keyId: matched.id, usage: current.value }).catch(() => {});
      } else if (hasPerformance(previous)) {
        result.usage = { value: previous, stale: true };
      } else {
        const saved = savedPerformance.safeParse(await readPrivateJson(performancePath).catch(() => null));
        if (saved.success && saved.data.keyHash === keyHash && saved.data.keyId === matched.id) {
          result.usage = { value: saved.data.usage, stale: true };
        }
      }
      matched.details = { fetchedAt, result };
    }
    const details = matched.details?.result;
    const usage = details?.usage.value;
    const channels = details?.channels.value;
    const errors = details?.errors.value;
    const funds = details?.addOnFunds.value;
    if (key.status === "rejected" && !usage && !channels && !errors && !funds) return { status: "unavailable" as const };
    return {
      status: "ready" as const,
      concurrency: key.status === "fulfilled" ? key.value : null,
      averageUploadMs: usage?.averageUploadMs ?? null,
      averageFirstMs: usage?.averageFirstMs ?? null,
      averageTps: usage?.averageTps ?? null,
      models: usage?.models ?? null,
      channels: channels ?? null,
      errors: errors ?? null,
      addOnFunds: funds ?? null,
      stale: {
        usage: details?.usage.stale ?? false,
        channels: details?.channels.stale ?? false,
        errors: details?.errors.stale ?? false,
        addOnFunds: details?.addOnFunds.stale ?? false,
      },
    };
  }

  async function read(apiKey: string, refreshDetails: boolean) {
    try {
      return await withSession(accessToken => collect(apiKey, accessToken, refreshDetails));
    } catch (error) {
      const unauthorized = error instanceof PanelError && [400, 401, 403].includes(error.status);
      return unauthorized ? { status: "unauthorized" as const } : { status: "unavailable" as const };
    }
  }

  function readTelemetry(apiKey: string, refreshDetails = false): ReturnType<typeof read> {
    if (pending) {
      if (pending.apiKey === apiKey && (!refreshDetails || pending.refreshDetails)) return pending.result;
      return pending.result.then(() => readTelemetry(apiKey, refreshDetails));
    }
    const result = read(apiKey, refreshDetails).finally(() => { pending = undefined; });
    pending = { apiKey, refreshDetails, result };
    return result;
  }

  async function readCosts(now = new Date()): Promise<AccountCosts> {
    const day = usageDate.format(now);
    try {
      return await withSession(async accessToken => {
        const { spending, dailyModels, monthlyModels } = await collectCosts(withToken(accessToken), day);
        const previous = lastCosts?.accessToken === accessToken && lastCosts.day === day ? lastCosts.value : undefined;
        const total = keepLastDetail(spending, previous?.todayActualCost);
        const today = keepLastDetail(dailyModels, previous?.modelCosts.today);
        const month = keepLastDetail(monthlyModels, previous?.modelCosts.month);
        const value = {
          todayActualCost: total.value,
          modelCosts: { today: today.value, month: month.value },
          stale: { spending: total.stale, today: today.stale, month: month.stale },
        };
        lastCosts = { accessToken, day, value };
        return value;
      });
    } catch (error) {
      lastCosts = undefined;
      const unauthorized = error instanceof PanelError && [400, 401, 403].includes(error.status);
      return {
        todayActualCost: undefined,
        modelCosts: {},
        accountError: unauthorized ? "KXYAI website authorization is unavailable." : "Could not read KXYAI website costs.",
      };
    }
  }

  return { readTelemetry, readCosts };
}
