import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const targetSchema = z.object({
  workspaceId: z.string().min(1).max(200).optional(),
  mappingId: z.string().uuid().optional(),
  directory: z.string().max(4096).default(""),
});
export const projectSchema = z.object({
  name: z.string(), id: z.string(), serverUrl: z.string(), url: z.string(),
});
export const syncModeSchema = z.enum(["pull", "auto-pull", "two-way"]);
export const pullHistorySchema = z.object({
  repository: z.string(), before: z.string(), after: z.string().nullable(),
  at: z.string(), status: z.enum(["applying", "complete", "failed"]),
  applied: z.number(), conflicts: z.number(), operation: z.enum(["pull", "push"]).default("pull"), keptLocal: z.number().default(0),
});
export const pullPreviewSchema = z.object({
  token: z.string(), createdAt: z.string(), operation: z.enum(["pull", "push"]),
  changes: z.array(z.object({ path: z.string(), kind: z.enum(["add", "update", "delete", "conflict", "local", "remote"]) })),
  autoReady: z.number(), needsReview: z.number(), total: z.number(), ready: z.number(), conflicts: z.number(), localOnly: z.number(), unchanged: z.number(),
});
export const automaticStatusSchema = z.object({
  enabled: z.boolean(), running: z.boolean(), lastCheckAt: z.string().nullable(), error: z.string().nullable(), preview: pullPreviewSchema.nullable(),
});
export type AutomaticStatus = z.infer<typeof automaticStatusSchema>;
export type SyncMode = z.infer<typeof syncModeSchema>;
export type PullHistory = z.infer<typeof pullHistorySchema>;
export type PullPreview = z.infer<typeof pullPreviewSchema>;
export const statusSchema = z.object({
  root: z.string(),
  mode: syncModeSchema,
  automatic: automaticStatusSchema,
  pullHistory: pullHistorySchema.nullable(),
  project: projectSchema.nullable(),
  associationError: z.string().nullable(),
  cli: z.object({ available: z.boolean(), version: z.string().nullable(), error: z.string().nullable() }),
  phase: z.enum(["stopped", "starting", "running", "stopping", "error"]),
  syncState: z.enum(["unknown", "starting", "syncing", "active", "paused", "stopping", "error"]),
  pid: z.number().nullable(),
  startedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  error: z.string().nullable(),
  logs: z.array(z.object({ time: z.string(), level: z.enum(["info", "error"]), text: z.string() })),
});
export type SyncStatus = z.infer<typeof statusSchema>;
export type Project = z.infer<typeof projectSchema>;
export const syncStatus = defineRpc({ name: "overleaf.status", input: targetSchema, output: statusSchema });
export const syncControl = defineRpc({
  name: "overleaf.control",
  input: targetSchema.extend({ action: z.literal("stop") }),
  output: statusSchema,
});
export const loginTerminal = defineRpc({
  name: "overleaf.login",
  input: targetSchema.extend({ projectUrl: z.string().max(4096).optional() }),
  output: z.object({ terminalId: z.string() }),
});

export const associateProject = defineRpc({
  name: "overleaf.associate",
  input: targetSchema.extend({ projectUrl: z.string().min(1).max(4096), projectName: z.string().trim().max(200).default("") }),
  output: statusSchema,
});

export const setSyncMode = defineRpc({
  name: "overleaf.mode", input: targetSchema.extend({ mode: z.enum(["pull", "auto-pull"]) }), output: statusSchema,
});
export const previewPull = defineRpc({ name: "overleaf.pull-preview", input: targetSchema, output: pullPreviewSchema });
export const applyPull = defineRpc({
  name: "overleaf.pull-apply", input: targetSchema.extend({ token: z.string().uuid(),
    acceptRemote: z.array(z.string().min(1).max(4096)).max(10000).default([]),
    keepLocal: z.array(z.string().min(1).max(4096)).max(10000).default([]),
  }), output: statusSchema,
});

export const previewPush = defineRpc({ name: "overleaf.push-preview", input: targetSchema, output: pullPreviewSchema });
export const applyPush = defineRpc({
  name: "overleaf.push-apply", input: targetSchema.extend({ token: z.string().uuid(), paths: z.array(z.string().min(1).max(4096)).min(1).max(10000) }), output: statusSchema,
});
export const fileDifference = defineRpc({
  name: "overleaf.file-difference", input: targetSchema.extend({ token: z.string().uuid(), path: z.string().min(1).max(4096) }),
  output: z.object({ local: z.string().nullable(), remote: z.string().nullable(), localBytes: z.number().nullable(), remoteBytes: z.number().nullable(), binary: z.boolean(), truncated: z.boolean() }),
});

export const accountSchema = z.object({ serverUrl: z.string(), email: z.string().nullable() });
export const mappingSchema = z.object({ id: z.string().uuid(), root: z.string(), project: projectSchema, error: z.string().nullable() });
export type Mapping = z.infer<typeof mappingSchema>;
export const libraryStatus = defineRpc({ name: "overleaf.library", input: z.object({}),
  output: z.object({ accounts: z.array(accountSchema), mappings: z.array(mappingSchema), startupError: z.string().nullable() }) });
export const accountLogin = defineRpc({ name: "overleaf.account-login", input: z.object({
  serverUrl: z.string().min(1).max(4096), method: z.enum(["cookie", "password"]).default("cookie"),
  cookie: z.string().max(32768).optional(), email: z.string().max(320).optional(), password: z.string().max(4096).optional(),
}), output: z.object({ serverUrl: z.string() }) });
export const accountLogout = defineRpc({ name: "overleaf.account-logout", input: z.object({ serverUrl: z.string().min(1).max(4096) }), output: z.object({}) });
export const addMapping = defineRpc({ name: "overleaf.mapping-add", input: z.object({
  directory: z.string().min(1).max(4096), projectUrl: z.string().min(1).max(4096).optional(),
  projectName: z.string().trim().max(200).optional(), ignorePatterns: z.array(z.string().max(4096)).max(200).optional(),
}), output: mappingSchema });
export const removeMapping = defineRpc({ name: "overleaf.mapping-remove", input: z.object({ mappingId: z.string().uuid() }), output: z.object({}) });

export const remoteProjectSchema = projectSchema.extend({ lastUpdated: z.string().nullable() });
export type RemoteProject = z.infer<typeof remoteProjectSchema>;
export const accountProjects = defineRpc({ name: "overleaf.projects", input: z.object({ serverUrl: z.string().min(1).max(4096) }), output: z.array(remoteProjectSchema).max(10000) });
export const mappingSettings = defineRpc({ name: "overleaf.mapping-settings", input: z.object({ mappingId: z.string().uuid() }), output: z.object({ ignorePatterns: z.array(z.string()) }) });
export const saveMappingSettings = defineRpc({ name: "overleaf.mapping-settings-save", input: z.object({ mappingId: z.string().uuid(), ignorePatterns: z.array(z.string().max(1024)).max(200) }), output: z.object({}) });

export const boundProjectDates = defineRpc({ name: "overleaf.bound-project-dates", input: z.object({}), output: z.object({
  dates: z.array(z.object({ mappingId: z.string().uuid(), lastUpdated: z.string().nullable() })), errors: z.array(z.string()),
}) });

export const historyLabelSchema = z.object({
  id: z.string().min(1), comment: z.string(), version: z.number().int().nonnegative(), createdAt: z.string().nullable(),
});
export type HistoryLabel = z.infer<typeof historyLabelSchema>;
export const historyLabels = defineRpc({ name: "overleaf.history-labels", input: z.object({ mappingId: z.string().uuid() }), output: z.array(historyLabelSchema).max(10000) });
export const createHistoryLabel = defineRpc({ name: "overleaf.history-label-create", input: z.object({
  mappingId: z.string().uuid(), comment: z.string().trim().min(1).max(200).refine(value => !/[\x00-\x1f\x7f]/.test(value), "标签名称不能包含控制字符。"),
}), output: historyLabelSchema });
