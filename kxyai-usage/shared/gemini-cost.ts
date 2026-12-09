import type { GeminiUsage } from "./agy.ts";

// Standard paid Gemini Developer API, USD per million tokens, checked 2026-12-09.
// https://aistudio.google.com/docs/pricing and https://aistudio.google.com/docs/caching
const rates = new Map<string, { input: number; cached: number; output: number }>([
  ["gemini-4-neon", { input: 3, cached: 0.15, output: 15 }],
  ["gemini-4-carbon", { input: 4, cached: 0.20, output: 20 }],
  ["gemini-4-hydrogen", { input: 1.5, cached: 0.075, output: 7.5 }],
  ["gemini-4-argon", { input: 4, cached: 0.20, output: 20 }],
]);

export function geminiCost(model: string, usage: GeminiUsage) {
  if (!usage.tokens) return 0;
  const rate = rates.get(model.toLowerCase().replaceAll(" ", "-"));
  if (!rate) return null;
  return ((usage.inputTokens + usage.cacheWriteTokens) * rate.input +
    usage.cacheReadTokens * rate.cached + usage.outputTokens * rate.output) / 1_000_000;
}

export function millionTokens(tokens: number) {
  if (tokens > 0 && tokens < 1_000) return "<0.001M";
  return `${Math.round(tokens / 1_000) / 1_000}M`;
}

export function totalGeminiCost(costs: (number | null)[]) {
  let total = 0;
  for (const cost of costs) {
    if (cost === null) return null;
    total += cost;
  }
  return total;
}
