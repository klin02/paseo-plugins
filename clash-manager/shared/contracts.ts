import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const modeSchema = z.enum(["rule", "global", "direct"]);

export const subscriptionInfoSchema = z.object({
  upload: z.number(),
  download: z.number(),
  total: z.number(),
  expire: z.number(),
});

export const liveNodeSummarySchema = z.object({
  name: z.string(),
  type: z.string(),
  alive: z.boolean(),
  delay: z.number().nullable(),
  tested: z.boolean().optional(),
  masked: z.boolean().optional(),
  selected: z.boolean().optional(),
});

export const proxyProviderViewSchema = z.object({
  name: z.string(),
  masked: z.boolean().optional(),
  type: z.string(),
  urlMasked: z.string(),
  hasUrl: z.boolean(),
  path: z.string(),
  interval: z.number().nullable(),
  filter: z.string(),
  excludeFilter: z.string(),
  userAgent: z.string(),
  healthCheck: z.object({
    enable: z.boolean(),
    url: z.string(),
    interval: z.number().nullable(),
    timeout: z.number().nullable(),
    lazy: z.boolean().nullable(),
    expectedStatus: z.string(),
  }),
  live: z
    .object({
      vehicleType: z.string(),
      nodeCount: z.number(),
      updatedAt: z.string().nullable(),
      subscriptionInfo: subscriptionInfoSchema.nullable(),
      nodes: z.array(liveNodeSummarySchema),
    })
    .nullable(),
});

export const staticProxyViewSchema = z.object({
  name: z.string(),
  masked: z.boolean().optional(),
  type: z.string(),
  editable: z.boolean(),
  server: z.string(),
  port: z.number().nullable(),
  username: z.string(),
  hasPassword: z.boolean(),
  dialerProxy: z.string(),
  tls: z.boolean().nullable(),
  udp: z.boolean().nullable(),
  skipCertVerify: z.boolean().nullable(),
  extraKeys: z.array(z.string()),
  live: z
    .object({
      alive: z.boolean(),
      delay: z.number().nullable(),
      type: z.string(),
      dialerProxy: z.string(),
    })
    .nullable(),
});

export const listenerViewSchema = z.object({
  name: z.string(),
  masked: z.boolean().optional(),
  type: z.string(),
  editable: z.boolean(),
  listen: z.string(),
  clientListen: z.string().optional(),
  tlsEnabled: z.boolean().optional(),
  tlsClientAuth: z.boolean().optional(),
  port: z.number(),
  proxy: z.string(),
  rule: z.string(),
  udp: z.boolean().nullable(),
});

export const proxyGroupViewSchema = z.object({
  name: z.string(),
  masked: z.boolean().optional(),
  type: z.string(),
  editable: z.boolean(),
  hasProtectedUse: z.boolean().optional(),
  autoSyncTargetIndex: z.number().nullable().optional(),
  autoSyncBlockedReason: z.enum(["multiple", "shared", "protected"]).nullable().optional(),
  use: z.array(z.string()),
  proxies: z.array(z.string()),
  filter: z.string(),
  excludeFilter: z.string(),
  url: z.string(),
  interval: z.number().nullable(),
  timeout: z.number().nullable(),
  tolerance: z.number().nullable(),
  lazy: z.boolean().nullable(),
  hidden: z.boolean().nullable(),
  live: z
    .object({
      type: z.string(),
      now: z.string().nullable(),
      selectionToken: z.string().optional(),
      alive: z.boolean(),
      all: z.array(liveNodeSummarySchema),
    })
    .nullable(),
});

export const ruleViewSchema = z.object({
  index: z.number(),
  raw: z.string(),
  type: z.string(),
  editable: z.boolean(),
  payload: z.string(),
  target: z.string(),
  noResolve: z.boolean(),
  extraParams: z.array(z.string()),
  liveHitCount: z.number().nullable(),
  liveHitAt: z.string().nullable(),
  liveDisabled: z.boolean().nullable(),
});

export const ruleProviderViewSchema = z.object({
  name: z.string(),
  masked: z.boolean().optional(),
  type: z.string(),
  behavior: z.string(),
  format: z.string(),
  urlMasked: z.string(),
  hasUrl: z.boolean(),
  path: z.string(),
  interval: z.number().nullable(),
  liveCount: z.number().nullable(),
  liveUpdatedAt: z.string().nullable(),
});

export const chainHopSchema = z.object({
  kind: z.enum(["listener", "proxy", "group", "provider", "builtin"]),
  name: z.string(),
  detail: z.string(),
  activeNode: z.string().nullable(),
  alive: z.boolean().nullable(),
});

export const chainSummarySchema = z.object({
  listenerName: z.string(),
  listenerIndex: z.number().optional(),
  listenerType: z.string(),
  listen: z.string(),
  clientListen: z.string().optional(),
  tlsEnabled: z.boolean().optional(),
  tlsClientAuth: z.boolean().optional(),
  port: z.number(),
  boundProxy: z.string(),
  boundProxyIndex: z.number().nullable().optional(),
  boundGroupIndex: z.number().nullable().optional(),
  middleGroupIndex: z.number().nullable().optional(),
  expectedIp: z.string().nullable(),
  fixedExitConfigured: z.boolean(),
  hops: z.array(chainHopSchema),
});

export const localIsolationRouteSchema = z.object({
  name: z.string(),
  clientListen: z.string(),
  backendListen: z.string(),
  port: z.number(),
});

export const localIsolationStatusSchema = z.object({
  supported: z.boolean(),
  unsupportedReason: z.string().nullable(),
  platform: z.string(),
  uid: z.number().nullable(),
  systemdAvailable: z.boolean(),
  serviceActive: z.boolean(),
  serviceEnabled: z.boolean(),
  helperInstalled: z.boolean(),
  certsReady: z.boolean(),
  certExpiresAt: z.string().nullable(),
  controllerSecretConfigured: z.boolean(),
  expectedRoutes: z.array(localIsolationRouteSchema),
  configuredRoutes: z.array(z.string()),
  inSync: z.boolean(),
  unisolatedListenerCount: z.number(),
  hasGlobalMixedPort: z.boolean(),
});

export const stateOutputSchema = z.object({
  resolved: z.object({
    configPath: z.string(),
    configDir: z.string(),
    backupDir: z.string(),
    controllerUrl: z.string(),
    hasSecret: z.boolean(),
    mihomoBinary: z.string().nullable(),
    configExists: z.boolean(),
    configError: z.string().nullable(),
    settingsError: z.string().nullable(),
    revision: z.string(),
    defaultLocalIsolation: z.boolean(),
  }),
  localIsolation: localIsolationStatusSchema,
  live: z.object({
    reachable: z.boolean(),
    error: z.string().nullable(),
    version: z.string().nullable(),
    meta: z.boolean().nullable(),
    mode: z.string().nullable(),
    mixedPort: z.number().nullable(),
    allowLan: z.boolean().nullable(),
    logLevel: z.string().nullable(),
  }),
  general: z.object({
    mode: z.string(),
    mixedPort: z.number().nullable(),
    allowLan: z.boolean().nullable(),
    bindAddress: z.string(),
    externalController: z.string(),
    logLevel: z.string(),
    ipv6: z.boolean().nullable(),
    unifiedDelay: z.boolean().nullable(),
    tcpConcurrent: z.boolean().nullable(),
  }),
  providers: z.array(proxyProviderViewSchema),
  proxies: z.array(staticProxyViewSchema),
  listeners: z.array(listenerViewSchema),
  groups: z.array(proxyGroupViewSchema),
  rules: z.array(ruleViewSchema),
  ruleProviders: z.array(ruleProviderViewSchema),
  chains: z.array(chainSummarySchema),
  availableTargets: z.array(z.string()),
});

export const mutationResultSchema = z.object({
  ok: z.boolean(),
  revision: z.string(),
  backupPath: z.string().nullable(),
  reloaded: z.boolean(),
  reloadError: z.string().nullable(),
  message: z.string(),
});

export const getStateRpc = defineRpc({
  name: "mihomo.state.get",
  input: z.object({}),
  output: stateOutputSchema,
});

export const revealSecretRpc = defineRpc({
  name: "mihomo.secret.reveal",
  input: z.object({
    kind: z.enum(["proxy-provider", "rule-provider", "proxy", "raw-yaml"]),
    name: z.string().optional(),
    revision: z.string().trim().min(1),
  }),
  output: z.object({
    value: z.string(),
    username: z.string().optional(),
  }),
});

export const setModeRpc = defineRpc({
  name: "mihomo.mode.set",
  input: z
    .object({
      mode: modeSchema,
      persist: z.boolean().optional(),
      revision: z.string().trim().optional(),
    })
    .refine((data) => !data.persist || Boolean(data.revision), {
      message: "写入配置模式时必须提供非空的 revision。",
    }),
  output: z.object({
    ok: z.boolean(),
    mode: modeSchema,
    persisted: z.boolean(),
    reloaded: z.boolean(),
    revision: z.string().nullable(),
    backupPath: z.string().nullable(),
    message: z.string(),
  }),
});

export const selectProxyRpc = defineRpc({
  name: "mihomo.group.select",
  input: z.object({
    group: z.string().min(1),
    proxy: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    group: z.string(),
    proxy: z.string(),
  }),
});

// Preserves own properties named `__proto__` that Zod's z.record() drops on plain objects (R10-M4).
const delayMapSchema = z.custom<Record<string, number | null>>(
  (val) => {
    if (!val || typeof val !== "object" || Array.isArray(val)) return false;
    return Object.entries(val as Record<string, unknown>).every(
      ([, v]) => v === null || (typeof v === "number" && Number.isFinite(v)),
    );
  },
  { message: "Invalid delay map" },
);

export const testDelayRpc = defineRpc({
  name: "mihomo.delay.test",
  input: z.object({
    kind: z.enum(["proxy", "group", "provider"]),
    name: z.string().min(1),
    url: z.string().optional(),
    timeout: z.number().int().min(500).max(30000).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    delays: delayMapSchema,
    message: z.string(),
  }),
});

export const updateProviderRpc = defineRpc({
  name: "mihomo.provider.update",
  input: z.object({
    kind: z.enum(["proxy", "rule"]),
    name: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
  }),
});

export const reloadConfigRpc = defineRpc({
  name: "mihomo.config.reload",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
  }),
});

export const checkEgressRpc = defineRpc({
  name: "mihomo.egress.check",
  input: z.object({
    port: z.number().int().min(1).max(65535),
    host: z.string().trim().optional(),
    protocol: z.enum(["http", "socks5"]).optional(),
    expectedIp: z.string().trim().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    proxyAddress: z.string(),
    protocol: z.enum(["http", "socks5"]),
    latencyMs: z.number(),
    ip: z.string().nullable(),
    country: z.string().nullable(),
    region: z.string().nullable(),
    city: z.string().nullable(),
    postal: z.string().nullable(),
    asn: z.string().nullable(),
    org: z.string().nullable(),
    source: z.string().nullable(),
    matchesExpected: z.boolean().nullable(),
    error: z.string().nullable(),
  }),
});

const strictIdentifierSchema = z
  .string()
  .min(1)
  .refine((s) => s.trim().length > 0 && s === s.trim() && !s.includes(","), {
    message: "名称不能为空，且不能包含首尾空白字符或逗号",
  });

const optionalStrictOriginalNameSchema = z
  .string()
  .min(1)
  .refine((s) => s === s.trim() && !s.includes(","), {
    message: "原名称包含首尾空白字符或逗号，请在高级 YAML 中编辑",
  })
  .optional();

export const upsertProviderRpc = defineRpc({
  name: "mihomo.provider.upsert",
  input: z.object({
    revision: z.string().trim().min(1),
    originalName: optionalStrictOriginalNameSchema,
    name: strictIdentifierSchema,
    url: z.string().trim(),
    path: z.string().trim().optional(),
    interval: z
      .number()
      .int()
      .refine((v) => v === 0 || (v >= 60 && v <= 604800), {
        message: "自动更新频率需为 0（仅手动）或 60–604800 秒（1 分钟至 7 天）",
      })
      .optional(),
    filter: z.string().optional(),
    excludeFilter: z.string().optional(),
    userAgent: z.string().trim().optional(),
    healthCheckEnable: z.boolean().optional(),
    healthCheckUrl: z.string().trim().optional(),
    healthCheckInterval: z.number().int().min(30).max(86400).optional(),
    healthCheckTimeout: z.number().int().min(500).max(30000).optional(),
    healthCheckLazy: z.boolean().optional(),
  }),
  output: mutationResultSchema,
});

export const deleteProviderRpc = defineRpc({
  name: "mihomo.provider.delete",
  input: z.object({
    revision: z.string().trim().min(1),
    name: strictIdentifierSchema,
  }),
  output: mutationResultSchema,
});

export const upsertProxyRpc = defineRpc({
  name: "mihomo.proxy.upsert",
  input: z.object({
    revision: z.string().trim().min(1),
    originalName: optionalStrictOriginalNameSchema,
    name: strictIdentifierSchema,
    type: z.enum(["socks5", "http"]),
    server: z.string().trim().min(1),
    port: z.number().int().min(1).max(65535),
    username: z.string().trim().optional(),
    password: z.string().optional(),
    clearPassword: z.boolean().optional(),
    dialerProxy: z.string().optional(),
    tls: z.boolean().optional(),
    udp: z.boolean().optional(),
    skipCertVerify: z.boolean().optional(),
  }),
  output: mutationResultSchema,
});

export const deleteProxyRpc = defineRpc({
  name: "mihomo.proxy.delete",
  input: z.object({
    revision: z.string().trim().min(1),
    name: strictIdentifierSchema,
  }),
  output: mutationResultSchema,
});

export const upsertListenerRpc = defineRpc({
  name: "mihomo.listener.upsert",
  input: z.object({
    revision: z.string().trim().min(1),
    originalName: optionalStrictOriginalNameSchema,
    name: strictIdentifierSchema,
    type: z.enum(["mixed", "http", "socks"]),
    listen: z.string().trim().min(1),
    port: z.number().int().min(1).max(65535),
    proxy: z.string().optional(),
    rule: z.string().optional(),
    udp: z.boolean().optional(),
    localIsolation: z.boolean().optional(),
  }),
  output: mutationResultSchema,
});

export const manageLocalIsolationRpc = defineRpc({
  name: "mihomo.isolation.manage",
  input: z.object({
    action: z.enum(["enable", "disable", "sync", "rotate-certs"]),
    revision: z.string().trim().min(1).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    revision: z.string(),
    message: z.string(),
    backupPath: z.string().nullable().optional(),
  }),
});

export const deleteListenerRpc = defineRpc({
  name: "mihomo.listener.delete",
  input: z.object({
    revision: z.string().trim().min(1),
    name: strictIdentifierSchema,
  }),
  output: mutationResultSchema,
});

export const upsertGroupRpc = defineRpc({
  name: "mihomo.group.upsert",
  input: z.object({
    revision: z.string().trim().min(1),
    originalName: optionalStrictOriginalNameSchema,
    name: strictIdentifierSchema,
    type: z.enum(["select", "url-test", "fallback", "load-balance"]),
    use: z.array(z.string().min(1)).optional(),
    proxies: z.array(z.string().min(1)).optional(),
    filter: z.string().optional(),
    excludeFilter: z.string().optional(),
    syncAutoGroup: optionalStrictOriginalNameSchema,
    url: z.string().trim().optional(),
    interval: z.number().int().min(30).max(86400).optional(),
    timeout: z.number().int().min(500).max(30000).optional(),
    tolerance: z.number().int().min(0).max(5000).optional(),
    lazy: z.boolean().optional(),
    hidden: z.boolean().optional(),
  }),
  output: mutationResultSchema,
});

export const deleteGroupRpc = defineRpc({
  name: "mihomo.group.delete",
  input: z.object({
    revision: z.string().trim().min(1),
    name: strictIdentifierSchema,
  }),
  output: mutationResultSchema,
});

export const saveRulesRpc = defineRpc({
  name: "mihomo.rules.save",
  input: z.object({
    revision: z.string().trim().min(1),
    // R10-M2: Allow preserved read-only outer-padded lines through transport; mutateRules()
    // distinguishes unchanged existing lines from newly introduced padded lines against disk.
    rules: z.array(
      z.string().refine((s) => s.trim().length > 0, {
        message: "规则行不能为空",
      }),
    ),
    sourceIndices: z.array(z.number().int().min(0).nullable()).optional(),
  }),
  output: mutationResultSchema,
});

export const upsertRuleProviderRpc = defineRpc({
  name: "mihomo.rules.provider.upsert",
  input: z.object({
    revision: z.string().trim().min(1),
    originalName: optionalStrictOriginalNameSchema,
    name: strictIdentifierSchema,
    type: z.enum(["http", "file"]),
    behavior: z.enum(["domain", "ipcidr", "classical"]),
    format: z.enum(["yaml", "text", "mrs"]).optional(),
    url: z.string().trim().optional(),
    path: z.string().trim().optional(),
    interval: z.number().int().min(60).max(604800).optional(),
  }),
  output: mutationResultSchema,
});

export const deleteRuleProviderRpc = defineRpc({
  name: "mihomo.rules.provider.delete",
  input: z.object({
    revision: z.string().trim().min(1),
    name: strictIdentifierSchema,
  }),
  output: mutationResultSchema,
});

export const connectionItemSchema = z.object({
  id: z.string(),
  inboundName: z.string(),
  inboundPort: z.string(),
  host: z.string(),
  destinationIp: z.string(),
  destinationPort: z.string(),
  network: z.string(),
  chains: z.array(z.string()),
  rule: z.string(),
  rulePayload: z.string(),
  upload: z.number(),
  download: z.number(),
  start: z.string(),
});

export const getConnectionsRpc = defineRpc({
  name: "mihomo.connections.list",
  input: z.object({}),
  output: z.object({
    reachable: z.boolean(),
    error: z.string().nullable(),
    uploadTotal: z.number(),
    downloadTotal: z.number(),
    connections: z.array(connectionItemSchema),
  }),
});

export const closeConnectionRpc = defineRpc({
  name: "mihomo.connections.close",
  input: z
    .object({
      id: z.string().trim().min(1).optional(),
      all: z.boolean().optional(),
    })
    .refine((data) => data.all === true || Boolean(data.id), {
      message: "请指定连接 ID，或显式设置 all: true 断开全部连接。",
    }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
  }),
});

export const getRawYamlRpc = defineRpc({
  name: "mihomo.yaml.get",
  input: z.object({
    includeSecrets: z.boolean().optional(),
  }),
  output: z.object({
    revision: z.string(),
    yaml: z.string(),
    masked: z.boolean(),
  }),
});

export const validateYamlRpc = defineRpc({
  name: "mihomo.yaml.validate",
  input: z.object({
    yaml: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    syntaxOnly: z.boolean(),
    output: z.string(),
  }),
});

export const saveRawYamlRpc = defineRpc({
  name: "mihomo.yaml.save",
  input: z.object({
    revision: z.string().trim().min(1),
    yaml: z.string().min(1),
  }),
  output: mutationResultSchema,
});

export const backupItemSchema = z.object({
  filename: z.string(),
  path: z.string(),
  sizeBytes: z.number(),
  modifiedAt: z.string(),
});

export const listBackupsRpc = defineRpc({
  name: "mihomo.backups.list",
  input: z.object({}),
  output: z.object({
    backupDir: z.string(),
    backups: z.array(backupItemSchema),
  }),
});

export const restoreBackupRpc = defineRpc({
  name: "mihomo.backups.restore",
  input: z.object({
    revision: z.string().trim().min(1),
    filename: z.string().min(1),
  }),
  output: mutationResultSchema,
});

export type MihomoState = z.infer<typeof stateOutputSchema>;
export type LocalIsolationStatus = z.infer<typeof localIsolationStatusSchema>;
export type ProxyProviderView = z.infer<typeof proxyProviderViewSchema>;
export type StaticProxyView = z.infer<typeof staticProxyViewSchema>;
export type ListenerView = z.infer<typeof listenerViewSchema>;
export type ProxyGroupView = z.infer<typeof proxyGroupViewSchema>;
export type RuleView = z.infer<typeof ruleViewSchema>;
export type RuleProviderView = z.infer<typeof ruleProviderViewSchema>;
export type ChainHop = z.infer<typeof chainHopSchema>;
export type ChainSummary = z.infer<typeof chainSummarySchema>;
export type ConnectionItem = z.infer<typeof connectionItemSchema>;
export type BackupItem = z.infer<typeof backupItemSchema>;
export type EgressCheckOutput = z.infer<typeof checkEgressRpc.output>;
