import type { GeminiRate, GeminiUsage } from "./agy.ts";

// Offline Standard text prices in USD per million tokens. Helium checked 2026-12-19.
// https://aistudio.google.com/docs/pricing and https://aistudio.google.com/docs/caching
const bundled = new Map<string, GeminiRate>([
  ["gemini-helium", { input: 1.5, cached: 0.075, output: 7.5 }],
  ["gemini-4-neon", { input: 3, cached: 0.15, output: 15 }],
  ["gemini-4-carbon", { input: 4, cached: 0.20, output: 20 }],
  ["gemini-4-hydrogen", { input: 1.5, cached: 0.075, output: 7.5 }],
  ["gemini-4-argon", { input: 4, cached: 0.20, output: 20 }],
]);

function normalize(model: string) {
  return model.trim().toLowerCase().replace(/\s+/g, "-");
}

export function geminiRate(model: string, display?: string, rates?: ReadonlyMap<string, GeminiRate>) {
  const id = normalize(model);
  // Old AGY records may lack the display name even for Helium.
  const alias = display ? normalize(display) : id === "gemini-4-helium" ? "gemini-helium" : id;
  return rates?.get(id) ?? bundled.get(id) ?? rates?.get(alias) ?? bundled.get(alias);
}

export function geminiCost(model: string, usage: GeminiUsage, rate = geminiRate(model)) {
  if (!usage.tokens) return 0;
  if (!rate) return null;
  return (usage.inputTokens * rate.input + usage.cacheWriteTokens * (rate.write ?? rate.input) +
    usage.cacheReadTokens * rate.cached + usage.outputTokens * rate.output) / 1_000_000;
}

export function millionTokens(tokens: number) {
  if (tokens > 0 && tokens < 1_000) return "<0.001M";
  return `${Math.round(tokens / 1_000) / 1_000}M`;
}

export function totalGeminiCost(costs: (number | null)[]) {
  const known = costs.filter(cost => cost !== null);
  return {
    total: costs.length && !known.length ? null : known.reduce((sum, cost) => sum + cost, 0),
    partial: known.length > 0 && known.length < costs.length,
  };
}
