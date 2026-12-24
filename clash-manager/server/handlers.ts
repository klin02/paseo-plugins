import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import {
  checkEgressRpc,
  closeConnectionRpc,
  deleteGroupRpc,
  deleteListenerRpc,
  deleteProviderRpc,
  deleteProxyRpc,
  deleteRuleProviderRpc,
  getConnectionsRpc,
  getRawYamlRpc,
  getStateRpc,
  listBackupsRpc,
  manageLocalIsolationRpc,
  reloadConfigRpc,
  restoreBackupRpc,
  revealSecretRpc,
  saveRawYamlRpc,
  saveRulesRpc,
  selectProxyRpc,
  setModeRpc,
  testDelayRpc,
  updateProviderRpc,
  upsertGroupRpc,
  upsertListenerRpc,
  upsertProviderRpc,
  upsertProxyRpc,
  upsertRuleProviderRpc,
  validateYamlRpc,
  type MihomoState,
} from "../shared/contracts.ts";
import { mihomoSettings, type MihomoSettingsValues } from "../shared/settings.ts";
import {
  applyConfigChange,
  listBackups,
  readBackupFile,
  validatedReloadConfig,
  validateYamlWithMihomo,
} from "./apply.ts";
import { checkProxyEgress } from "./egress.ts";
import {
  createDefaultIsolationDeps,
  deriveIsolatedRoutes,
  ensureMtlsCertificates,
  inspectLocalIsolationStatus,
  rotateMtlsCertificates,
  stopLocalAccessService,
  syncLocalAccessService,
  type LocalIsolationDeps,
} from "./local-isolation.ts";
import {
  createMihomoApi,
  type LiveProxyEntry,
  type LiveRuleEntry,
} from "./mihomo-api.ts";
import { resolvePaths, type ResolvedMihomoPaths } from "./paths.ts";
import {
  buildChainSummaries,
  computeRevision,
  extractSecret,
  maskYamlSecrets,
  mutateDeleteGroup,
  mutateDeleteListener,
  mutateDeleteProvider,
  mutateDeleteProxy,
  mutateDeleteRuleProvider,
  mutateMode,
  mutateRules,
  mutateSetAllLocalIsolation,
  mutateUpsertGroup,
  mutateUpsertListener,
  mutateUpsertProvider,
  mutateUpsertProxy,
  mutateUpsertRuleProvider,
  parseConfigSummary,
  sanitizeControllerDiagnostic,
  sanitizeTextWithRedactions,
  type ParsedConfigSummary,
} from "./yaml-config.ts";

const DEFAULT_DELAY_URL = "https://www.gstatic.com/generate_204";
const SELECTION_TOKEN_SALT = randomBytes(16);

function makeSelectionToken(rawName: string): string {
  return createHmac("sha256", SELECTION_TOKEN_SALT).update(rawName, "utf8").digest("hex").slice(0, 12);
}

function settingsExtraRedactions(
  settings: MihomoSettingsValues | null | undefined,
): Map<string, string> | undefined {
  const sSecret = settings?.secret.trim();
  return sSecret ? new Map([[sSecret, "••••••••"]]) : undefined;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function buildEffectiveRedactionMap(opts: {
  yamlRedactedValues?: ReadonlyMap<string, string>;
  settingsSecret?: string;
  effectiveSecret?: string;
  externalControllerRedacted?: boolean;
  externalControllerRaw?: string;
  controllerUrl?: string;
  hasControllerOverride?: boolean;
}): Map<string, string> {
  const map = new Map<string, string>(opts.yamlRedactedValues ?? []);
  const sSecret = opts.settingsSecret?.trim();
  if (sSecret) map.set(sSecret, "••••••••");
  const eSecret = opts.effectiveSecret?.trim();
  if (eSecret) map.set(eSecret, "••••••••");
  if (!opts.hasControllerOverride && opts.externalControllerRedacted) {
    if (opts.externalControllerRaw) map.set(opts.externalControllerRaw, "••••••••");
    if (opts.controllerUrl) {
      try {
        const parsed = new URL(opts.controllerUrl);
        map.set(opts.controllerUrl, `${parsed.protocol}//••••••••`);
        if (parsed.host) map.set(parsed.host, "••••••••");
      } catch {
        map.set(opts.controllerUrl, "••••••••");
      }
    }
  }
  return map;
}

function wrapApiWithSanitizedErrors<T extends ReturnType<typeof createMihomoApi>>(
  rawApi: T,
  redactionMap: ReadonlyMap<string, string>,
  explicitSecrets: ReadonlyArray<string>,
): T {
  const sanitizeErr = (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    return new Error(sanitizeControllerDiagnostic(msg, redactionMap, explicitSecrets));
  };
  const wrapped = {} as Record<string, unknown>;
  for (const [key, val] of Object.entries(rawApi)) {
    if (typeof val === "function") {
      wrapped[key] = async (...args: unknown[]) => {
        try {
          return await (val as (...a: unknown[]) => Promise<unknown>)(...args);
        } catch (err) {
          throw sanitizeErr(err);
        }
      };
    } else {
      wrapped[key] = val;
    }
  }
  return wrapped as T;
}

function latestDelay(entry: LiveProxyEntry | undefined): number | null {
  const history = entry?.history;
  if (!history || history.length === 0) return null;
  const last = history[history.length - 1];
  return typeof last?.delay === "number" && last.delay > 0 ? last.delay : null;
}

interface LoadedContext {
  settings: MihomoSettingsValues | null;
  settingsError: string | null;
  paths: ResolvedMihomoPaths | null;
  controllerTrustworthy: boolean;
  raw: string | null;
  configExists: boolean;
  configError: string | null;
  summary: ParsedConfigSummary | null;
}

export async function loadContext(
  settingsStore: PluginSettings<typeof mihomoSettings.schema>,
): Promise<LoadedContext> {
  const readResult = await settingsStore.read();
  if (readResult.status !== "ready") {
    return {
      settings: null,
      settingsError:
        "插件连接设置无效，为避免误操作默认配置已暂停加载。请前往「设置 → 插件 → Clash / Mihomo」重置或修正。",
      paths: null,
      controllerTrustworthy: false,
      raw: null,
      configExists: false,
      configError: null,
      summary: null,
    };
  }

  const settings = readResult.values;
  const initialPaths = await resolvePaths(settings);
  let raw: string | null = null;
  let configExists = false;
  let configError: string | null = null;
  let summary: ParsedConfigSummary | null = null;

  try {
    raw = await readFile(initialPaths.configPath, "utf8");
    configExists = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    configExists = code !== "ENOENT";
    configError =
      code === "ENOENT"
        ? `未找到配置文件：${initialPaths.configPath}`
        : `读取配置文件失败：${err instanceof Error ? err.message : String(err)}`;
  }

  if (raw !== null) {
    try {
      summary = parseConfigSummary(raw, initialPaths.configPath, settingsExtraRedactions(settings));
    } catch (err) {
      configError = err instanceof Error ? err.message : String(err);
    }
  }

  const hasExplicitController = Boolean(settings.controllerUrl.trim());
  const controllerTrustworthy = summary !== null || hasExplicitController;
  const paths = await resolvePaths(settings, {
    externalController: summary?.externalController,
    secret: summary?.secret,
  });

  return {
    settings,
    settingsError: null,
    paths,
    controllerTrustworthy,
    raw,
    configExists,
    configError,
    summary,
  };
}

function requireValidContext(
  ctx: LoadedContext,
  options?: { requireLiveController?: boolean },
): {
  paths: ResolvedMihomoPaths;
  raw: string | null;
  summary: ParsedConfigSummary | null;
} {
  if (ctx.settingsError || !ctx.paths) {
    throw new Error(ctx.settingsError ?? "插件连接设置无效，请在设置中重置。");
  }
  if (options?.requireLiveController && !ctx.controllerTrustworthy) {
    throw new Error(
      `无法从当前配置确定目标控制器地址（${ctx.configError ?? "配置读取失败"}），已拒绝连接到默认 127.0.0.1:9090。`,
    );
  }
  return { paths: ctx.paths, raw: ctx.raw, summary: ctx.summary };
}

async function buildFullState(
  settingsStore: PluginSettings<typeof mihomoSettings.schema>,
  isolationDeps: LocalIsolationDeps,
): Promise<MihomoState> {
  const ctx = await loadContext(settingsStore);
  if (ctx.settingsError || !ctx.paths) {
    return {
      resolved: {
        configPath: "",
        configDir: "",
        backupDir: "",
        controllerUrl: "",
        hasSecret: false,
        mihomoBinary: null,
        configExists: false,
        configError: null,
        settingsError: ctx.settingsError ?? "插件连接设置无效。",
        revision: "",
        defaultLocalIsolation: true,
      },
      localIsolation: {
        supported: false,
        unsupportedReason: ctx.settingsError ?? "插件连接设置无效。",
        platform: isolationDeps.platform,
        uid: isolationDeps.uid,
        systemdAvailable: false,
        serviceActive: false,
        serviceEnabled: false,
        helperInstalled: false,
        certsReady: false,
        certExpiresAt: null,
        controllerSecretConfigured: false,
        expectedRoutes: [],
        configuredRoutes: [],
        inSync: false,
        unisolatedListenerCount: 0,
        hasGlobalMixedPort: false,
      },
      live: {
        reachable: false,
        error: ctx.settingsError ?? "插件连接设置无效。",
        version: null,
        meta: null,
        mode: null,
        mixedPort: null,
        allowLan: null,
        logLevel: null,
      },
      general: {
        mode: "rule",
        mixedPort: null,
        allowLan: null,
        bindAddress: "",
        externalController: "",
        logLevel: "info",
        ipv6: null,
        unifiedDelay: null,
        tcpConcurrent: null,
      },
      providers: [],
      proxies: [],
      listeners: [],
      groups: [],
      rules: [],
      ruleProviders: [],
      chains: [],
      availableTargets: ["DIRECT", "REJECT"],
    };
  }

  const { paths, raw, summary, configExists, configError, controllerTrustworthy } = ctx;
  const api = createMihomoApi({ controllerUrl: paths.controllerUrl, secret: paths.secret });

  let reachable = false;
  let liveError: string | null = null;
  let version: string | null = null;
  let meta: boolean | null = null;
  let liveMode: string | null = null;
  let liveMixedPort: number | null = null;
  let liveAllowLan: boolean | null = null;
  let liveLogLevel: string | null = null;
  let liveProxies: Record<string, LiveProxyEntry> = {};
  let liveProxyProviders: Record<
    string,
    {
      vehicleType?: string;
      updatedAt?: string;
      subscriptionInfo?: { Upload?: number; Download?: number; Total?: number; Expire?: number };
      proxies?: LiveProxyEntry[];
    }
  > = {};
  let liveRuleProviders: Record<string, { ruleCount?: number; updatedAt?: string }> = {};
  let liveRules: LiveRuleEntry[] = [];

  if (!controllerTrustworthy) {
    liveError = `配置文件读取或解析失败，已暂停连接默认控制器：${configError ?? "未知错误"}`;
  } else {
    try {
      const ver = await api.getVersion();
      reachable = true;
      version = ver.version ?? null;
      meta = typeof ver.meta === "boolean" ? ver.meta : null;

      const [cfgRes, proxiesRes, ppRes, rpRes, rulesRes] = await Promise.allSettled([
        api.getConfigs(),
        api.getProxies(),
        api.getProxyProviders(),
        api.getRuleProviders(),
        api.getRules(),
      ]);

      if (cfgRes.status === "fulfilled" && cfgRes.value) {
        liveMode = cfgRes.value.mode ?? null;
        liveMixedPort =
          typeof cfgRes.value["mixed-port"] === "number" ? cfgRes.value["mixed-port"] : null;
        liveAllowLan =
          typeof cfgRes.value["allow-lan"] === "boolean" ? cfgRes.value["allow-lan"] : null;
        liveLogLevel = cfgRes.value["log-level"] ?? null;
      }
      if (proxiesRes.status === "fulfilled" && proxiesRes.value?.proxies) {
        liveProxies = proxiesRes.value.proxies;
      }
      if (ppRes.status === "fulfilled" && ppRes.value?.providers) {
        liveProxyProviders = ppRes.value.providers;
      }
      if (rpRes.status === "fulfilled" && rpRes.value?.providers) {
        liveRuleProviders = rpRes.value.providers;
      }
      if (rulesRes.status === "fulfilled" && Array.isArray(rulesRes.value?.rules)) {
        liveRules = rulesRes.value.rules;
      }
    } catch (err) {
      liveError = err instanceof Error ? err.message : String(err);
    }
  }

  const parsed = summary ?? {
    revision: raw ? computeRevision(raw, paths.configPath) : "",
    externalController: "127.0.0.1:9090",
    externalControllerRedacted: false,
    secret: "",
    redactedValues: new Map<string, string>(),
    rawTopology: { providers: [], ruleProviders: [], proxies: [], listeners: [], groups: [] },
    general: {
      mode: liveMode ?? "rule",
      mixedPort: liveMixedPort,
      allowLan: liveAllowLan,
      bindAddress: "",
      externalController: "127.0.0.1:9090",
      logLevel: liveLogLevel ?? "info",
      ipv6: null,
      unifiedDelay: null,
      tcpConcurrent: null,
    },
    providers: [],
    proxies: [],
    listeners: [],
    groups: [],
    rules: [],
    ruleProviders: [],
    availableTargets: ["DIRECT", "REJECT"],
  };

  const hasControllerOverride = Boolean(ctx.settings?.controllerUrl.trim());
  const effectiveRedactionMap = buildEffectiveRedactionMap({
    yamlRedactedValues: parsed.redactedValues,
    settingsSecret: ctx.settings?.secret,
    effectiveSecret: paths.secret,
    externalControllerRedacted: parsed.externalControllerRedacted,
    externalControllerRaw: parsed.externalController,
    controllerUrl: paths.controllerUrl,
    hasControllerOverride,
  });
  const explicitSecrets = [ctx.settings?.secret ?? "", paths.secret, parsed.secret];
  const sanitizeLive = (val: string) => sanitizeTextWithRedactions(val, effectiveRedactionMap);
  const safeControllerUrl = (() => {
    if (!hasControllerOverride && parsed.externalControllerRedacted) {
      try {
        const parsedUrl = new URL(paths.controllerUrl);
        return `${parsedUrl.protocol}//••••••••`;
      } catch {
        return "••••••••";
      }
    }
    return sanitizeLive(paths.controllerUrl);
  })();
  const safeLiveError = liveError
    ? sanitizeControllerDiagnostic(liveError, effectiveRedactionMap, explicitSecrets)
    : null;

  const providers = parsed.providers.map((provider, idx) => {
    const rawProvName = parsed.rawTopology.providers[idx]?.rawName ?? provider.name;
    const live = hasOwn(liveProxyProviders, rawProvName)
      ? liveProxyProviders[rawProvName]
      : undefined;
    const sub = live?.subscriptionInfo;
    return {
      ...provider,
      live: live
        ? {
            vehicleType: live.vehicleType ?? "",
            nodeCount: live.proxies?.length ?? 0,
            updatedAt: live.updatedAt ?? null,
            subscriptionInfo: sub
              ? {
                  upload: sub.Upload ?? 0,
                  download: sub.Download ?? 0,
                  total: sub.Total ?? 0,
                  expire: sub.Expire ?? 0,
                }
              : null,
            nodes: (live.proxies ?? []).map((node) => {
              const rawName = node.name ?? "";
              const displayName = sanitizeLive(rawName);
              return {
                name: displayName,
                type: node.type ?? "",
                alive: node.alive === true,
                delay: latestDelay(node),
                tested: Boolean(node.history && node.history.length > 0),
                masked: displayName !== rawName,
              };
            }),
          }
        : null,
    };
  });

  // Mihomo stores provider-sourced nodes under GET /providers/proxies rather than top-level GET /proxies.
  // Index them per provider (plus global fallback) so group member boxes display live latency and status.
  const providerNodeMaps = new Map<string, Map<string, LiveProxyEntry>>();
  const anyProviderNodeMap = new Map<string, LiveProxyEntry>();
  for (const [provName, prov] of Object.entries(liveProxyProviders)) {
    const map = new Map<string, LiveProxyEntry>();
    for (const node of prov.proxies ?? []) {
      const nodeName = node.name ?? "";
      if (!nodeName) continue;
      map.set(nodeName, node);
      if (!anyProviderNodeMap.has(nodeName)) {
        anyProviderNodeMap.set(nodeName, node);
      }
    }
    providerNodeMaps.set(provName, map);
  }
  const resolveLiveGroupMember = (
    useProviders: ReadonlyArray<string>,
    memberName: string,
  ): LiveProxyEntry | undefined => {
    if (hasOwn(liveProxies, memberName)) return liveProxies[memberName];
    for (const provName of useProviders) {
      const hit = providerNodeMaps.get(provName)?.get(memberName);
      if (hit) return hit;
    }
    return anyProviderNodeMap.get(memberName);
  };

  const proxies = parsed.proxies.map((proxy, idx) => {
    const rawProxyName = parsed.rawTopology.proxies[idx]?.rawName ?? proxy.name;
    const live = hasOwn(liveProxies, rawProxyName) ? liveProxies[rawProxyName] : undefined;
    return {
      ...proxy,
      live: live
        ? {
            alive: live.alive === true,
            delay: latestDelay(live),
            type: live.type ?? proxy.type,
            dialerProxy: sanitizeLive(live["dialer-proxy"] ?? ""),
          }
        : null,
    };
  });

  const groups = parsed.groups.map((group, idx) => {
    const rawGroup = parsed.rawTopology.groups[idx];
    const rawGroupName = rawGroup?.rawName ?? group.name;
    const rawGroupUse = rawGroup?.use ?? group.use;
    const live = hasOwn(liveProxies, rawGroupName) ? liveProxies[rawGroupName] : undefined;
    const memberNames = live?.all ?? [];
    return {
      ...group,
      live: live
        ? {
            type: live.type ?? "",
            now: live.now ? sanitizeLive(live.now) : null,
            selectionToken: live.now ? makeSelectionToken(live.now) : "",
            alive: live.alive === true,
            all: memberNames.map((memberName) => {
              const member = resolveLiveGroupMember(rawGroupUse, memberName);
              const displayName = sanitizeLive(memberName);
              return {
                name: displayName,
                type: member?.type ?? "",
                alive: member?.alive === true,
                delay: latestDelay(member),
                tested: Boolean(member?.history && member.history.length > 0),
                masked: displayName !== memberName,
                selected: Boolean(live.now && live.now === memberName),
              };
            }),
          }
        : null,
    };
  });

  const rules = parsed.rules.map((rule) => {
    const matchedLive =
      liveRules[rule.index] &&
      liveRules[rule.index].proxy === rule.target &&
      (liveRules[rule.index].payload ?? "") === rule.payload
        ? liveRules[rule.index]
        : undefined;
    return {
      ...rule,
      liveHitCount:
        typeof matchedLive?.extra?.hitCount === "number" ? matchedLive.extra.hitCount : null,
      liveHitAt: matchedLive?.extra?.hitAt ?? null,
      liveDisabled:
        typeof matchedLive?.extra?.disabled === "boolean" ? matchedLive.extra.disabled : null,
    };
  });

  const ruleProviders = parsed.ruleProviders.map((rp, idx) => {
    const rawRpName = parsed.rawTopology.ruleProviders[idx]?.rawName ?? rp.name;
    const live = hasOwn(liveRuleProviders, rawRpName) ? liveRuleProviders[rawRpName] : undefined;
    return {
      ...rp,
      liveCount: typeof live?.ruleCount === "number" ? live.ruleCount : null,
      liveUpdatedAt: live?.updatedAt ?? null,
    };
  });

  const chains = buildChainSummaries(parsed, liveProxies, effectiveRedactionMap);
  const localIsolation = await inspectLocalIsolationStatus(
    paths.configDir,
    summary,
    isolationDeps,
  );

  return {
    resolved: {
      configPath: paths.configPath,
      configDir: paths.configDir,
      backupDir: paths.backupDir,
      controllerUrl: safeControllerUrl,
      hasSecret: Boolean(paths.secret),
      mihomoBinary: paths.mihomoBinary,
      configExists,
      configError,
      settingsError: null,
      revision: summary ? parsed.revision : "",
      defaultLocalIsolation: ctx.settings?.defaultLocalIsolation ?? true,
    },
    localIsolation,
    live: {
      reachable,
      error: safeLiveError,
      version,
      meta,
      mode: liveMode,
      mixedPort: liveMixedPort,
      allowLan: liveAllowLan,
      logLevel: liveLogLevel,
    },
    general: parsed.general,
    providers,
    proxies,
    listeners: parsed.listeners,
    groups,
    rules,
    ruleProviders,
    chains,
    availableTargets: parsed.availableTargets,
  };
}

export function registerMihomoHandlers(
  server: PluginServerContext,
  settingsStore: PluginSettings<typeof mihomoSettings.schema>,
  isolationDepsOverride?: Partial<LocalIsolationDeps>,
) {
  const isolationDeps = createDefaultIsolationDeps(isolationDepsOverride);
  const getApi = async (requireLiveController = true) => {
    const ctx = await loadContext(settingsStore);
    const { paths } = requireValidContext(ctx, { requireLiveController });
    const hasControllerOverride = Boolean(ctx.settings!.controllerUrl.trim());
    const redactionMap = buildEffectiveRedactionMap({
      yamlRedactedValues: ctx.summary?.redactedValues,
      settingsSecret: ctx.settings?.secret,
      effectiveSecret: paths.secret,
      externalControllerRedacted: ctx.summary?.externalControllerRedacted,
      externalControllerRaw: ctx.summary?.externalController,
      controllerUrl: paths.controllerUrl,
      hasControllerOverride,
    });
    const explicitSecrets = [
      ctx.settings?.secret ?? "",
      paths.secret,
      ctx.summary?.secret ?? "",
    ];
    const reloadFromValidated = async (configPath: string, validatedRaw: string) => {
      const fromYaml = extractControllerFromYaml(validatedRaw, hasControllerOverride);
      const target = await resolvePaths(ctx.settings!, fromYaml);
      const reloadRedactionMap = buildEffectiveRedactionMap({
        yamlRedactedValues: fromYaml.redactedValues ?? ctx.summary?.redactedValues,
        settingsSecret: ctx.settings?.secret,
        effectiveSecret: target.secret,
        externalControllerRedacted: fromYaml.externalControllerRedacted,
        externalControllerRaw: fromYaml.externalController,
        controllerUrl: target.controllerUrl,
        hasControllerOverride,
      });
      const reloadSecrets = [
        ctx.settings?.secret ?? "",
        target.secret,
        fromYaml.secret ?? "",
      ];
      await wrapApiWithSanitizedErrors(
        createMihomoApi({
          controllerUrl: target.controllerUrl,
          secret: target.secret,
        }),
        reloadRedactionMap,
        reloadSecrets,
      ).reloadConfig(configPath);
    };
    const extraRedactions = settingsExtraRedactions(ctx.settings);
    return {
      ctx,
      paths,
      redactionMap,
      extraRedactions,
      explicitSecrets,
      api: wrapApiWithSanitizedErrors(
        createMihomoApi({ controllerUrl: paths.controllerUrl, secret: paths.secret }),
        redactionMap,
        explicitSecrets,
      ),
      reloadFromValidated,
    };
  };

  server.handle(getStateRpc, async () => buildFullState(settingsStore, isolationDeps));

  server.handle(revealSecretRpc, async ({ kind, name, revision }) => {
    const ctx = await loadContext(settingsStore);
    const { paths, raw } = requireValidContext(ctx);
    if (raw === null) throw new Error(ctx.configError ?? "未找到 Mihomo 配置文件。");
    if (computeRevision(raw, paths.configPath) !== revision) {
      throw new Error("配置版本已变更，请关闭弹窗刷新后再查看原值。");
    }
    return extractSecret(raw, kind, name);
  });

  server.handle(setModeRpc, async ({ mode, persist, revision }) => {
    const { paths, api, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    if (!persist) {
      await api.patchMode(mode);
      return {
        ok: true,
        mode,
        persisted: false,
        reloaded: true,
        revision: null,
        backupPath: null,
        message: `已实时切换运行模式为 ${mode}。`,
      };
    }

    // Validate revision & persist BEFORE changing live mode so a rejected write never mutates live traffic.
    const result = await applyConfigChange({
      paths,
      expectedRevision: revision ?? "",
      reason: `mode-${mode}`,
      transform: (currentRaw) => mutateMode(currentRaw, mode),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
    return {
      ok: true,
      mode,
      persisted: true,
      reloaded: result.reloaded,
      revision: result.revision,
      backupPath: result.backupPath,
      message: result.message,
    };
  });

  server.handle(selectProxyRpc, async ({ group, proxy }) => {
    const { redactionMap, api } = await getApi();
    const sanitizeLive = (val: string) => sanitizeTextWithRedactions(val, redactionMap);
    if (group.includes("••••") || proxy.includes("••••")) {
      throw new Error("脱敏占位节点不支持直接切换，请在高级 YAML 中解除共享敏感锚点后再操作。");
    }
    await api.selectProxy(group, proxy);
    return { ok: true, group: sanitizeLive(group), proxy: sanitizeLive(proxy) };
  });

  server.handle(testDelayRpc, async ({ kind, name, url, timeout }) => {
    const { redactionMap, api } = await getApi();
    const sanitizeLive = (val: string) => sanitizeTextWithRedactions(val, redactionMap);
    if (name.includes("••••")) {
      throw new Error("脱敏占位名称不支持直接测速。");
    }
    const probeUrl = url?.trim() || DEFAULT_DELAY_URL;
    const probeTimeout = timeout ?? 5000;

    if (kind === "proxy") {
      const res = await api.testProxyDelay(name, probeUrl, probeTimeout);
      const delay = typeof res?.delay === "number" && res.delay > 0 ? res.delay : null;
      const safeName = sanitizeLive(name);
      const delays = Object.create(null) as Record<string, number | null>;
      Object.defineProperty(delays, safeName, {
        value: delay,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      return {
        ok: delay !== null,
        delays,
        message: delay !== null ? `${safeName} 延迟 ${delay} ms` : `${safeName} 测速超时或不可达`,
      };
    }

    if (kind === "group") {
      const res = await api.testGroupDelay(name, probeUrl, probeTimeout);
      const entries = Object.entries(res ?? {});
      // R9-M2 & R10-M4: Reserve all unredacted literal keys first and use a null-prototype dictionary
      // with Object.defineProperty so keys like `__proto__` are preserved verbatim without collisions.
      const reservedLiteralKeys = new Set<string>();
      for (const [k] of entries) {
        if (sanitizeLive(k) === k) reservedLiteralKeys.add(k);
      }
      const delays = Object.create(null) as Record<string, number | null>;
      let maskedCounter = 0;
      for (const [k, v] of entries) {
        const safeKey = sanitizeLive(k);
        let key = safeKey;
        if (safeKey !== k) {
          do {
            maskedCounter += 1;
            key = `${safeKey} #${maskedCounter}`;
          } while (reservedLiteralKeys.has(key) || Object.prototype.hasOwnProperty.call(delays, key));
        }
        Object.defineProperty(delays, key, {
          value: typeof v === "number" && v > 0 ? v : null,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      return {
        ok: true,
        delays,
        message: `已完成代理组「${sanitizeLive(name)}」测速（${Object.keys(delays).length} 个节点）。`,
      };
    }

    await api.healthcheckProxyProvider(name);
    return {
      ok: true,
      delays: {},
      message: `已完成订阅「${sanitizeLive(name)}」健康检查。`,
    };
  });

  server.handle(updateProviderRpc, async ({ kind, name }) => {
    const { redactionMap, api } = await getApi();
    const sanitizeLive = (val: string) => sanitizeTextWithRedactions(val, redactionMap);
    if (name.includes("••••")) {
      throw new Error("脱敏占位名称不支持直接更新。");
    }
    if (kind === "proxy") {
      await api.updateProxyProvider(name);
      return { ok: true, message: `已更新节点订阅「${sanitizeLive(name)}」。` };
    }
    await api.updateRuleProvider(name);
    return { ok: true, message: `已更新规则集「${sanitizeLive(name)}」。` };
  });

  server.handle(reloadConfigRpc, async () => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi(true);
    const res = await validatedReloadConfig({
      paths,
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
    return { ok: res.ok, message: res.message };
  });

  server.handle(checkEgressRpc, async ({ port, host, protocol, expectedIp }) => {
    const ctx = await loadContext(settingsStore);
    requireValidContext(ctx);
    return checkProxyEgress({ port, host, protocol, expectedIp });
  });

  server.handle(upsertProviderRpc, async (input) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    return applyConfigChange({
      paths,
      expectedRevision: input.revision,
      reason: `provider-${input.name}`,
      transform: (currentRaw) => mutateUpsertProvider(currentRaw, input, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(deleteProviderRpc, async ({ revision, name }) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    return applyConfigChange({
      paths,
      expectedRevision: revision,
      reason: `del-provider-${name}`,
      transform: (currentRaw) => mutateDeleteProvider(currentRaw, name, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(upsertProxyRpc, async (input) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    return applyConfigChange({
      paths,
      expectedRevision: input.revision,
      reason: `proxy-${input.name}`,
      transform: (currentRaw) => mutateUpsertProxy(currentRaw, input, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(deleteProxyRpc, async ({ revision, name }) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    return applyConfigChange({
      paths,
      expectedRevision: revision,
      reason: `del-proxy-${name}`,
      transform: (currentRaw) => mutateDeleteProxy(currentRaw, name, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  const syncGateAfterDiskChange = async (
    configPath: string,
    configDir: string,
    extraRedactions: ReadonlyMap<string, string> | undefined,
    opts?: { forceRestart?: boolean },
  ) => {
    const nextRaw = await readFile(configPath, "utf8");
    const nextSummary = parseConfigSummary(nextRaw, configPath, extraRedactions);
    const nextRoutes = deriveIsolatedRoutes(nextSummary);
    return syncLocalAccessService(configDir, nextRoutes, isolationDeps, opts);
  };

  server.handle(upsertListenerRpc, async (input) => {
    const { ctx, paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    const prevRoutes = deriveIsolatedRoutes(ctx.summary);
    const targetOriginal = input.originalName || input.name;
    const prevListener = ctx.summary?.rawTopology.listeners.find(
      (l) => l.rawName === targetOriginal,
    );
    const wasIsolated = Boolean(prevListener?.tlsClientAuth);
    const willBeIsolated =
      input.localIsolation === true || (input.localIsolation === undefined && wasIsolated);

    if (willBeIsolated) {
      await ensureMtlsCertificates(paths.configDir, isolationDeps);
    }

    // If turning OFF isolation on an existing isolated listener, release 127.0.0.1:<port>
    // from the UID gate right after validation + atomic write and right before Mihomo reloads.
    const releasingGatePort =
      wasIsolated &&
      input.localIsolation === false &&
      prevRoutes.length > 0 &&
      isolationDeps.platform === "linux";
    let gateStoppedForHandover = false;

    let result;
    try {
      result = await applyConfigChange({
        paths,
        expectedRevision: input.revision,
        reason: `listener-${input.name}`,
        transform: (currentRaw) => mutateUpsertListener(currentRaw, input, extraRedactions),
        beforeReload: releasingGatePort
          ? async () => {
              await stopLocalAccessService(isolationDeps);
              gateStoppedForHandover = true;
            }
          : undefined,
        reloadFn: reloadFromValidated,
        extraRedactions,
        extraSecrets: explicitSecrets,
      });
    } catch (err) {
      if (gateStoppedForHandover && prevRoutes.length > 0) {
        await syncLocalAccessService(paths.configDir, prevRoutes, isolationDeps).catch(() => {});
      }
      throw err;
    }

    if (gateStoppedForHandover && !result.reloaded && prevRoutes.length > 0) {
      await syncLocalAccessService(paths.configDir, prevRoutes, isolationDeps).catch(() => {});
      return result;
    }

    if (isolationDeps.platform === "linux" && result.reloaded && (prevRoutes.length > 0 || willBeIsolated)) {
      try {
        const synced = await syncGateAfterDiskChange(
          paths.configPath,
          paths.configDir,
          extraRedactions,
        );
        result.message = synced.active
          ? `${result.message}（本机 UID 门禁已同步，保护 ${synced.routeCount} 个端口）`
          : `${result.message}（已关闭无路由的本机 UID 门禁）`;
      } catch (err) {
        result.message = `${result.message}；但本机 UID 门禁同步失败：${err instanceof Error ? err.message : String(err)}`;
      }
    }
    return result;
  });

  server.handle(deleteListenerRpc, async ({ revision, name }) => {
    const { ctx, paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    const prevRoutes = deriveIsolatedRoutes(ctx.summary);
    const result = await applyConfigChange({
      paths,
      expectedRevision: revision,
      reason: `del-listener-${name}`,
      transform: (currentRaw) => mutateDeleteListener(currentRaw, name, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
    if (isolationDeps.platform === "linux" && result.reloaded && prevRoutes.length > 0) {
      try {
        const synced = await syncGateAfterDiskChange(
          paths.configPath,
          paths.configDir,
          extraRedactions,
        );
        result.message = synced.active
          ? `${result.message}（本机 UID 门禁已同步，保护 ${synced.routeCount} 个端口）`
          : `${result.message}（已停止本机 UID 门禁）`;
      } catch (err) {
        result.message = `${result.message}；但本机 UID 门禁同步失败：${err instanceof Error ? err.message : String(err)}`;
      }
    }
    return result;
  });

  server.handle(manageLocalIsolationRpc, async ({ action, revision }) => {
    const { ctx, paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi(true);
    if (isolationDeps.platform !== "linux") {
      throw new Error("本机按用户 UID 隔离仅支持 Linux 主机。");
    }

    if (action === "sync") {
      const currentRoutes = deriveIsolatedRoutes(ctx.summary);
      const synced = await syncLocalAccessService(
        paths.configDir,
        currentRoutes,
        isolationDeps,
        { forceRestart: true },
      );
      return {
        ok: true,
        revision: ctx.summary?.revision ?? "",
        message: synced.active
          ? `本机 UID 门禁已同步并重启（保护 ${synced.routeCount} 个端口）。`
          : "当前无 mTLS 隔离端口，已停止本机 UID 门禁服务。",
      };
    }

    if (action === "rotate-certs") {
      const currentRoutes = deriveIsolatedRoutes(ctx.summary);
      if (currentRoutes.length === 0) {
        throw new Error("当前没有启用 mTLS 隔离的监听端口，无需轮换证书。");
      }
      await rotateMtlsCertificates(paths.configDir, isolationDeps);
      await validatedReloadConfig({
        paths,
        reloadFn: reloadFromValidated,
        extraRedactions,
        extraSecrets: explicitSecrets,
      });
      await syncLocalAccessService(paths.configDir, currentRoutes, isolationDeps, {
        forceRestart: true,
      });
      return {
        ok: true,
        revision: ctx.summary?.revision ?? "",
        message: `mTLS 证书已轮换，Mihomo 与本机 UID 门禁（${currentRoutes.length} 个端口）均已重载生效。`,
      };
    }

    if (!revision) {
      throw new Error("修改配置需要提供当前配置 revision，请刷新后重试。");
    }

    if (action === "enable") {
      await ensureMtlsCertificates(paths.configDir, isolationDeps);
      const generatedSecret = randomBytes(32).toString("hex");
      const res = await applyConfigChange({
        paths,
        expectedRevision: revision,
        reason: "enable-local-isolation",
        transform: (currentRaw) =>
          mutateSetAllLocalIsolation(currentRaw, { enable: true, generatedSecret }),
        reloadFn: reloadFromValidated,
        extraRedactions,
        extraSecrets: [...explicitSecrets, generatedSecret],
      });
      if (!res.reloaded) {
        return {
          ok: true,
          revision: res.revision,
          backupPath: res.backupPath,
          message: `本机用户隔离配置已写入，但 Mihomo 重载失败（${res.reloadError ?? "未知错误"}），暂未启动 UID 门禁以避免端口冲突；请在 Mihomo 重载后点击「同步/重启门禁」。`,
        };
      }
      const synced = await syncGateAfterDiskChange(
        paths.configPath,
        paths.configDir,
        extraRedactions,
        { forceRestart: true },
      );
      return {
        ok: true,
        revision: res.revision,
        backupPath: res.backupPath,
        message: `已开启本机用户隔离（仅 UID ${isolationDeps.uid ?? "当前用户"} 可访问），保护 ${synced.routeCount} 个端口。`,
      };
    }

    // action === "disable": validate & write atomically first, stop UID gate immediately before
    // Mihomo reloads so 127.0.0.1 ports are free, and restore gate if reload fails.
    const prevRoutes = deriveIsolatedRoutes(ctx.summary);
    let gateStoppedForHandover = false;
    try {
      const res = await applyConfigChange({
        paths,
        expectedRevision: revision,
        reason: "disable-local-isolation",
        transform: (rawNow) => mutateSetAllLocalIsolation(rawNow, { enable: false }),
        beforeReload: async () => {
          await stopLocalAccessService(isolationDeps);
          gateStoppedForHandover = true;
        },
        reloadFn: reloadFromValidated,
        extraRedactions,
        extraSecrets: explicitSecrets,
      });
      if (!res.reloaded) {
        if (gateStoppedForHandover && prevRoutes.length > 0) {
          await syncLocalAccessService(paths.configDir, prevRoutes, isolationDeps).catch(() => {});
        }
        return {
          ok: true,
          revision: res.revision,
          backupPath: res.backupPath,
          message: `配置已写入，但 Mihomo 重载失败（${res.reloadError ?? "未知错误"}），已恢复原 UID 门禁以避免断网。`,
        };
      }
      await syncLocalAccessService(paths.configDir, [], isolationDeps);
      return {
        ok: true,
        revision: res.revision,
        backupPath: res.backupPath,
        message: "已关闭本机用户隔离，监听端口已恢复直接绑定 127.0.0.1（控制口密钥已保留）。",
      };
    } catch (err) {
      if (gateStoppedForHandover && prevRoutes.length > 0) {
        await syncLocalAccessService(paths.configDir, prevRoutes, isolationDeps).catch(() => {});
      }
      throw err;
    }
  });

  server.handle(upsertGroupRpc, async (input) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    return applyConfigChange({
      paths,
      expectedRevision: input.revision,
      reason: `group-${input.name}`,
      transform: (currentRaw) => mutateUpsertGroup(currentRaw, input, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(deleteGroupRpc, async ({ revision, name }) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    return applyConfigChange({
      paths,
      expectedRevision: revision,
      reason: `del-group-${name}`,
      transform: (currentRaw) => mutateDeleteGroup(currentRaw, name, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(saveRulesRpc, async ({ revision, rules, sourceIndices }) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi(true);
    return applyConfigChange({
      paths,
      expectedRevision: revision,
      reason: "rules",
      transform: (currentRaw) => mutateRules(currentRaw, rules, sourceIndices, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(upsertRuleProviderRpc, async (input) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    return applyConfigChange({
      paths,
      expectedRevision: input.revision,
      reason: `rule-provider-${input.name}`,
      transform: (currentRaw) => mutateUpsertRuleProvider(currentRaw, input, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(deleteRuleProviderRpc, async ({ revision, name }) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi();
    return applyConfigChange({
      paths,
      expectedRevision: revision,
      reason: `del-rule-provider-${name}`,
      transform: (currentRaw) => mutateDeleteRuleProvider(currentRaw, name, extraRedactions),
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(getConnectionsRpc, async () => {
    const { redactionMap, explicitSecrets, api } = await getApi();
    const sanitizeLive = (val: string) => sanitizeTextWithRedactions(val, redactionMap);
    try {
      const payload = await api.getConnections();
      const connections = (payload.connections ?? [])
        .filter((item) => Boolean(item.id?.trim()))
        .map((item) => ({
          id: item.id!.trim(),
          inboundName: sanitizeLive(item.metadata?.inboundName ?? ""),
          inboundPort: item.metadata?.inboundPort ?? "",
          host: item.metadata?.host ?? "",
          destinationIp: item.metadata?.destinationIP ?? "",
          destinationPort: item.metadata?.destinationPort ?? "",
          network: item.metadata?.network ?? "",
          chains: Array.isArray(item.chains) ? item.chains.map((ch) => sanitizeLive(ch)) : [],
          rule: item.rule ?? "",
          rulePayload: sanitizeLive(item.rulePayload ?? ""),
          upload: item.upload ?? 0,
          download: item.download ?? 0,
          start: item.start ?? "",
        }));
      return {
        reachable: true,
        error: null,
        uploadTotal: payload.uploadTotal ?? 0,
        downloadTotal: payload.downloadTotal ?? 0,
        connections,
      };
    } catch (err) {
      return {
        reachable: false,
        error: sanitizeControllerDiagnostic(
          err instanceof Error ? err.message : String(err),
          redactionMap,
          explicitSecrets,
        ),
        uploadTotal: 0,
        downloadTotal: 0,
        connections: [],
      };
    }
  });

  server.handle(closeConnectionRpc, async ({ id, all }) => {
    const { api } = await getApi();
    if (all === true) {
      await api.closeAllConnections();
      return { ok: true, message: "已断开全部活动连接。" };
    }
    const targetId = id?.trim();
    if (!targetId) {
      throw new Error("缺少有效的连接 ID。");
    }
    await api.closeConnection(targetId);
    return { ok: true, message: "已断开该连接。" };
  });

  server.handle(getRawYamlRpc, async ({ includeSecrets }) => {
    const ctx = await loadContext(settingsStore);
    const { paths, raw } = requireValidContext(ctx);
    if (raw === null) throw new Error(ctx.configError ?? "未找到 Mihomo 配置文件。");
    const masked = !includeSecrets;
    return {
      revision: computeRevision(raw, paths.configPath),
      yaml: masked ? maskYamlSecrets(raw, settingsExtraRedactions(ctx.settings)) : raw,
      masked,
    };
  });

  server.handle(validateYamlRpc, async ({ yaml }) => {
    const ctx = await loadContext(settingsStore);
    const { paths } = requireValidContext(ctx);
    const extraRedactions = settingsExtraRedactions(ctx.settings);
    const explicitSecrets = [
      ctx.settings?.secret ?? "",
      paths.secret,
      ctx.summary?.secret ?? "",
    ];
    return validateYamlWithMihomo({
      yamlText: yaml,
      configDir: paths.configDir,
      mihomoBinary: paths.mihomoBinary,
      requireBinary: false,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(saveRawYamlRpc, async ({ revision, yaml }) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi(false);
    return applyConfigChange({
      paths,
      expectedRevision: revision,
      reason: "raw-yaml",
      transform: () => yaml,
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });

  server.handle(listBackupsRpc, async () => {
    const ctx = await loadContext(settingsStore);
    const { paths } = requireValidContext(ctx);
    return {
      backupDir: paths.backupDir,
      backups: await listBackups(paths.backupDir),
    };
  });

  server.handle(restoreBackupRpc, async ({ revision, filename }) => {
    const { paths, extraRedactions, explicitSecrets, reloadFromValidated } = await getApi(false);
    const backupContent = await readBackupFile(paths.backupDir, filename);
    return applyConfigChange({
      paths,
      expectedRevision: revision,
      reason: "restore",
      transform: () => backupContent,
      reloadFn: reloadFromValidated,
      extraRedactions,
      extraSecrets: explicitSecrets,
    });
  });
}

function extractControllerFromYaml(
  yamlText: string,
  hasExplicitControllerOverride: boolean,
): {
  externalController?: string;
  externalControllerRedacted?: boolean;
  secret?: string;
  redactedValues?: Map<string, string>;
} {
  try {
    const parsed = parseConfigSummary(yamlText);
    return {
      externalController: parsed.externalController,
      externalControllerRedacted: parsed.externalControllerRedacted,
      secret: parsed.secret,
      redactedValues: parsed.redactedValues,
    };
  } catch (err) {
    if (hasExplicitControllerOverride) {
      return {};
    }
    throw new Error(
      `无法从校验后的配置确定控制器地址，已中止热重载：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
