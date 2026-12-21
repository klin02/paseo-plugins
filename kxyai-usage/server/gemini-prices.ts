import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { GeminiRate } from "../shared/agy.ts";

const url = "https://models.dev/experimental/v2.0/providers/google.json";
const hour = 3_600_000;
const price = z.number().positive().finite();
const dated = z.object({
  date: z.object({ gte: z.iso.date() }).strict(),
  not: z.object({ batch: z.object({ equals: z.literal(true) }).strict() }).strict().optional(),
}).strict();
const cache = z.object({ read: price, write: price.optional() });
const unit = z.object({ price, cache: cache.optional() });
// Aggregated usage cannot be priced by per-request context length. Reject
// unrecognized conditions instead of silently applying the cheapest tier.
const component = unit.extend({ overrides: z.array(unit.extend({ when: dated })).optional() });
const multiplier = z.union([
  z.object({ when: dated, factor: z.object({ text: price }) }),
  z.object({ when: z.object({ batch: z.object({ equals: z.literal(true) }) }).strict() }),
  z.object({ when: z.object({ service_tier: z.object({ equals: z.enum(["flex", "priority"]) }) }).strict() }),
]);
const model = z.object({
  type: z.literal("chat"),
  cost: z.object({
    text: z.object({ input: component, output: component }),
    multipliers: z.array(multiplier).optional(),
  }),
});
const provider = z.object({ id: z.literal("google"), models: z.record(z.string(), z.unknown()) });
const snapshot = z.object({ fetched: z.number(), catalog: provider });

export function googleRates(catalog: unknown, now = Date.now()) {
  const rates = new Map<string, GeminiRate>();
  const today = new Date(now).toISOString().slice(0, 10);
  function active(part: z.infer<typeof component>) {
    return part.overrides?.filter(o => o.when.date.gte <= today)
      .sort((a, b) => b.when.date.gte.localeCompare(a.when.date.gte))[0] ?? part;
  }
  for (const [id, entry] of Object.entries(provider.parse(catalog).models)) {
    if (!/^gemini-[a-z0-9.-]+$/.test(id)) continue;
    const parsed = model.safeParse(entry);
    if (!parsed.success) continue;
    const { text, multipliers } = parsed.data.cost;
    const input = active(text.input);
    if (!input.cache) continue;
    let scale = 1;
    for (const rule of multipliers ?? []) {
      if ("factor" in rule && rule.when.date.gte <= today) scale *= rule.factor.text;
    }
    rates.set(id, { input: input.price * scale, output: active(text.output).price * scale,
      cached: input.cache.read * scale, write: (input.cache.write ?? input.price) * scale });
  }
  if (!rates.size) throw new Error("No usable Gemini rates");
  return rates;
}

export function createPriceReader(
  file = join(homedir(), ".cache", "kxyai-usage", "gemini-prices.json"),
  request = fetch,
) {
  let saved: z.infer<typeof snapshot> | undefined;
  let retryAt = 0;
  // The caller coalesces concurrent scans. Never require connectivity to read usage.
  return async (now = Date.now()) => {
    if (!saved && !retryAt) {
      try {
        const disk = snapshot.parse(JSON.parse(await readFile(file, "utf8")));
        googleRates(disk.catalog, now);
        if (disk.fetched <= now) saved = disk;
      } catch { /* Cold or invalid cache. */ }
    }
    if (now >= retryAt && (!saved || now - saved.fetched >= 6 * hour)) {
      try {
        const response = await request(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
        if (!response.ok) throw new Error("Price catalog unavailable");
        const catalog = provider.parse(await response.json());
        googleRates(catalog, now);
        saved = { fetched: now, catalog };
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const temp = `${file}.${process.pid}.tmp`;
        await writeFile(temp, JSON.stringify(saved), { mode: 0o600 });
        await rename(temp, file);
      } catch { retryAt = now + hour / 4; }
    }
    return saved ? googleRates(saved.catalog, now) : new Map<string, GeminiRate>();
  };
}
