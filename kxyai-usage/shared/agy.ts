import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const count = z.number().int().nonnegative();
const usage = z.object({
  calls: count, tokens: count,
  inputTokens: count, outputTokens: count, cacheReadTokens: count, cacheWriteTokens: count,
});
export type GeminiUsage = z.infer<typeof usage>;

export const agySnapshot = z.object({
  daily: usage.nullable(),
  weekly: usage.nullable(),
  models: z.array(z.object({ model: z.string(), daily: usage.nullable(), weekly: usage.nullable() })),
  dailyReset: z.string(),
  weeklyReset: z.string().nullable(),
  skippedDbs: count,
  unclassifiedCalls: count,
});

export type AgySnapshot = z.infer<typeof agySnapshot>;

export const getAgyUsage = defineRpc({
  name: "agy_usage.get",
  input: z.object({}),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), data: agySnapshot }),
    z.object({ status: z.literal("scanning") }),
  ]),
});
