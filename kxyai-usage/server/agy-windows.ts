import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const bucket = z.object({
  id: z.string(), window: z.string(), resetTime: z.string().nullable(), disabled: z.boolean().optional(),
});
type Bucket = z.infer<typeof bucket>;
const switchCache = z.object({
  activeAccountId: z.string().nullable(),
  cachedAtMs: z.number(),
  snapshot: z.object({ status: z.literal("signed-in"), groups: z.array(z.object({ buckets: z.array(bucket) })) }),
});

export function geminiWeeklyReset(buckets: Bucket[], now = Date.now()) {
  for (const bucket of buckets) {
    if (!bucket.id.startsWith("gemini-") || bucket.disabled || !bucket.resetTime ||
        !["weekly", "7d"].includes(bucket.window)) continue;
    const end = Date.parse(bucket.resetTime);
    if (end > now && end - 7 * 86_400_000 <= now) return new Date(end).toISOString();
  }
  return null;
}

export async function cachedWeeklyReset(dir: string) {
  try {
    const [config, cache] = await Promise.all(["config.json", "usage-cache.json"].map(async name =>
      JSON.parse(await readFile(join(dir, name), "utf8"))));
    const data = switchCache.parse(cache);
    if (!config.activeAccountId || data.activeAccountId !== config.activeAccountId ||
        data.cachedAtMs > Date.now()) return null;
    const reset = geminiWeeklyReset(data.snapshot.groups.flatMap(g => g.buckets));
    // The weekly boundary remains useful for the full period in which it was observed.
    return reset && data.cachedAtMs >= Date.parse(reset) - 7 * 86_400_000 ? reset : null;
  } catch {
    return null;
  }
}
