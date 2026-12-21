import assert from "node:assert/strict";
import test from "node:test";
import { geminiCost, geminiRate, millionTokens, totalGeminiCost } from "../shared/gemini-cost.ts";

test("uses model-specific input, output and cache rates before rounding", () => {
  const sample = { calls: 1, tokens: 4e6, inputTokens: 1e6, outputTokens: 1e6, cacheReadTokens: 1e6, cacheWriteTokens: 1e6 };
  assert.equal(geminiCost("gemini-4-neon", sample), 21.15);
  assert.equal(geminiCost("Gemini 4 Carbon", sample), 28.2);
  assert.equal(geminiCost("gemini-4-hydrogen", sample), 10.575);
  assert.equal(geminiCost("gemini-4-argon", sample), 28.2);
  assert.equal(geminiCost("gemini-4-helium", sample), 10.575);
  assert.equal(geminiCost("Gemini Helium", sample), 10.575);
  assert.equal(geminiCost("gemini-4-neon-r", sample, geminiRate("gemini-4-neon-r", "Gemini 4 Neon")), 21.15);
  assert.equal(geminiCost("gemini-unknown", sample), null);
  assert.deepEqual(totalGeminiCost([2, null]), { total: 2, partial: true });
  assert.deepEqual(totalGeminiCost([null]), { total: null, partial: false });
  assert.deepEqual(totalGeminiCost([]), { total: 0, partial: false });
  assert.deepEqual(totalGeminiCost([0.125, 0.25]), { total: 0.375, partial: false });
});

test("uses decimal millions and preserves small nonzero usage", () => {
  assert.deepEqual([0, 500, 1000, 11500, 1e6, 5_002_985].map(millionTokens),
    ["0M", "<0.001M", "0.001M", "0.012M", "1M", "5.003M"]);
});
