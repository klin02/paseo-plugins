import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPriceReader, googleRates } from "../server/gemini-prices.ts";
import { geminiRate } from "../shared/gemini-cost.ts";

const input = { price: 2, cache: { read: 0.1 } };
const output = { price: 10 };
const date = { gte: "2027-01-12" };
const catalog = { id: "google", models: {
  "gemini-new": { type: "chat", cost: {
    text: { input: { ...input, overrides: [{ when: { date, not: { batch: { equals: true } } },
      ...input, cache: { read: 0.1, write: 2.5 } }] }, output },
    multipliers: [{ when: { batch: { equals: true } }, factor: { text: 0.5 } }],
  } },
  "gemini-4-neon": { type: "chat", cost: { text: { input, output },
    multipliers: [{ when: { date }, factor: { text: 2 } }] } },
  "gemini-tiered": { type: "chat", cost: { text: { input: { ...input,
    overrides: [{ when: { context: { gt: 200000 } }, price: 4 }] }, output } } },
  "gemini-incomplete": { type: "chat", cost: { text: { input: { price: 1 }, output } } },
} };
const now = Date.parse("2026-12-19");

test("uses publisher IDs, then display aliases; excludes ambiguous and incomplete rates", () => {
  const rates = googleRates(catalog, now);
  assert.equal(rates.size, 2);
  assert.deepEqual(geminiRate("gemini-4-new-r", "Gemini New", rates),
    { input: 2, output: 10, cached: 0.1, write: 2 });
  assert.equal(geminiRate("gemini-4-neon", "Gemini Helium", rates)?.input, 2);
  const later = googleRates(catalog, Date.parse(date.gte));
  assert.equal(later.get("gemini-new")?.write, 2.5);
  assert.deepEqual(later.get("gemini-4-neon"), { input: 4, output: 20, cached: 0.2, write: 4 });
});

test("persists a valid catalog and keeps it on malformed refresh or offline restart", async t => {
  const dir = await mkdtemp(join(tmpdir(), "gemini-rates-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "rates.json");
  let calls = 0;
  const read = createPriceReader(file, async () => Response.json(++calls === 1 ? catalog : { id: "google", models: {} }));
  const expired = now + 6 * 3600_000;
  assert.equal((await read(now)).size, 2);
  await read(expired - 1);
  assert.equal(calls, 1);
  assert.equal((await read(expired)).size, 2);
  await read(expired + 1);
  assert.equal(calls, 2);
  const offline = async () => { throw new Error("offline"); };
  assert.equal((await createPriceReader(file, offline)(expired)).size, 2);
  const empty = await createPriceReader(join(dir, "missing"), offline)(expired);
  assert.equal(geminiRate("gemini-4-helium", "Gemini Helium", empty)?.cached, 0.075);
});
