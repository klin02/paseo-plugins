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
const page = z.object({ items: z.array(z.unknown()), pages: z.number().int().optional() });
const keyRow = z.object({ id: z.number().int().positive(), key: z.string() });
const concurrencyValue = z.object({ current_concurrency: z.number().int().nonnegative() });
const accountFunds = z.object({
  balance: z.number(),
  total_recharged: z.number().nonnegative().nullable().optional().catch(undefined),
}).transform(({ balance, total_recharged }) => ({ balance, totalRecharged: total_recharged ?? null }));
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

function collectDetails(get: (endpoint: string) => Promise<unknown>, query: string) {
  return Promise.allSettled([
    get(`/usage?${query}&page_size=100`).then(value => summarizeUsage(page.parse(value).items)),
    get("/channel-monitors").then(value => parseChannels(page.parse(value).items)),
    get(`/usage/errors?${query}&page_size=5`).then(value => parseErrors(page.parse(value).items)),
    get("/auth/me").then(value => accountFunds.parse(value)),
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

export function createAccountReader(path = credentialPath, fetchApi = fetch) {
  const performancePath = join(dirname(path), "performance.json");
  let matched: {
    apiKey: string;
    accessToken: string;
    id: number;
    details?: { fetchedAt: number; result: DetailSnapshot };
  } | undefined;
  let pending: { apiKey: string; refreshDetails: boolean; result: ReturnType<typeof read> } | undefined;

  async function collect(apiKey: string, accessToken: string, refreshDetails: boolean) {
    const get = (endpoint: string) => request(endpoint, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    }, fetchApi);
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
    for (const result of [key, ...(fresh ?? [])]) {
      if (result.status === "rejected" && result.reason instanceof PanelError && result.reason.status === 401) {
        throw result.reason;
      }
    }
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
      const rawSession = await readPrivateJson(path);
      if (rawSession == null) return { status: "unauthorized" as const };
      const session = tokens.parse(rawSession);
      try {
        return await collect(apiKey, session.access_token, refreshDetails);
      } catch (error) {
        if (!(error instanceof PanelError) || error.status !== 401) throw error;
      }
      const renewed = tokens.parse(await request("/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      }, fetchApi));
      matched = undefined;
      await writePrivateJson(path, renewed);
      return await collect(apiKey, renewed.access_token, refreshDetails);
    } catch (error) {
      const unauthorized = error instanceof PanelError && [400, 401, 403].includes(error.status);
      return unauthorized ? { status: "unauthorized" as const } : { status: "unavailable" as const };
    }
  }

  return function readAccount(apiKey: string, refreshDetails = false): ReturnType<typeof read> {
    if (pending) {
      if (pending.apiKey === apiKey && (!refreshDetails || pending.refreshDetails)) return pending.result;
      return pending.result.then(() => readAccount(apiKey, refreshDetails));
    }
    const result = read(apiKey, refreshDetails).finally(() => { pending = undefined; });
    pending = { apiKey, refreshDetails, result };
    return result;
  };
}
