import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const modelCosts = z.array(z.object({ model: z.string(), cost: z.number().nonnegative() })).optional();

export const getQuota = defineRpc({
  name: "quota.get",
  input: z.object({}),
  output: z.union([
    z.object({
      periods: z.array(z.object({
        id: z.string(),
        label: z.string(),
        used: z.number(),
        limit: z.number(),
      })),
      todayActualCost: z.number().nonnegative().optional(),
      modelCosts: z.object({ today: modelCosts, month: modelCosts }),
    }),
    z.object({ error: z.string() }),
  ]),
});
