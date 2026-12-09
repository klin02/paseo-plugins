import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
export const logDownload = defineRpc({
  name: "pdf.download.log",
  input: z.object({
    id: z.string().max(100), name: z.string().max(255),
    phase: z.enum(["saved", "handed-off", "cancelled", "failed"]),
    written: z.number().nonnegative(), total: z.number().nonnegative(),
    message: z.string().max(1200), updatedAt: z.number(), client: z.string().max(600),
  }),
  output: z.object({ ok: z.boolean() }),
});
