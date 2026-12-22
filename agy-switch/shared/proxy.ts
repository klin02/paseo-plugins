import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const proxyPort = z.string().trim().refine(
  value => value === "" || (/^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535),
  "Enter a port from 1 to 65535, or leave it empty to inherit the environment.",
);

export const proxySettings = defineSettings({
  id: "proxy",
  scope: "host",
  version: 1,
  schema: z.object({ port: proxyPort.default("") }),
});
