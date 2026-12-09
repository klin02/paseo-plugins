import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cachedWeeklyReset, geminiWeeklyReset } from "../server/agy-windows.ts";

const now = Date.UTC(2026, 11, 9);
const iso = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
const bucket = (window: string, hours: number, id = "gemini-" + window) => ({
  id, window, resetTime: iso(hours),
});

test("only an active Gemini weekly bucket sets the weekly boundary", () => {
  const ignored = [
    bucket("5h", 3), bucket("daily", 16), bucket("weekly", 0), bucket("weekly", 169),
    bucket("weekly", 100, "claude-weekly"), { ...bucket("weekly", 4), disabled: true },
  ];
  assert.equal(geminiWeeklyReset(ignored, now), null);
  assert.equal(geminiWeeklyReset([...ignored, bucket("weekly", 168)], now), iso(168));
  assert.equal(geminiWeeklyReset([...ignored, bucket("7d", 2)], now), iso(2));
});

test("reads only the active account’s observed week and reuses its boundary beyond five minutes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kxyai-windows-"));
  try {
    await writeFile(join(dir, "config.json"), JSON.stringify({ activeAccountId: "active" }));
    const end = new Date(Date.now() + 3_600_000).toISOString();
    const snapshot = { status: "signed-in", groups: [{ buckets: [{ ...bucket("weekly", 1), resetTime: end }] }] };
    async function cache(activeAccountId: string, cachedAtMs: number) {
      await writeFile(join(dir, "usage-cache.json"), JSON.stringify({ activeAccountId, cachedAtMs, snapshot }));
      return cachedWeeklyReset(dir);
    }
    assert.equal(await cache("other", Date.now()), null);
    assert.equal(await cache("active", Date.now() - 6 * 86_400_000), end);
    assert.equal(await cache("active", Date.now() - 7 * 86_400_000), null);
    assert.equal(await cache("active", Date.now()), end);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
