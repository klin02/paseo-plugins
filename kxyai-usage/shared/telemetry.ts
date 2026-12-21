import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const metric = z.number().nonnegative().nullable();
const modelPerformance = z.array(z.object({
  model: z.string(),
  samples: z.number().int().nonnegative(),
  uploadMs: metric,
  firstMs: metric,
  tps: metric,
}));

export const performanceSnapshot = z.object({
  averageUploadMs: metric,
  averageFirstMs: metric,
  averageTps: metric,
  models: modelPerformance,
});

export const addOnFunds = z.object({
  balance: z.number(),
  used: metric.optional(),
});

export const getTelemetry = defineRpc({
  name: "telemetry.get",
  input: z.object({ refreshDetails: z.boolean().optional() }),
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("ready"),
      concurrency: metric,
      ...performanceSnapshot.shape,
      models: modelPerformance.nullable(),
      channels: z.array(z.object({
        name: z.string(),
        model: z.string(),
        status: z.string(),
        latencyMs: metric,
        availability7d: metric,
      })).nullable(),
      errors: z.array(z.object({
        model: z.string(),
        statusCode: z.number().int(),
        category: z.string(),
        createdAt: z.string(),
      })).nullable(),
      addOnFunds: addOnFunds.nullish(),
      stale: z.object({
        usage: z.boolean(),
        channels: z.boolean(),
        errors: z.boolean(),
        addOnFunds: z.boolean().optional(),
      }).optional(),
    }),
    z.object({ status: z.literal("unauthorized") }),
    z.object({ status: z.literal("unavailable") }),
  ]),
});
