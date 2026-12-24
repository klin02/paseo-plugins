import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const controllerUrlSchema = z
  .string()
  .trim()
  .refine((val) => {
    if (!val) return true;
    try {
      const normalized = val.includes("://") ? val : `http://${val}`;
      const url = new URL(normalized);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }, "请输入有效的控制器地址（例如 http://127.0.0.1:9090）或留空自动检测。");

export const mihomoSettings = defineSettings({
  id: "connection",
  version: 1,
  scope: "host",
  schema: z.object({
    configPath: z.string().trim().default(""),
    controllerUrl: controllerUrlSchema.default(""),
    secret: z.string().trim().default(""),
    mihomoBinary: z.string().trim().default(""),
    defaultLocalIsolation: z.boolean().default(true),
  }),
});

export type MihomoSettingsValues = z.infer<typeof mihomoSettings.schema>;
