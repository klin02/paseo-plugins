import { createHash } from "node:crypto";
import { isIP } from "node:net";
import {
  LineCounter,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  type Document,
  type ParsedNode,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import type {
  ChainHop,
  ChainSummary,
  ListenerView,
  ProxyGroupView,
  ProxyProviderView,
  RuleProviderView,
  RuleView,
  StaticProxyView,
} from "../shared/contracts.ts";

interface RawChainTopology {
  providers: Array<{ rawName: string; displayName: string; masked: boolean }>;
  ruleProviders: Array<{ rawName: string; displayName: string; masked: boolean }>;
  proxies: Array<{
    index: number;
    rawName: string;
    displayName: string;
    masked: boolean;
    type: string;
    server: string;
    port: number | null;
    dialerProxy: string;
  }>;
  listeners: Array<{
    index: number;
    rawName: string;
    displayName: string;
    masked: boolean;
    type: string;
    listen: string;
    clientListen: string;
    tlsEnabled: boolean;
    tlsClientAuth: boolean;
    port: number;
    proxy: string;
  }>;
  groups: Array<{
    index: number;
    rawName: string;
    displayName: string;
    masked: boolean;
    type: string;
    use: string[];
    proxies: string[];
  }>;
}

export interface ParsedConfigSummary {
  revision: string;
  externalController: string;
  externalControllerRedacted: boolean;
  secret: string;
  redactedValues: Map<string, string>;
  rawTopology: RawChainTopology;
  general: {
    mode: string;
    mixedPort: number | null;
    allowLan: boolean | null;
    bindAddress: string;
    externalController: string;
    logLevel: string;
    ipv6: boolean | null;
    unifiedDelay: boolean | null;
    tcpConcurrent: boolean | null;
  };
  providers: Omit<ProxyProviderView, "live">[];
  proxies: Omit<StaticProxyView, "live">[];
  listeners: ListenerView[];
  groups: Omit<ProxyGroupView, "live">[];
  rules: Omit<RuleView, "liveHitCount" | "liveHitAt" | "liveDisabled">[];
  ruleProviders: Omit<RuleProviderView, "liveCount" | "liveUpdatedAt">[];
  availableTargets: string[];
}

const EDITABLE_PROXY_TYPES = new Set(["socks5", "http"]);
const EDITABLE_LISTENER_TYPES = new Set(["mixed", "http", "socks"]);
const EDITABLE_GROUP_TYPES = new Set(["select", "url-test", "fallback", "load-balance"]);
const COMPLEX_RULE_TYPES = new Set(["AND", "OR", "NOT", "SUB-RULE"]);

const SAFE_URL_PATH_SEGMENTS = new Set([
  "api",
  "v1",
  "v2",
  "v3",
  "client",
  "subscribe",
  "sub",
  "link",
  "download",
  "clash",
  "meta",
  "mihomo",
  "yaml",
  "yml",
  "profile",
  "profiles",
  "data",
  "resources",
  "obtain",
  "get",
  "generate_204",
]);

const SAFE_URL_QUERY_KEYS = new Set([
  "token",
  "flag",
  "target",
  "type",
  "clash",
  "meta",
  "mihomo",
  "sub",
  "list",
  "emoji",
  "udp",
  "tfo",
  "scv",
  "fdn",
  "sort",
  "expand",
  "classic",
  "new_name",
  "include",
  "exclude",
  "config",
  "filename",
  "ver",
  "version",
  "format",
  "lang",
  "mu",
  "extend",
  "dns",
  "interval",
]);

export function formatSafeYamlParseError(
  err: {
    code?: string;
    pos?: [number, number];
    linePos?: Array<{ line: number; col: number }>;
  },
  lineCounter?: LineCounter,
): string {
  const code = err.code || "YAML_SYNTAX_ERROR";
  const loc =
    err.linePos?.[0] ??
    (lineCounter && err.pos ? lineCounter.linePos(err.pos[0]) : undefined);
  return loc ? `${code}（第 ${loc.line} 行，第 ${loc.col} 列）` : code;
}

export function computeRevision(raw: string, configPath?: string): string {
  const hash = createHash("sha256");
  if (configPath) {
    hash.update(configPath, "utf8");
    hash.update("\0", "utf8");
  }
  hash.update(raw, "utf8");
  return hash.digest("hex").slice(0, 16);
}

export function maskUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const auth = parsed.username || parsed.password ? "••••@" : "";
    const segments = parsed.pathname.split("/");
    const maskedPath = segments
      .map((seg) => {
        if (!seg) return seg;
        if (SAFE_URL_PATH_SEGMENTS.has(seg.toLowerCase())) return seg;
        return "••••";
      })
      .join("/");
    const rawSearch = parsed.search.startsWith("?") ? parsed.search.slice(1) : "";
    const params: string[] = [];
    if (rawSearch) {
      for (const part of rawSearch.split("&")) {
        if (!part) continue;
        const eqIdx = part.indexOf("=");
        if (eqIdx <= 0) {
          // Bare query token (e.g. /sub?SENTINEL) or leading '=' -> mask completely.
          params.push("••••");
          continue;
        }
        const rawKey = part.slice(0, eqIdx);
        let decodedKey = "";
        try {
          decodedKey = decodeURIComponent(rawKey.replace(/\+/g, " "));
        } catch {
          params.push("••••=••••");
          continue;
        }
        if (SAFE_URL_QUERY_KEYS.has(decodedKey.toLowerCase())) {
          params.push(`${decodedKey}=••••`);
        } else {
          params.push("••••=••••");
        }
      }
    }
    const query = params.length ? `?${params.join("&")}` : "";
    return `${parsed.protocol}//${auth}${parsed.host}${maskedPath}${query}`;
  } catch {
    return "••••••";
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : value == null ? fallback : String(value);
}

function asNumberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asBooleanOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => asString(item)).filter((item) => item.length > 0);
}

function generateSafeProviderPath(
  dirPrefix: string,
  name: string,
  ext: string,
  existingPaths: Set<string>,
): string {
  const trimmed = name.trim();
  const isPureAsciiSlug = /^[A-Za-z0-9._-]+$/.test(trimmed);
  const hash = createHash("sha256").update(trimmed, "utf8").digest("hex").slice(0, 8);
  const asciiPrefix = trimmed
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);

  const baseSlug = isPureAsciiSlug
    ? trimmed
    : asciiPrefix
      ? `${asciiPrefix}-${hash}`
      : `item-${hash}`;

  let candidate = `${dirPrefix}/${baseSlug}.${ext}`;
  let counter = 2;
  while (existingPaths.has(candidate)) {
    candidate = `${dirPrefix}/${baseSlug}-${counter}.${ext}`;
    counter += 1;
  }
  return candidate;
}

const KNOWN_PROXY_KEYS = new Set([
  "name",
  "type",
  "server",
  "port",
  "username",
  "password",
  "dialer-proxy",
  "tls",
  "udp",
  "skip-cert-verify",
]);

export function parseRuleString(
  raw: string,
  index: number,
): Omit<RuleView, "liveHitCount" | "liveHitAt" | "liveDisabled"> {
  const firstComma = raw.indexOf(",");
  const rawType = (firstComma === -1 ? raw : raw.slice(0, firstComma)).trim();
  const upper = rawType.toUpperCase();

  if (COMPLEX_RULE_TYPES.has(upper) || raw.includes("(") || raw.includes(")")) {
    const lastComma = raw.lastIndexOf(",");
    const target = lastComma > firstComma ? raw.slice(lastComma + 1).trim() : "";
    const payload =
      firstComma !== -1 && lastComma > firstComma
        ? raw.slice(firstComma + 1, lastComma).trim()
        : raw;
    return {
      index,
      raw,
      type: rawType || "COMPLEX",
      editable: false,
      payload,
      target,
      noResolve: false,
      extraParams: [],
    };
  }

  const rawParts = raw.split(",");
  const hasPaddedToken =
    raw !== raw.trim() || rawParts.some((part) => part !== part.trim());
  const parts = rawParts.map((part) => part.trim());
  const type = parts[0] ?? "";

  if (upper === "MATCH") {
    return {
      index,
      raw,
      type: type || "MATCH",
      editable: !hasPaddedToken && Boolean(parts[1]),
      payload: "",
      target: parts[1] ?? "",
      noResolve: false,
      extraParams: parts.slice(2).filter(Boolean),
    };
  }

  const payload = parts[1] ?? "";
  const target = parts[2] ?? "";
  const rest = parts.slice(3).filter(Boolean);
  const noResolve = rest.some((item) => item.toLowerCase() === "no-resolve");
  const extraParams = rest.filter((item) => item.toLowerCase() !== "no-resolve");

  return {
    index,
    raw,
    type,
    editable: !hasPaddedToken && Boolean(type && target),
    payload,
    target,
    noResolve,
    extraParams,
  };
}

export function formatRuleString(input: {
  type: string;
  payload?: string;
  target: string;
  noResolve?: boolean;
  extraParams?: string[];
}): string {
  const type = input.type;
  const target = input.target;
  if (!type || !type.trim()) throw new Error("规则类型不能为空。");
  if (type !== type.trim() || type.includes(",")) {
    throw new Error("规则类型包含首尾空白字符或逗号，请在高级 YAML 中编辑。");
  }
  if (!target || !target.trim()) throw new Error("规则目标策略不能为空。");
  if (target !== target.trim() || target.includes(",")) {
    throw new Error("规则目标策略包含首尾空白字符或逗号，无法写入规则列表，请在高级 YAML 中编辑。");
  }
  if (type.toUpperCase() === "MATCH") {
    const parts = ["MATCH", target];
    for (const extra of input.extraParams ?? []) {
      const trimmed = extra.trim();
      if (trimmed) parts.push(trimmed);
    }
    return parts.join(",");
  }
  const payload = input.payload ?? "";
  if (!payload || !payload.trim()) throw new Error(`规则 ${type} 需要填写匹配内容。`);
  if (payload !== payload.trim() || payload.includes(",")) {
    throw new Error(`规则 ${type} 的匹配内容包含首尾空白字符或逗号，无法写入规则列表，请在高级 YAML 中编辑。`);
  }
  const parts = [type, payload, target];
  if (input.noResolve) parts.push("no-resolve");
  for (const extra of input.extraParams ?? []) {
    const trimmed = extra.trim();
    if (trimmed && trimmed.toLowerCase() !== "no-resolve") parts.push(trimmed);
  }
  return parts.join(",");
}

export function parseConfigSummary(
  raw: string,
  configPath?: string,
  extraRedactions?: ReadonlyMap<string, string>,
): ParsedConfigSummary {
  const lineCounter = new LineCounter();
  const doc = parseDocument(raw, { merge: true, prettyErrors: false, lineCounter });
  if (doc.errors.length > 0) {
    throw new Error(
      `config.yaml 解析失败：${formatSafeYamlParseError(doc.errors[0], lineCounter)}`,
    );
  }
  if (!isMap(doc.contents)) {
    throw new Error("config.yaml 根节点必须是 YAML 映射（不能是空文件、纯文本或数组）。");
  }
  const rawData = asRecord(doc.toJS());

  // Extract internal server-only controller credentials & raw topology before redacting the projection.
  const hasExplicitExternalController = Object.prototype.hasOwnProperty.call(
    rawData,
    "external-controller",
  );
  const externalController = asString(rawData["external-controller"], "127.0.0.1:9090");
  const secret = asString(rawData["secret"], "");
  const rawProvidersMap = asRecord(rawData["proxy-providers"]);
  const rawRuleProvidersMap = asRecord(rawData["rule-providers"]);
  const rawProviderAstEntries = collectResolvedMapEntries(doc, "proxy-providers");
  const rawRuleProviderAstEntries = collectResolvedMapEntries(doc, "rule-providers");
  const rawProxiesList = Array.isArray(rawData["proxies"]) ? rawData["proxies"] : [];
  const rawListenersList = Array.isArray(rawData["listeners"]) ? rawData["listeners"] : [];
  const rawGroupsList = Array.isArray(rawData["proxy-groups"]) ? rawData["proxy-groups"] : [];
  const rawRulesList = (Array.isArray(rawData["rules"]) ? rawData["rules"] : [])
    .map((entry) => asString(entry))
    .filter((line) => line.trim().length > 0);

  // R13-M1 & R14-M1: Capture raw structural anchor/alias/merge protection (including aliased section
  // keys like `*k :` for `proxy-groups`) before redacting the AST so summary agrees with mutators.
  const rawReferencedAnchors = collectReferencedAnchors(doc.contents);
  const rawGroupsPair = (() => {
    for (const pair of (doc.contents as YAMLMap).items) {
      if (isMergeKeyNode(pair.key)) continue;
      const keyInfo = resolveKeyLabel(doc, pair.key);
      if (keyInfo.known && keyInfo.text.toLowerCase() === "proxy-groups") {
        return pair;
      }
    }
    return undefined;
  })();
  const rawGroupsSectionNode = rawGroupsPair?.value;
  const rootHasMerge = (() => {
    try {
      assertNoMergeInheritance(doc.contents as YAMLMap, "root");
      return false;
    } catch {
      return true;
    }
  })();
  const groupsSectionProtected = (() => {
    if (rootHasMerge) return true;
    if (!rawGroupsPair) return false;
    if (isAlias(rawGroupsPair.key)) return true;
    try {
      assertNoSharedAnchors(rawGroupsPair.key, rawReferencedAnchors, "proxy-groups");
    } catch {
      return true;
    }
    if (rawGroupsSectionNode === undefined || rawGroupsSectionNode === null) return false;
    if (isAlias(rawGroupsSectionNode) || !isSeq(rawGroupsSectionNode)) return true;
    const anchor = (rawGroupsSectionNode as { anchor?: string }).anchor;
    if (anchor && rawReferencedAnchors.has(anchor)) return true;
    return false;
  })();
  const rawGroupsSeqForProtection = isSeq(rawGroupsSectionNode)
    ? rawGroupsSectionNode
    : null;
  const rawGroupStructurallyProtected: boolean[] = rawGroupsList
    .map((entry, rawIdx) => ({
      hasName: Boolean(asString(asRecord(entry)["name"])),
      item: rawGroupsSeqForProtection?.items[rawIdx],
    }))
    .filter(({ hasName }) => hasName)
    .map(({ item }) => {
      if (groupsSectionProtected || !isMap(item)) return true;
      try {
        assertNoSharedAnchors(item, rawReferencedAnchors, "proxy-group");
        return false;
      } catch {
        return true;
      }
    });

  // R6-H2 & R11-H2: Project client-visible summary fields from the redacted AST (including literal
  // reference positions) so anchored or literal sensitive identities cannot leak through defaults.
  const redactedValues = applyTwoPassRedaction(doc, extraRedactions);
  const data = asRecord(doc.toJS());

  const externalControllerRedacted =
    hasExplicitExternalController &&
    (asString(data["external-controller"], "") !== externalController ||
      redactedValues.has(externalController));

  const nodeToPlainRecord = (node: unknown): Record<string, unknown> => {
    let cur = node;
    const guard = new WeakSet<object>();
    while (cur && typeof cur === "object" && isAlias(cur)) {
      if (guard.has(cur)) return {};
      guard.add(cur);
      cur = cur.resolve(doc);
    }
    if (cur && typeof cur === "object" && "toJS" in cur && typeof (cur as { toJS?: unknown }).toJS === "function") {
      return asRecord((cur as { toJS: (d: Document.Parsed) => unknown }).toJS(doc));
    }
    return asRecord(cur);
  };

  // R10-M1: Project each provider entry from its pre-redaction identity + AST node so distinct
  // providers whose keys mask to the same placeholder never collapse in doc.toJS().
  const rawTopologyProviders: RawChainTopology["providers"] = [];
  const providers: Omit<ProxyProviderView, "live">[] = rawProviderAstEntries.map(
    ({ rawName, valueNode }) => {
      const obj = nodeToPlainRecord(valueNode);
      const rawObj = asRecord(rawProvidersMap[rawName]);
      const safeDisplayName = sanitizeTextWithRedactions(rawName, redactedValues);
      const nameMasked = safeDisplayName !== rawName || redactedValues.has(rawName);
      rawTopologyProviders.push({
        rawName,
        displayName: safeDisplayName,
        masked: nameMasked,
      });
      const header = asRecord(obj["header"]);
      const uaEntry = Object.entries(header).find(([k]) => k.toLowerCase() === "user-agent");
      const uaRaw = uaEntry?.[1];
      const userAgent = Array.isArray(uaRaw) ? asString(uaRaw[0], "") : asString(uaRaw, "");
      const hc = asRecord(obj["health-check"]);
      const url = asString(obj["url"], "");
      const rawUrl = asString(rawObj["url"], "");
      const hcUrl = asString(hc["url"], "");

      return {
        name: safeDisplayName,
        masked: nameMasked,
        type: asString(obj["type"], "http"),
        urlMasked: maskUrl(url),
        hasUrl: Boolean(rawUrl.trim()),
        path: asString(obj["path"], ""),
        interval: asNumberOrNull(obj["interval"]),
        filter: asString(obj["filter"], ""),
        excludeFilter: asString(obj["exclude-filter"], ""),
        userAgent,
        healthCheck: {
          enable: hc["enable"] === true,
          url: hcUrl ? maskUrl(hcUrl) : "",
          interval: asNumberOrNull(hc["interval"]),
          timeout: asNumberOrNull(hc["timeout"]),
          lazy: asBooleanOrNull(hc["lazy"]),
          expectedStatus: hc["expected-status"] != null ? String(hc["expected-status"]) : "",
        },
      };
    },
  );

  const proxiesArr = Array.isArray(data["proxies"]) ? data["proxies"] : [];
  const rawTopologyProxies: RawChainTopology["proxies"] = [];
  const proxies: Omit<StaticProxyView, "live">[] = proxiesArr
    .map((entry, rawIdx) => ({
      obj: asRecord(entry),
      rawObj: asRecord(rawProxiesList[rawIdx]),
    }))
    .filter(({ obj, rawObj }) => Boolean(asString(rawObj["name"]) || asString(obj["name"])))
    .map(({ obj, rawObj }, index) => {
      const rawName = asString(rawObj["name"]) || asString(obj["name"]);
      const name = asString(obj["name"]);
      const nameMasked = name !== rawName || redactedValues.has(rawName);
      const displayName = name || sanitizeTextWithRedactions(rawName, redactedValues);
      const type = asString(obj["type"], "socks5");
      rawTopologyProxies.push({
        index,
        rawName,
        displayName,
        masked: nameMasked,
        type,
        server: asString(obj["server"], ""),
        port: asNumberOrNull(obj["port"]),
        dialerProxy: asString(rawObj["dialer-proxy"], ""),
      });
      return {
        name: displayName,
        masked: nameMasked,
        type,
        editable:
          EDITABLE_PROXY_TYPES.has(type.toLowerCase()) &&
          !nameMasked &&
          rawName === rawName.trim() &&
          !rawName.includes(","),
        server: asString(obj["server"], ""),
        port: asNumberOrNull(obj["port"]),
        username: asString(obj["username"], ""),
        hasPassword: Boolean(asString(rawObj["password"], "")),
        dialerProxy: asString(obj["dialer-proxy"], ""),
        tls: asBooleanOrNull(obj["tls"]),
        udp: asBooleanOrNull(obj["udp"]),
        skipCertVerify: asBooleanOrNull(obj["skip-cert-verify"]),
        extraKeys: Object.keys(obj).filter((key) => !KNOWN_PROXY_KEYS.has(key)),
      };
    });

  const listenersArr = Array.isArray(data["listeners"]) ? data["listeners"] : [];
  const rawTopologyListeners: RawChainTopology["listeners"] = [];
  const listeners: ListenerView[] = listenersArr
    .map((entry, rawIdx) => ({
      obj: asRecord(entry),
      rawObj: asRecord(rawListenersList[rawIdx]),
    }))
    .filter(({ obj, rawObj }) => Boolean(asString(rawObj["name"]) || asString(obj["name"])))
    .map(({ obj, rawObj }, index) => {
      const rawName = asString(rawObj["name"]) || asString(obj["name"]);
      const name = asString(obj["name"]);
      const nameMasked = name !== rawName || redactedValues.has(rawName);
      const displayName = name || sanitizeTextWithRedactions(rawName, redactedValues);
      const type = asString(obj["type"], "mixed");
      const listen = asString(obj["listen"], "127.0.0.1");
      const clientListen = asString(obj["x-client-listen"], "").trim();
      const tlsEnabled = Boolean(
        asString(rawObj["certificate"], "").trim() && asString(rawObj["private-key"], "").trim(),
      );
      const tlsClientAuth =
        tlsEnabled &&
        Boolean(
          asString(rawObj["client-auth-cert"], "").trim() ||
            asString(rawObj["client-auth-type"], "").toLowerCase().includes("require"),
        );
      rawTopologyListeners.push({
        index,
        rawName,
        displayName,
        masked: nameMasked,
        type,
        listen,
        clientListen,
        tlsEnabled,
        tlsClientAuth,
        port: asNumberOrNull(obj["port"]) ?? 0,
        proxy: asString(rawObj["proxy"], ""),
      });
      return {
        name: displayName,
        masked: nameMasked,
        type,
        editable:
          EDITABLE_LISTENER_TYPES.has(type.toLowerCase()) &&
          !nameMasked &&
          rawName === rawName.trim() &&
          !rawName.includes(","),
        listen,
        ...(clientListen ? { clientListen } : {}),
        ...(tlsEnabled ? { tlsEnabled } : {}),
        ...(tlsClientAuth ? { tlsClientAuth } : {}),
        port: asNumberOrNull(obj["port"]) ?? 0,
        proxy: asString(obj["proxy"], ""),
        rule: asString(obj["rule"], ""),
        udp: asBooleanOrNull(obj["udp"]),
      };
    });

  const groupsArr = Array.isArray(data["proxy-groups"]) ? data["proxy-groups"] : [];
  const rawTopologyGroups: RawChainTopology["groups"] = [];
  const baseGroups: Omit<ProxyGroupView, "live">[] = groupsArr
    .map((entry, rawIdx) => ({
      obj: asRecord(entry),
      rawObj: asRecord(rawGroupsList[rawIdx]),
    }))
    .filter(({ obj, rawObj }) => Boolean(asString(rawObj["name"]) || asString(obj["name"])))
    .map(({ obj, rawObj }, index) => {
      const rawName = asString(rawObj["name"]) || asString(obj["name"]);
      const name = asString(obj["name"]);
      const nameMasked = name !== rawName || redactedValues.has(rawName);
      const displayName = name || sanitizeTextWithRedactions(rawName, redactedValues);
      const type = asString(obj["type"], "select");
      const groupUrl = asString(obj["url"], "");
      const use = asStringArray(obj["use"]);
      const groupProxies = asStringArray(obj["proxies"]);
      const rawUse = asStringArray(rawObj["use"]);
      const rawGroupProxies = asStringArray(rawObj["proxies"]);
      rawTopologyGroups.push({
        index,
        rawName,
        displayName,
        masked: nameMasked,
        type,
        use: rawUse,
        proxies: rawGroupProxies,
      });
      return {
        name: displayName,
        masked: nameMasked,
        type,
        editable:
          EDITABLE_GROUP_TYPES.has(type.toLowerCase()) &&
          !nameMasked &&
          rawName === rawName.trim() &&
          !rawName.includes(","),
        use,
        proxies: groupProxies,
        filter: asString(obj["filter"], ""),
        excludeFilter: asString(obj["exclude-filter"], ""),
        url: groupUrl ? maskUrl(groupUrl) : "",
        interval: asNumberOrNull(obj["interval"]),
        timeout: asNumberOrNull(obj["timeout"]),
        tolerance: asNumberOrNull(obj["tolerance"]),
        lazy: asBooleanOrNull(obj["lazy"]),
        hidden: asBooleanOrNull(obj["hidden"]),
      };
    });

  // R12-H4, R14-H1 & R14-H2: Compute authoritative protected-use flags and unambiguous auto-sync
  // companion eligibility from unredacted topology + sub-rules + provider routing references.
  const allRawProviderNames = rawTopologyProviders.map((p) => p.rawName);
  const groupHasProtectedUseFlags = rawTopologyGroups.map((rawGroup) =>
    rawGroup.use.some((ref) => isProtectedProviderRef(ref, allRawProviderNames, redactedValues)),
  );
  const groups: Omit<ProxyGroupView, "live">[] = baseGroups.map((group, idx) => {
    const hasProtectedUse = groupHasProtectedUseFlags[idx] === true;
    if (group.type.toLowerCase() !== "select") {
      return {
        ...group,
        hasProtectedUse,
        autoSyncTargetIndex: null,
        autoSyncBlockedReason: null,
      };
    }
    const rawGroup = rawTopologyGroups[idx];
    const autoChildIndices: number[] = [];
    const seenChildIndices = new Set<number>();
    for (const memberName of rawGroup.proxies) {
      for (let j = 0; j < rawTopologyGroups.length; j += 1) {
        const candidate = rawTopologyGroups[j];
        const candType = candidate.type.toLowerCase();
        if (
          candidate.rawName === memberName &&
          (candType === "url-test" || candType === "fallback") &&
          !seenChildIndices.has(j)
        ) {
          seenChildIndices.add(j);
          autoChildIndices.push(j);
        }
      }
    }
    if (autoChildIndices.length === 0) {
      return {
        ...group,
        hasProtectedUse,
        autoSyncTargetIndex: null,
        autoSyncBlockedReason: null,
      };
    }
    if (autoChildIndices.length > 1) {
      return {
        ...group,
        hasProtectedUse,
        autoSyncTargetIndex: null,
        autoSyncBlockedReason: "multiple",
      };
    }
    const childIdx = autoChildIndices[0];
    const child = baseGroups[childIdx];
    const rawChild = rawTopologyGroups[childIdx];
    if (
      !child.editable ||
      child.masked ||
      rawGroupStructurallyProtected[childIdx] === true ||
      groupHasProtectedUseFlags[childIdx] === true ||
      rawChild.rawName !== rawChild.rawName.trim() ||
      rawChild.rawName.includes(",")
    ) {
      return {
        ...group,
        hasProtectedUse,
        autoSyncTargetIndex: null,
        autoSyncBlockedReason: "protected",
      };
    }
    if (isGroupSharedOutsideParent(rawData, rawGroup.rawName, rawChild.rawName)) {
      return {
        ...group,
        hasProtectedUse,
        autoSyncTargetIndex: null,
        autoSyncBlockedReason: "shared",
      };
    }
    return {
      ...group,
      hasProtectedUse,
      autoSyncTargetIndex: childIdx,
      autoSyncBlockedReason: null,
    };
  });

  // R10-H3, R11-H1 & R19-H4: Project canonical Pass-3 redacted rules directly without re-running
  // secondary redaction passes that could diverge from `mutateRules()` on placeholder collisions.
  const rulesArr = (Array.isArray(data["rules"]) ? data["rules"] : [])
    .map((entry) => asString(entry))
    .filter((line) => line.trim().length > 0);
  const rules = rawRulesList.map((rawRule, idx) => {
    const displayRule =
      rulesArr[idx] !== undefined
        ? rulesArr[idx]
        : redactRuleStringByEntities(rawRule, redactedValues).text;
    const parsed = parseRuleString(displayRule, idx);
    if (displayRule !== rawRule) {
      return { ...parsed, editable: false };
    }
    return parsed;
  });

  // R10-M1: Preserve rule-provider identities independently before redacted map keys can collapse.
  const rawTopologyRuleProviders: RawChainTopology["ruleProviders"] = [];
  const ruleProviders: Omit<RuleProviderView, "liveCount" | "liveUpdatedAt">[] =
    rawRuleProviderAstEntries.map(({ rawName, valueNode }) => {
      const obj = nodeToPlainRecord(valueNode);
      const rawObj = asRecord(rawRuleProvidersMap[rawName]);
      const safeDisplayName = sanitizeTextWithRedactions(rawName, redactedValues);
      const nameMasked = safeDisplayName !== rawName || redactedValues.has(rawName);
      rawTopologyRuleProviders.push({
        rawName,
        displayName: safeDisplayName,
        masked: nameMasked,
      });
      const url = asString(obj["url"], "");
      const rawUrl = asString(rawObj["url"], "");
      return {
        name: safeDisplayName,
        masked: nameMasked,
        type: asString(obj["type"], "http"),
        behavior: asString(obj["behavior"], "classical"),
        format: asString(obj["format"], "yaml"),
        urlMasked: maskUrl(url),
        hasUrl: Boolean(rawUrl.trim()),
        path: asString(obj["path"], ""),
        interval: asNumberOrNull(obj["interval"]),
      };
    });

  const targetSet = new Set<string>(["DIRECT", "REJECT"]);
  for (const group of groups) {
    if (!group.masked && group.name === group.name.trim() && !group.name.includes(",")) {
      targetSet.add(group.name);
    }
  }
  for (const proxy of proxies) {
    if (!proxy.masked && proxy.name === proxy.name.trim() && !proxy.name.includes(",")) {
      targetSet.add(proxy.name);
    }
  }

  return {
    revision: computeRevision(raw, configPath),
    externalController,
    externalControllerRedacted,
    secret,
    redactedValues,
    rawTopology: {
      providers: rawTopologyProviders,
      ruleProviders: rawTopologyRuleProviders,
      proxies: rawTopologyProxies,
      listeners: rawTopologyListeners,
      groups: rawTopologyGroups,
    },
    general: {
      mode: asString(data["mode"], "rule"),
      mixedPort: asNumberOrNull(data["mixed-port"]),
      allowLan: asBooleanOrNull(data["allow-lan"]),
      bindAddress: asString(data["bind-address"], ""),
      externalController: asString(data["external-controller"], "127.0.0.1:9090"),
      logLevel: asString(data["log-level"], "info"),
      ipv6: asBooleanOrNull(data["ipv6"]),
      unifiedDelay: asBooleanOrNull(data["unified-delay"]),
      tcpConcurrent: asBooleanOrNull(data["tcp-concurrent"]),
    },
    providers,
    proxies,
    listeners,
    groups,
    rules,
    ruleProviders,
    availableTargets: [...targetSet],
  };
}

export function extractSecret(
  raw: string,
  kind: "proxy-provider" | "rule-provider" | "proxy" | "raw-yaml",
  name?: string,
): { value: string; username?: string } {
  if (kind === "raw-yaml") {
    return { value: raw };
  }
  const lineCounter = new LineCounter();
  const doc = parseDocument(raw, { merge: true, prettyErrors: false, lineCounter });
  if (doc.errors.length > 0) {
    throw new Error(
      `config.yaml 解析失败：${formatSafeYamlParseError(doc.errors[0], lineCounter)}`,
    );
  }
  const data = asRecord(doc.toJS());
  if (!name) throw new Error("需要指定目标名称。");

  if (kind === "proxy-provider") {
    const entry = asRecord(asRecord(data["proxy-providers"])[name]);
    return { value: asString(entry["url"], "") };
  }
  if (kind === "rule-provider") {
    const entry = asRecord(asRecord(data["rule-providers"])[name]);
    return { value: asString(entry["url"], "") };
  }
  const proxies = Array.isArray(data["proxies"]) ? data["proxies"] : [];
  const found = proxies
    .map((item) => asRecord(item))
    .find((item) => asString(item["name"]) === name);
  if (!found) throw new Error(`未找到静态节点：${name}`);
  return {
    value: asString(found["password"], ""),
    username: asString(found["username"], ""),
  };
}

const SECRET_FIELD_KEYS = new Set([
  "secret",
  "password",
  "uuid",
  "private-key",
  "privatekey",
  "auth-str",
  "psk",
  "token",
  "tfo-key",
  "client-fingerprint-secret",
]);

const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
  "api-key",
  "x-auth-token",
]);

function resolveKeyLabel(
  doc: Document.Parsed,
  keyNode: unknown,
): { known: boolean; text: string } {
  if (isScalar(keyNode)) {
    return { known: true, text: String(keyNode.value ?? "") };
  }
  if (isAlias(keyNode)) {
    const resolved = keyNode.resolve(doc);
    if (isScalar(resolved)) {
      return { known: true, text: String(resolved.value ?? "") };
    }
    return { known: false, text: "" };
  }
  return { known: false, text: "" };
}
function maskColonCredential(value: string): string {
  const idx = value.indexOf(":");
  if (idx > 0) return `${value.slice(0, idx)}:••••`;
  return "••••";
}

type RedactMode = "secret" | "url" | "colon";

const REDACT_PRIORITY: Record<RedactMode, number> = {
  url: 1,
  colon: 2,
  secret: 3,
};

interface RedactionPlan {
  scalars: Map<Scalar, RedactMode>;
  urlScalars: Set<Scalar>;
  replacements: Array<() => void>;
}

function scheduleScalarRedaction(plan: RedactionPlan, node: Scalar, mode: RedactMode): void {
  if (node.value == null || String(node.value) === "") return;
  if (mode === "url") plan.urlScalars.add(node);
  const existing = plan.scalars.get(node);
  if (!existing || REDACT_PRIORITY[mode] > REDACT_PRIORITY[existing]) {
    plan.scalars.set(node, mode);
  }
}

function collectSensitiveLeaf(
  doc: Document.Parsed,
  node: unknown,
  mode: RedactMode,
  onFailClosedReplace: (replacement: ParsedNode) => void,
  visited: WeakMap<object, Set<string>>,
  plan: RedactionPlan,
): void {
  if (!node || typeof node !== "object") return;
  if (isAlias(node)) {
    const target = node.resolve(doc);
    if (!target) {
      plan.replacements.push(() => {
        onFailClosedReplace(doc.createNode("••••••••") as ParsedNode);
      });
      return;
    }
    collectSensitiveLeaf(doc, target, mode, onFailClosedReplace, visited, plan);
    return;
  }

  const leafKey = `__leaf__|${mode}`;
  let seen = visited.get(node);
  if (!seen) {
    seen = new Set<string>();
    visited.set(node, seen);
  }
  if (seen.has(leafKey)) return;
  seen.add(leafKey);

  if (isScalar(node)) {
    scheduleScalarRedaction(plan, node, mode);
    return;
  }

  if (isSeq(node)) {
    for (let i = 0; i < node.items.length; i += 1) {
      const idx = i;
      collectSensitiveLeaf(
        doc,
        node.items[idx],
        mode,
        (rep) => {
          node.items[idx] = rep;
        },
        visited,
        plan,
      );
    }
    return;
  }

  if (isMap(node)) {
    for (const pair of node.items) {
      collectSensitiveLeaf(
        doc,
        pair.value,
        mode,
        (rep) => {
          pair.value = rep;
        },
        visited,
        plan,
      );
    }
  }
}

interface ContainerContexts {
  identifierContainers: WeakSet<object>;
  providerContainers: WeakSet<object>;
  groupContainers: WeakSet<object>;
  rootMaps: Set<object>;
}

/**
 * Pre-pass (R8-M1 & R9-H1): inspect ONLY top-level config keys (and root `<<` merge targets)
 * to identify `proxy-providers`, `rule-providers`, `sub-rules`, and `proxy-groups` containers across aliases.
 * Never descends into individual provider entries, so a provider literally named `proxy-providers`,
 * `rule-providers`, or `sub-rules` is still classified as a provider entry whose `url` is masked.
 */
function collectContainerContexts(doc: Document.Parsed): ContainerContexts {
  const identifierContainers = new WeakSet<object>();
  const providerContainers = new WeakSet<object>();
  const groupContainers = new WeakSet<object>();
  const rootMaps = new Set<object>();

  const unwrapAlias = (node: unknown): unknown => {
    let cur = node;
    const guard = new WeakSet<object>();
    while (cur && typeof cur === "object" && isAlias(cur)) {
      if (guard.has(cur)) return null;
      guard.add(cur);
      cur = cur.resolve(doc);
    }
    return cur;
  };

  const registerContainerAndMerges = (
    container: unknown,
    isProvContainer: boolean,
    seen: WeakSet<object>,
  ): void => {
    const resolved = unwrapAlias(container);
    if (!resolved || typeof resolved !== "object" || !isMap(resolved) || seen.has(resolved)) {
      return;
    }
    seen.add(resolved);
    identifierContainers.add(resolved);
    if (isProvContainer) providerContainers.add(resolved);
    for (const pair of resolved.items) {
      if (!isMergeKeyNode(pair.key)) continue;
      const mergeVal = unwrapAlias(pair.value);
      if (isSeq(mergeVal)) {
        for (const item of mergeVal.items) {
          registerContainerAndMerges(item, isProvContainer, seen);
        }
      } else {
        registerContainerAndMerges(mergeVal, isProvContainer, seen);
      }
    }
  };

  const inspectRootMap = (node: unknown, seenRoots: WeakSet<object>): void => {
    const resolved = unwrapAlias(node);
    if (!resolved || typeof resolved !== "object" || !isMap(resolved) || seenRoots.has(resolved)) {
      return;
    }
    seenRoots.add(resolved);
    rootMaps.add(resolved);
    for (const pair of resolved.items) {
      if (isMergeKeyNode(pair.key)) {
        const mergeVal = unwrapAlias(pair.value);
        if (isSeq(mergeVal)) {
          for (const item of mergeVal.items) inspectRootMap(item, seenRoots);
        } else {
          inspectRootMap(mergeVal, seenRoots);
        }
        continue;
      }
      const keyInfo = resolveKeyLabel(doc, pair.key);
      if (!keyInfo.known) continue;
      const keyLower = keyInfo.text.toLowerCase();
      const isProvContainer = keyLower === "proxy-providers" || keyLower === "rule-providers";
      if (isProvContainer || keyLower === "sub-rules") {
        registerContainerAndMerges(pair.value, isProvContainer, new WeakSet());
      } else if (keyLower === "proxy-groups") {
        const grpVal = unwrapAlias(pair.value);
        if (grpVal && typeof grpVal === "object") {
          groupContainers.add(grpVal);
        }
      }
    }
  };

  if (doc.contents) inspectRootMap(doc.contents, new WeakSet());
  return { identifierContainers, providerContainers, groupContainers, rootMaps };
}

function collectRedactionsRecursively(
  doc: Document.Parsed,
  node: unknown,
  parentKey: string,
  inProviderContext: boolean,
  inUrlContext: boolean,
  inHeadersContext: boolean,
  isIdentifierMap: boolean,
  visited: WeakMap<object, Set<string>>,
  plan: RedactionPlan,
  containers: ContainerContexts,
): void {
  if (!node || typeof node !== "object") return;
  if (isAlias(node)) {
    const target = node.resolve(doc);
    if (target) {
      collectRedactionsRecursively(
        doc,
        target,
        parentKey,
        inProviderContext,
        inUrlContext,
        inHeadersContext,
        isIdentifierMap,
        visited,
        plan,
        containers,
      );
    }
    return;
  }
  const effectiveIsIdentifierMap = isIdentifierMap || containers.identifierContainers.has(node);
  const effectiveInProviderCtx = inProviderContext || containers.providerContainers.has(node);
  const effectiveInUrlCtx =
    inUrlContext || effectiveInProviderCtx || containers.groupContainers.has(node);

  const lowerParent = parentKey.toLowerCase();
  const contextKey = `${lowerParent}|${effectiveInProviderCtx ? 1 : 0}|${effectiveInUrlCtx ? 1 : 0}|${inHeadersContext ? 1 : 0}|${effectiveIsIdentifierMap ? 1 : 0}`;
  let seenContexts = visited.get(node);
  if (!seenContexts) {
    seenContexts = new Set<string>();
    visited.set(node, seenContexts);
  }
  if (seenContexts.has(contextKey)) return;
  seenContexts.add(contextKey);

  if (isSeq(node)) {
    for (let i = 0; i < node.items.length; i += 1) {
      const idx = i;
      const item = node.items[idx];
      if (lowerParent === "authentication" || lowerParent === "users") {
        if (isScalar(item) || isAlias(item)) {
          collectSensitiveLeaf(
            doc,
            item,
            "colon",
            (rep) => {
              node.items[idx] = rep;
            },
            visited,
            plan,
          );
          continue;
        }
      }
      if (
        lowerParent === "payload" &&
        effectiveInProviderCtx &&
        (isScalar(item) || isAlias(item))
      ) {
        collectSensitiveLeaf(
          doc,
          item,
          "secret",
          (rep) => {
            node.items[idx] = rep;
          },
          visited,
          plan,
        );
        continue;
      }
      if (
        inHeadersContext &&
        SENSITIVE_HEADER_KEYS.has(lowerParent) &&
        (isScalar(item) || isAlias(item))
      ) {
        collectSensitiveLeaf(
          doc,
          item,
          "secret",
          (rep) => {
            node.items[idx] = rep;
          },
          visited,
          plan,
        );
        continue;
      }
      collectRedactionsRecursively(
        doc,
        item,
        parentKey,
        effectiveInProviderCtx,
        effectiveInUrlCtx,
        inHeadersContext,
        false,
        visited,
        plan,
        containers,
      );
    }
    return;
  }

  if (!isMap(node)) return;

  // R7-H2 & R8-M1: Provider / rule-provider / sub-rules containers map user-defined identifier names
  // (e.g. a subscription named `token`, including through shared aliases) to entry values.
  if (effectiveIsIdentifierMap) {
    for (const pair of node.items) {
      const keyInfo = resolveKeyLabel(doc, pair.key);
      if (!keyInfo.known) {
        collectRedactionsRecursively(
          doc,
          pair.key,
          "",
          effectiveInProviderCtx,
          effectiveInUrlCtx,
          inHeadersContext,
          false,
          visited,
          plan,
          containers,
        );
        collectSensitiveLeaf(
          doc,
          pair.value,
          "secret",
          (rep) => {
            pair.value = rep;
          },
          visited,
          plan,
        );
        continue;
      }
      collectRedactionsRecursively(
        doc,
        pair.value,
        keyInfo.text,
        effectiveInProviderCtx,
        effectiveInUrlCtx,
        false,
        false,
        visited,
        plan,
        containers,
      );
    }
    return;
  }

  const isProviderMap =
    effectiveInProviderCtx ||
    (node.has("url") &&
      (node.has("path") || node.has("interval") || node.has("behavior") || node.has("header")));
  // R7-H3: Group maps (even `select` groups without `interval`) and `health-check` maps carry URLs.
  const isUrlBearingMap =
    effectiveInUrlCtx ||
    isProviderMap ||
    lowerParent === "health-check" ||
    (node.has("url") && (node.has("proxies") || node.has("use") || node.has("enable")));

  for (const pair of node.items) {
    const keyInfo = resolveKeyLabel(doc, pair.key);
    if (!keyInfo.known) {
      // Fail closed when a mapping key cannot be classified (e.g., unresolved/non-scalar alias key).
      collectRedactionsRecursively(
        doc,
        pair.key,
        "",
        effectiveInProviderCtx,
        effectiveInUrlCtx,
        inHeadersContext,
        false,
        visited,
        plan,
        containers,
      );
      collectSensitiveLeaf(
        doc,
        pair.value,
        "secret",
        (rep) => {
          pair.value = rep;
        },
        visited,
        plan,
      );
      continue;
    }
    const keyStr = keyInfo.text;
    const keyLower = keyStr.toLowerCase();
    const val = pair.value;

    if (SECRET_FIELD_KEYS.has(keyLower)) {
      collectSensitiveLeaf(
        doc,
        val,
        "secret",
        (rep) => {
          pair.value = rep;
        },
        visited,
        plan,
      );
      continue;
    }

    if (inHeadersContext && SENSITIVE_HEADER_KEYS.has(keyLower)) {
      collectSensitiveLeaf(
        doc,
        val,
        "secret",
        (rep) => {
          pair.value = rep;
        },
        visited,
        plan,
      );
      continue;
    }

    if (keyLower === "url" && isUrlBearingMap) {
      collectSensitiveLeaf(
        doc,
        val,
        "url",
        (rep) => {
          pair.value = rep;
        },
        visited,
        plan,
      );
      continue;
    }

    if (keyLower === "payload" && isProviderMap) {
      if (isScalar(val) || isAlias(val)) {
        collectSensitiveLeaf(
          doc,
          val,
          "secret",
          (rep) => {
            pair.value = rep;
          },
          visited,
          plan,
        );
      } else {
        collectRedactionsRecursively(
          doc,
          val,
          keyStr,
          true,
          true,
          false,
          false,
          visited,
          plan,
          containers,
        );
      }
      continue;
    }

    const isRootMap = containers.rootMaps.has(node);
    const childIsIdentifierMap =
      isRootMap &&
      (keyLower === "proxy-providers" ||
        keyLower === "rule-providers" ||
        keyLower === "sub-rules");
    const childProviderCtx =
      (isRootMap && (keyLower === "proxy-providers" || keyLower === "rule-providers")) ||
      isProviderMap;
    const childUrlCtx =
      childProviderCtx ||
      (isRootMap && keyLower === "proxy-groups") ||
      keyLower === "health-check" ||
      effectiveInUrlCtx;
    const childHeaderCtx = inHeadersContext || keyLower === "header" || keyLower === "headers";

    collectRedactionsRecursively(
      doc,
      val,
      keyStr,
      childProviderCtx,
      childUrlCtx,
      childHeaderCtx,
      childIsIdentifierMap,
      visited,
      plan,
      containers,
    );
  }
}

/**
 * Collect resolved entries from a top-level mapping section (`proxy-providers` / `rule-providers`)
 * before redacting AST keys so distinct entries whose keys mask identically never collapse.
 */
function collectResolvedMapEntries(
  doc: Document.Parsed,
  rootKey: string,
): Array<{ rawName: string; valueNode: unknown }> {
  const unwrap = (node: unknown): unknown => {
    let cur = node;
    const guard = new WeakSet<object>();
    while (cur && typeof cur === "object" && isAlias(cur)) {
      if (guard.has(cur)) return null;
      guard.add(cur);
      cur = cur.resolve(doc);
    }
    return cur;
  };
  const collectFromMap = (
    mapNode: unknown,
    seenMaps: WeakSet<object>,
    out: Map<string, unknown>,
  ): void => {
    const resolved = unwrap(mapNode);
    if (!resolved || typeof resolved !== "object" || !isMap(resolved) || seenMaps.has(resolved)) {
      return;
    }
    seenMaps.add(resolved);
    const mergeTargets: unknown[] = [];
    for (const pair of resolved.items) {
      if (isMergeKeyNode(pair.key)) {
        const mv = unwrap(pair.value);
        if (isSeq(mv)) {
          for (const item of mv.items) mergeTargets.push(item);
        } else if (mv) {
          mergeTargets.push(mv);
        }
        continue;
      }
      const keyInfo = resolveKeyLabel(doc, pair.key);
      if (keyInfo.known && !out.has(keyInfo.text)) {
        out.set(keyInfo.text, pair.value);
      }
    }
    for (const mt of mergeTargets) {
      collectFromMap(mt, seenMaps, out);
    }
  };

  const rootEntries = new Map<string, unknown>();
  if (doc.contents) collectFromMap(doc.contents, new WeakSet(), rootEntries);
  const sectionNode = rootEntries.get(rootKey);
  if (!sectionNode) return [];
  const sectionEntries = new Map<string, unknown>();
  collectFromMap(sectionNode, new WeakSet(), sectionEntries);
  return [...sectionEntries.entries()].map(([rawName, valueNode]) => ({ rawName, valueNode }));
}

/**
 * R19-H3, R19-M1 & R20-H1: Bounded-memory (O(L) Int32Array), order-independent interval-union
 * redaction over the untouched input string. Supports an optional `mergedPlaceholder` (default
 * `••••••••`; e.g. `https://••••` during early diagnostic URL masking so overlapping known URLs
 * preserve scheme recognition for Step 2 generic URL matching).
 */
function applyBoundedIntervalRedactions(
  text: string,
  redactedValues: ReadonlyMap<string, string>,
  opts: {
    includeSlashKeysUnder4?: boolean;
    skipPureBulletKeys?: boolean;
    mergedPlaceholder?: string;
    seedSpans?: (recordSpan: (start: number, end: number, replacement: string) => void) => void;
  } = {},
): string {
  const L = text.length;
  if (L === 0 || redactedValues.size === 0) return text;

  const fallbackMask = opts.mergedPlaceholder ?? "••••••••";
  const maxEnd = new Int32Array(L);
  const exactRep = new Map<number, string>();
  let anyRecorded = false;

  const recordSpan = (start: number, end: number, replacement: string): void => {
    if (start < 0 || end <= start || start >= L) return;
    const clampedEnd = end > L ? L : end;
    anyRecorded = true;
    const prevEnd = maxEnd[start];
    if (clampedEnd > prevEnd) {
      maxEnd[start] = clampedEnd;
      if (prevEnd > 0 || replacement === fallbackMask) {
        exactRep.delete(start);
      } else {
        exactRep.set(start, replacement);
      }
    } else if (clampedEnd === prevEnd) {
      const prevRep = exactRep.get(start) ?? fallbackMask;
      if (prevRep !== replacement) {
        exactRep.delete(start);
      }
    } else if (exactRep.has(start)) {
      exactRep.delete(start);
    }
  };

  if (opts.seedSpans) {
    opts.seedSpans(recordSpan);
  }

  // Process longer keys first so full-mask horizon skipping avoids redundant scanning on dense matches.
  const entries = [...redactedValues.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [key, masked] of entries) {
    if (!key) continue;
    if (opts.skipPureBulletKeys && /^•+$/.test(key)) continue;
    const kLen = key.length;
    if (kLen > L) continue;
    if (kLen < 4 && !(opts.includeSlashKeysUnder4 && (key.includes("/") || key.includes("\\")))) {
      continue;
    }

    if (masked === fallbackMask) {
      let fullMaskHorizon = 0;
      let scanCursor = 0;
      let pos = 0;
      while (pos <= L - kLen) {
        while (scanCursor <= pos || scanCursor < fullMaskHorizon) {
          const me = maxEnd[scanCursor];
          if (me > fullMaskHorizon && (scanCursor < fullMaskHorizon || !exactRep.has(scanCursor))) {
            fullMaskHorizon = me;
          }
          scanCursor += 1;
        }
        if (fullMaskHorizon >= pos + kLen) {
          pos = fullMaskHorizon - kLen + 1;
          continue;
        }
        const idx = text.indexOf(key, pos);
        if (idx === -1) break;
        while (scanCursor <= idx || scanCursor < fullMaskHorizon) {
          const me = maxEnd[scanCursor];
          if (me > fullMaskHorizon && (scanCursor < fullMaskHorizon || !exactRep.has(scanCursor))) {
            fullMaskHorizon = me;
          }
          scanCursor += 1;
        }
        const end = idx + kLen;
        if (fullMaskHorizon < end) {
          recordSpan(idx, end, masked);
          if (end > fullMaskHorizon && !exactRep.has(idx)) {
            fullMaskHorizon = end;
          }
        }
        pos = idx + 1;
      }
    } else {
      let pos = 0;
      while (pos <= L - kLen) {
        const idx = text.indexOf(key, pos);
        if (idx === -1) break;
        recordSpan(idx, idx + kLen, masked);
        pos = idx + 1;
      }
    }
  }

  if (!anyRecorded) return text;

  let out = "";
  let cursor = 0;
  let i = 0;
  while (i < L) {
    const firstEnd = maxEnd[i];
    if (firstEnd <= i) {
      i += 1;
      continue;
    }
    const curStart = i;
    let curEnd = firstEnd;
    const curRep = exactRep.get(i) ?? fallbackMask;
    let mergedMultiple = false;
    let j = curStart + 1;
    while (j < curEnd) {
      const nextEnd = maxEnd[j];
      if (nextEnd > j) {
        if (nextEnd > curEnd) {
          curEnd = nextEnd;
          mergedMultiple = true;
        } else if (curRep !== fallbackMask) {
          mergedMultiple = true;
        }
      }
      j += 1;
    }
    if (curStart > cursor) out += text.slice(cursor, curStart);
    out += mergedMultiple ? fallbackMask : curRep;
    cursor = curEnd;
    i = curEnd;
  }
  if (cursor < L) out += text.slice(cursor);
  return out;
}

/**
 * R19-H4 & R20-H3: Deterministically reconcile a reconstructed string against non-bullet
 * credential keys (e.g. a password equal to `••••••••.yaml`) up to a bounded fixpoint.
 */
function reconcileReconstructedText(
  initial: string,
  redactedValues: ReadonlyMap<string, string>,
  includeSlashKeysUnder4 = false,
): string {
  let cur = initial;
  for (let round = 0; round < 4; round += 1) {
    if (!cur || /^•+$/.test(cur)) break;
    const exactPost = redactedValues.get(cur);
    if (exactPost !== undefined && exactPost !== cur) {
      cur = exactPost;
      continue;
    }
    const next = applyBoundedIntervalRedactions(cur, redactedValues, {
      includeSlashKeysUnder4,
      skipPureBulletKeys: true,
    });
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

export function sanitizeTextWithRedactions(
  value: string,
  redactedValues: ReadonlyMap<string, string>,
): string {
  if (!value || redactedValues.size === 0) return value;
  const exact = redactedValues.get(value);
  if (exact !== undefined) return exact;
  const out = applyBoundedIntervalRedactions(value, redactedValues);
  if (out === value) return out;
  return reconcileReconstructedText(out, redactedValues);
}

/**
 * Unconditional credential sanitization for controller diagnostics (R10-H2 & R11-M1), including
 * 1-2 char secrets regardless of delimiters or surrounding punctuation.
 */
export function sanitizeControllerDiagnostic(
  message: string,
  redactedValues: ReadonlyMap<string, string>,
  explicitSecrets: ReadonlyArray<string>,
): string {
  let out = sanitizeTextWithRedactions(message, redactedValues);
  const secrets = [...new Set(explicitSecrets.map((s) => s.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  for (const sec of secrets) {
    if (sec.length >= 3) {
      if (out.includes(sec)) {
        out = out.split(sec).join("••••••••");
      }
      continue;
    }
    // R11-M1: For 1-2 char secrets, never rely on boundary or punctuation heuristics.
    if (out.includes(sec)) {
      const colonIdx = out.indexOf("：");
      if (colonIdx !== -1) {
        const prefix = out.slice(0, colonIdx);
        if (!prefix.includes(sec)) {
          out = `${prefix}：（控制器响应详情已脱敏）`;
          continue;
        }
      }
      out = "Mihomo 控制器请求失败（响应详情已脱敏）";
    }
  }
  return out;
}

/**
 * R14-H1 & R14-H2: Authoritative check for whether a raw provider name inside a group's `use` list
 * is protected (masked, whitespace/comma-bearing, placeholder-bearing, or colliding with a redacted
 * provider label) and therefore cannot safely round-trip through structured UI `use` replacement.
 */
function isProtectedProviderRef(
  rawRef: string,
  allRawProviders: ReadonlyArray<string>,
  redactedValues: ReadonlyMap<string, string>,
): boolean {
  if (!rawRef) return false;
  if (rawRef !== rawRef.trim() || rawRef.includes(",") || rawRef.includes("••••")) {
    return true;
  }
  // R15-M1: Unresolved provider references cannot round-trip through selectable provider chips.
  if (!allRawProviders.includes(rawRef)) {
    return true;
  }
  if (
    redactedValues.has(rawRef) ||
    sanitizeTextWithRedactions(rawRef, redactedValues) !== rawRef
  ) {
    return true;
  }
  // Ambiguous collision: another distinct raw provider masks to this same display label.
  for (const prov of allRawProviders) {
    if (prov !== rawRef && sanitizeTextWithRedactions(prov, redactedValues) === rawRef) {
      return true;
    }
  }
  return false;
}

/**
 * R13-H3, R14-H3, R15-H2, R16-H2, R17-H2, R18-H2, R18-M1, R19-H4 & R19-M1: Sanitize provider and
 * rule-provider cache paths across every filename shape emitted by `generateSafeProviderPath()`.
 * Uses bounded O(L) interval-union coverage over the untouched original path and finalizes
 * placeholder collisions (e.g. a credential equal to `••••••••.yaml`) against `redactedValues`.
 */
export function sanitizeProviderPath(
  pathVal: string,
  redactedValues: ReadonlyMap<string, string>,
): string {
  if (!pathVal || redactedValues.size === 0) return pathVal;
  // R17-H2: Preserve exact whole-path redaction matches before decomposing segments/stems.
  const exactWhole = redactedValues.get(pathVal);
  if (exactWhole !== undefined) return exactWhole;

  const reconstructed = applyBoundedIntervalRedactions(pathVal, redactedValues, {
    includeSlashKeysUnder4: true,
    seedSpans: (recordSpan) => {
      let segStart = 0;
      for (let i = 0; i <= pathVal.length; i += 1) {
        const ch = i < pathVal.length ? pathVal[i] : "/";
        if (ch !== "/" && ch !== "\\") continue;
        const segEnd = i;
        if (segEnd > segStart) {
          const seg = pathVal.slice(segStart, segEnd);
          const exactSeg = redactedValues.get(seg);
          if (exactSeg !== undefined) {
            recordSpan(segStart, segEnd, exactSeg);
          } else {
            const dotIdx = seg.lastIndexOf(".");
            const stem = dotIdx > 0 ? seg.slice(0, dotIdx) : seg;
            const stemEnd = segStart + stem.length;
            const exactStem = redactedValues.get(stem);
            if (exactStem !== undefined) {
              recordSpan(segStart, stemEnd, exactStem);
            } else {
              const counterMatch = /^(.+)-(\d+)$/.exec(stem);
              const baseSlug = counterMatch ? counterMatch[1] : stem;
              const baseEnd = segStart + baseSlug.length;
              // R16-H2: Exact match on complete pre-counter stem takes precedence over prefix+hash split.
              const exactBase = counterMatch ? redactedValues.get(baseSlug) : undefined;
              if (exactBase !== undefined) {
                recordSpan(segStart, baseEnd, exactBase);
              } else {
                const hashMatch = /^(.+)-([0-9a-f]{8})$/i.exec(baseSlug);
                if (hashMatch) {
                  const prefix = hashMatch[1];
                  const hash = hashMatch[2];
                  const prefixMask = redactedValues.get(prefix);
                  if (prefixMask !== undefined) {
                    recordSpan(segStart, segStart + prefix.length, prefixMask);
                  }
                  const hashMask = redactedValues.get(hash);
                  if (hashMask !== undefined) {
                    recordSpan(segStart + prefix.length + 1, baseEnd, hashMask);
                  }
                }
              }
            }
          }
        }
        segStart = i + 1;
      }
    },
  });

  if (reconstructed === pathVal) return reconstructed;
  // R19-H4 & R20-H3: Reconcile reconstructed path against non-bullet credential keys (e.g. `••••••••.yaml`).
  return reconcileReconstructedText(reconstructed, redactedValues, true);
}

function isCompleteHttpUrlForEarlyMask(original: string, masked: string): boolean {
  const trimmed = original.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return false;
  if (!/^https?:\/\//i.test(masked) || /\s/.test(masked)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.host);
  } catch {
    return false;
  }
}

/**
 * R13-H4, R14-H4, R15-H1, R16-H1, R17-H1, R18-H1, R19-H1, R20-H1 & R20-M1: Sanitize subprocess
 * validator (`mihomo -t`) stdout/stderr by:
 * 1) aggregating URL provenance and strongest redaction mode by original text (independent of
 *    whether fields share a YAML anchor),
 * 2) early-masking complete known HTTP(S) URLs using `maskUrl()` and `mergedPlaceholder: "https://••••"`
 *    so overlapping known URLs never break Step 2 scheme recognition for extended query tokens,
 * 3) masking any remaining non-verbatim URLs with balanced-parenthesis boundary detection, and
 * 4) applying strongest credential redaction (upgrading promoted URL+secret values to `••••••••`)
 *    and unconditional short-secret sanitization.
 */
export function sanitizeDiagnosticsForYaml(
  message: string,
  yamlText: string,
  extraRedactions?: ReadonlyMap<string, string>,
  extraSecrets?: ReadonlyArray<string>,
): string {
  if (!message) return message;
  const redactionMap = new Map<string, string>(extraRedactions ?? []);
  const urlOnlyRedactions = new Map<string, string>();
  const explicitSecrets: string[] = [...(extraSecrets ?? [])];
  if (extraRedactions) {
    for (const key of extraRedactions.keys()) {
      if (key) explicitSecrets.push(key);
    }
  }
  try {
    const doc = parseDocument(yamlText, { merge: true, prettyErrors: false });
    if (doc.errors.length === 0 && doc.contents) {
      const plan = buildRedactionPlan(doc);
      // R20-M1: Aggregate URL provenance and strongest mode by original text rather than scalar identity.
      const byOriginal = new Map<
        string,
        { strongestMode: RedactMode; hasUrlProvenance: boolean }
      >();
      for (const [scalar, mode] of plan.scalars.entries()) {
        if (scalar.value == null || String(scalar.value) === "") continue;
        const original = String(scalar.value);
        const hasUrl = plan.urlScalars.has(scalar);
        const prev = byOriginal.get(original);
        if (!prev) {
          byOriginal.set(original, { strongestMode: mode, hasUrlProvenance: hasUrl });
        } else {
          if (REDACT_PRIORITY[mode] > REDACT_PRIORITY[prev.strongestMode]) {
            prev.strongestMode = mode;
          }
          if (hasUrl) prev.hasUrlProvenance = true;
        }
      }
      if (extraRedactions) {
        for (const [orig, mask] of extraRedactions.entries()) {
          const entry = byOriginal.get(orig);
          if (entry && mask === "••••••••") {
            entry.strongestMode = "secret";
          }
        }
      }

      for (const [original, info] of byOriginal.entries()) {
        const mode = info.strongestMode;
        const masked =
          mode === "url"
            ? maskUrl(original)
            : mode === "colon"
              ? maskColonCredential(original)
              : "••••••••";
        const urlSafeMask = info.hasUrlProvenance ? maskUrl(original) : "";
        const isCompleteKnownUrl =
          info.hasUrlProvenance && isCompleteHttpUrlForEarlyMask(original, urlSafeMask);

        if (masked !== original) {
          const existing = redactionMap.get(original);
          if (!existing || masked === "••••••••") {
            redactionMap.set(original, masked);
          }
        }
        if (isCompleteKnownUrl) {
          if (urlSafeMask !== original) {
            urlOnlyRedactions.set(original, urlSafeMask);
            const trimmed = original.trim();
            if (trimmed !== original && trimmed !== urlSafeMask) {
              urlOnlyRedactions.set(trimmed, urlSafeMask);
            }
          }
          if (mode !== "url") {
            if (urlSafeMask && urlSafeMask !== masked) {
              redactionMap.set(urlSafeMask, masked);
            }
            explicitSecrets.push(original);
          }
        } else if (masked !== original) {
          explicitSecrets.push(original);
        }
      }
    }
  } catch {
    // Keep extraRedactions/extraSecrets if candidate YAML cannot be parsed cleanly.
  }
  // 1) Replace complete known YAML URLs first while preserving `https://` scheme recognition even
  //    when multiple known URLs overlap (R20-H1), so Step 2 still masks extended query parameters.
  const knownUrlsMasked = applyBoundedIntervalRedactions(message, urlOnlyRedactions, {
    mergedPlaceholder: "https://••••",
  });
  // 2) Mask any remaining non-verbatim URLs before arbitrary credential substitution runs.
  const urlMasked = knownUrlsMasked.replace(/https?:\/\/[^\s"'<>\\]+/gi, (rawUrl) => {
    let core = rawUrl;
    let trail = "";
    while (core.length > 0) {
      const last = core[core.length - 1];
      if (last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?") {
        trail = `${last}${trail}`;
        core = core.slice(0, -1);
        continue;
      }
      if (last === ")") {
        const opens = (core.match(/\(/g) ?? []).length;
        const closes = (core.match(/\)/g) ?? []).length;
        if (closes > opens) {
          trail = `${last}${trail}`;
          core = core.slice(0, -1);
          continue;
        }
      }
      break;
    }
    return `${maskUrl(core)}${trail}`;
  });
  // 3) Apply full credential & unconditional short-secret sanitization last.
  const sanitized = sanitizeControllerDiagnostic(urlMasked, redactionMap, explicitSecrets);
  if (sanitized === "Mihomo 控制器请求失败（响应详情已脱敏）") {
    return "校验输出包含敏感信息，详情已脱敏。";
  }
  return sanitized;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function redactExactOrSubstringToken(
  token: string,
  redactedValues: ReadonlyMap<string, string>,
): string {
  if (!token || redactedValues.size === 0) return token;
  const exact = redactedValues.get(token);
  if (exact !== undefined) return exact;
  const trimmed = token.trim();
  if (trimmed && trimmed !== token) {
    const trimmedExact = redactedValues.get(trimmed);
    if (trimmedExact !== undefined) {
      const lead = token.slice(0, token.length - token.trimStart().length);
      const trail = token.slice(token.trimEnd().length);
      return `${lead}${trimmedExact}${trail}`;
    }
  }
  return sanitizeTextWithRedactions(token, redactedValues);
}

/**
 * Entity-aware rule redaction (R11-H1 & R11-H2): matches exact rule targets and entity reference
 * payloads (`IN-NAME`, `RULE-SET`, `SUB-RULE`, including nested compound rules) of ANY length
 * against `redactedValues`, while preserving short ordinary domains and whitespace padding.
 */
export function redactRuleStringByEntities(
  rawRule: string,
  redactedValues: ReadonlyMap<string, string>,
): { text: string; masked: boolean } {
  if (!rawRule || redactedValues.size === 0) {
    return { text: rawRule, masked: false };
  }
  const exactWhole = redactedValues.get(rawRule);
  if (exactWhole !== undefined) {
    return { text: exactWhole, masked: exactWhole !== rawRule };
  }

  const lead = rawRule.slice(0, rawRule.length - rawRule.trimStart().length);
  const trail = rawRule.slice(rawRule.trimEnd().length);
  const body = rawRule.trim();
  if (!body) return { text: rawRule, masked: false };

  const parts = splitTopLevelCommas(body);
  const typeUpper = (parts[0] ?? "").trim().toUpperCase();
  const isCompound =
    typeUpper === "AND" || typeUpper === "OR" || typeUpper === "NOT" || typeUpper === "SUB-RULE";

  const nextParts = [...parts];
  if (typeUpper === "MATCH" && nextParts.length >= 2) {
    nextParts[1] = redactExactOrSubstringToken(nextParts[1], redactedValues);
    for (let i = 2; i < nextParts.length; i += 1) {
      nextParts[i] = sanitizeTextWithRedactions(nextParts[i], redactedValues);
    }
  } else if (isCompound && nextParts.length >= 2) {
    const lastIdx = nextParts.length - 1;
    nextParts[lastIdx] = redactExactOrSubstringToken(nextParts[lastIdx], redactedValues);
    for (let i = 1; i < lastIdx; i += 1) {
      let expr = nextParts[i].replace(
        /(\(\s*(?:IN-NAME|RULE-SET|SUB-RULE)\s*,\s*)([^(),]+?)(\s*(?:,[^()]*)?\))/gi,
        (_full, open: string, val: string, close: string) =>
          `${open}${redactExactOrSubstringToken(val, redactedValues)}${close}`,
      );
      expr = sanitizeTextWithRedactions(expr, redactedValues);
      nextParts[i] = expr;
    }
  } else if (nextParts.length >= 3) {
    if (typeUpper === "IN-NAME" || typeUpper === "RULE-SET") {
      nextParts[1] = redactExactOrSubstringToken(nextParts[1], redactedValues);
    } else {
      nextParts[1] = sanitizeTextWithRedactions(nextParts[1], redactedValues);
    }
    nextParts[2] = redactExactOrSubstringToken(nextParts[2], redactedValues);
    for (let i = 3; i < nextParts.length; i += 1) {
      nextParts[i] = sanitizeTextWithRedactions(nextParts[i], redactedValues);
    }
  } else {
    for (let i = 0; i < nextParts.length; i += 1) {
      nextParts[i] = sanitizeTextWithRedactions(nextParts[i], redactedValues);
    }
  }

  const nextText = `${lead}${nextParts.join(",")}${trail}`;
  if (nextText !== rawRule && !/^•+$/.test(nextText)) {
    const exactPost = redactedValues.get(nextText);
    if (exactPost !== undefined) {
      return { text: exactPost, masked: true };
    }
  }
  return { text: nextText, masked: nextText !== rawRule };
}

function buildRedactionPlan(
  doc: Document.Parsed,
  containers = collectContainerContexts(doc),
): RedactionPlan {
  const plan: RedactionPlan = {
    scalars: new Map(),
    urlScalars: new Set(),
    replacements: [],
  };
  if (!doc.contents) return plan;
  collectRedactionsRecursively(
    doc,
    doc.contents,
    "",
    false,
    false,
    false,
    false,
    new WeakMap(),
    plan,
    containers,
  );
  return plan;
}

/**
 * R19-H2 & R20-H2: Compute Pass-2 reconciled base redactions & per-scalar Pass-2 outputs using
 * strongest-mode precedence, then publish reconciled partial masks (e.g. `alice:pw -> ••••••••:••••`)
 * back into `redactedValues` before Pass 3 so static, live, chain, and rule mutators stay identical.
 */
function buildReconciledPass2State(
  plan: RedactionPlan,
  extraRedactions?: ReadonlyMap<string, string>,
): {
  redactedValues: Map<string, string>;
  scalarPass2Values: Map<Scalar, string>;
  fullyRedactedScalars: Set<Scalar>;
} {
  const redactedValues = new Map<string, string>();
  const keyStrength = new Map<string, number>();

  for (const [scalar, mode] of plan.scalars.entries()) {
    if (scalar.value == null || String(scalar.value) === "") continue;
    const original = String(scalar.value);
    const masked =
      mode === "url"
        ? maskUrl(original)
        : mode === "colon"
          ? maskColonCredential(original)
          : "••••••••";
    if (masked !== original) {
      const strength = REDACT_PRIORITY[mode];
      const prevStrength = keyStrength.get(original) ?? 0;
      if (strength >= prevStrength) {
        redactedValues.set(original, masked);
        keyStrength.set(original, strength);
      }
    }
  }
  if (extraRedactions) {
    for (const [original, masked] of extraRedactions.entries()) {
      if (!original || masked === original) continue;
      const strength = masked === "••••••••" ? REDACT_PRIORITY.secret : REDACT_PRIORITY.colon;
      const prevStrength = keyStrength.get(original) ?? 0;
      if (strength >= prevStrength) {
        redactedValues.set(original, masked);
        keyStrength.set(original, strength);
      }
    }
  }

  // R20-H2: Deterministically reconcile partial Pass-2 replacements (such as `alice:••••` or
  // `bob:••••` when `alice`/`bob` is also a secret) and publish them into `redactedValues`.
  if (redactedValues.size > 1) {
    const maxRounds = Math.min(redactedValues.size + 1, 8);
    for (let round = 0; round < maxRounds; round += 1) {
      let changed = false;
      for (const [orig, curMasked] of [...redactedValues.entries()]) {
        if (!curMasked || curMasked === "••••••••") continue;
        redactedValues.delete(orig);
        let candidate = curMasked;
        if (candidate.endsWith(":••••")) {
          const userPart = candidate.slice(0, -5);
          const exactUser = redactedValues.get(userPart);
          if (exactUser !== undefined && exactUser !== userPart) {
            candidate = `${exactUser}:••••`;
          }
        }
        const nextMasked = reconcileReconstructedText(candidate, redactedValues);
        redactedValues.set(orig, nextMasked);
        if (nextMasked !== curMasked) {
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  const scalarPass2Values = new Map<Scalar, string>();
  const fullyRedactedScalars = new Set<Scalar>();
  for (const [scalar, mode] of plan.scalars.entries()) {
    if (scalar.value == null || String(scalar.value) === "") continue;
    const original = String(scalar.value);
    const modeMasked =
      mode === "url"
        ? maskUrl(original)
        : mode === "colon"
          ? maskColonCredential(original)
          : "••••••••";
    const reconciled = redactedValues.get(original) ?? modeMasked;
    const finalPass2 =
      reconciled === "••••••••"
        ? reconciled
        : reconcileReconstructedText(reconciled, redactedValues);
    if (finalPass2 !== original) {
      scalarPass2Values.set(scalar, finalPass2);
    }
    if (finalPass2 === "••••••••") {
      fullyRedactedScalars.add(scalar);
    }
  }

  return { redactedValues, scalarPass2Values, fullyRedactedScalars };
}

/**
 * Non-mutating helper (R8-H1, R17-H3, R18-H3 & R19-H2) to compute the exact canonical
 * original->masked map—sharing the identical Pass-2 reconciliation and Pass-3 fixpoint derivation
 * used by `applyTwoPassRedaction()`—without mutating an editable AST.
 */
function computeRedactionMap(
  doc: Document.Parsed,
  extraRedactions?: ReadonlyMap<string, string>,
): Map<string, string> {
  const containers = collectContainerContexts(doc);
  const referenceTargets = captureReferenceTargets(doc, containers);
  const plan = buildRedactionPlan(doc, containers);
  const { redactedValues, scalarPass2Values, fullyRedactedScalars } = buildReconciledPass2State(
    plan,
    extraRedactions,
  );
  deriveCanonicalReferenceRedactions(
    referenceTargets,
    redactedValues,
    fullyRedactedScalars,
    scalarPass2Values,
  );
  return redactedValues;
}

interface CapturedReferenceTargets {
  entityScalars: Scalar[];
  ruleScalars: Scalar[];
  pathScalars: Scalar[];
}

/**
 * R13-H1, R13-H2 & R13-H3: Capture concrete target Scalar nodes during Pass 1 against the
 * untouched AST so Pass 2 scalar redactions can never invalidate alias-key classification
 * (e.g. `secret: &field proxy` + `*field: EXT_SECRET`) before Pass 3 runs.
 */
function captureReferenceTargets(
  doc: Document.Parsed,
  containers: ContainerContexts,
): CapturedReferenceTargets {
  const targets: CapturedReferenceTargets = {
    entityScalars: [],
    ruleScalars: [],
    pathScalars: [],
  };
  const unwrap = (node: unknown): unknown => {
    let cur = node;
    const seen = new WeakSet<object>();
    while (cur && typeof cur === "object" && isAlias(cur)) {
      if (seen.has(cur)) return null;
      seen.add(cur);
      cur = cur.resolve(doc);
    }
    return cur;
  };
  const pushScalar = (bucket: Scalar[], node: unknown) => {
    const resolved = isScalar(node) ? node : isAlias(node) ? unwrap(node) : null;
    if (isScalar(resolved) && resolved.value != null) {
      bucket.push(resolved);
    }
  };
  const pushSeqScalars = (bucket: Scalar[], seqNode: unknown) => {
    const seq = unwrap(seqNode);
    if (!isSeq(seq)) return;
    for (const item of seq.items) {
      pushScalar(bucket, item);
    }
  };
  const walkMergedMap = (
    node: unknown,
    visitMap: (m: YAMLMap) => void,
    seen = new WeakSet<object>(),
  ): void => {
    const target = unwrap(node);
    if (!isMap(target) || seen.has(target)) return;
    seen.add(target);
    visitMap(target);
    for (const pair of target.items) {
      if (!isMergeKeyNode(pair.key)) continue;
      const mergeVal = unwrap(pair.value);
      if (isMap(mergeVal)) {
        walkMergedMap(mergeVal, visitMap, seen);
      } else if (isSeq(mergeVal)) {
        for (const item of mergeVal.items) {
          walkMergedMap(item, visitMap, seen);
        }
      }
    }
  };
  const captureMapFields = (
    mapNode: unknown,
    entityScalarKeys: ReadonlySet<string>,
    entitySeqKeys?: ReadonlySet<string>,
    pathScalarKeys?: ReadonlySet<string>,
  ) => {
    walkMergedMap(mapNode, (m) => {
      for (const pair of m.items) {
        if (isMergeKeyNode(pair.key)) continue;
        const keyInfo = resolveKeyLabel(doc, pair.key);
        if (!keyInfo.known) continue;
        const k = keyInfo.text.toLowerCase();
        if (entityScalarKeys.has(k)) {
          pushScalar(targets.entityScalars, pair.value);
        } else if (entitySeqKeys?.has(k)) {
          pushSeqScalars(targets.entityScalars, pair.value);
        } else if (pathScalarKeys?.has(k)) {
          pushScalar(targets.pathScalars, pair.value);
        }
      }
    });
  };

  const proxyScalarKeys = new Set(["name", "dialer-proxy"]);
  const listenerScalarKeys = new Set(["name", "proxy", "rule"]);
  const groupScalarKeys = new Set(["name"]);
  const groupSeqKeys = new Set(["use", "proxies"]);
  const providerEntityKeys = new Set(["proxy"]);
  const providerPathKeys = new Set(["path"]);

  const seenMaps = new WeakSet<object>();
  for (const rootNode of containers.rootMaps) {
    if (!isMap(rootNode) || seenMaps.has(rootNode)) continue;
    seenMaps.add(rootNode);
    for (const pair of rootNode.items) {
      if (isMergeKeyNode(pair.key)) continue;
      const keyInfo = resolveKeyLabel(doc, pair.key);
      if (!keyInfo.known) continue;
      const keyLower = keyInfo.text.toLowerCase();
      const val = unwrap(pair.value);
      if (keyLower === "proxies" && isSeq(val)) {
        for (const item of val.items) captureMapFields(item, proxyScalarKeys);
      } else if (keyLower === "listeners" && isSeq(val)) {
        for (const item of val.items) captureMapFields(item, listenerScalarKeys);
      } else if (keyLower === "proxy-groups" && isSeq(val)) {
        for (const item of val.items) captureMapFields(item, groupScalarKeys, groupSeqKeys);
      } else if (keyLower === "rules" && isSeq(val)) {
        pushSeqScalars(targets.ruleScalars, val);
      } else if ((keyLower === "proxy-providers" || keyLower === "rule-providers") && isMap(val)) {
        walkMergedMap(val, (m) => {
          for (const pPair of m.items) {
            if (isMergeKeyNode(pPair.key)) continue;
            pushScalar(targets.entityScalars, pPair.key);
            captureMapFields(pPair.value, providerEntityKeys, undefined, providerPathKeys);
          }
        });
      } else if (keyLower === "sub-rules" && isMap(val)) {
        walkMergedMap(val, (m) => {
          for (const sPair of m.items) {
            if (isMergeKeyNode(sPair.key)) continue;
            pushScalar(targets.entityScalars, sPair.key);
            pushSeqScalars(targets.ruleScalars, sPair.value);
          }
        });
      }
    }
  }
  return targets;
}

/**
 * R16-H3, R17-H3 & R18-H3: Single canonical fixpoint derivation shared by `applyTwoPassRedaction()`
 * and `computeRedactionMap()`. Stabilizes derived path and rule redactions order-independently
 * so masked YAML previews, `parseConfigSummary()`, chain/live projections, collision guards, and
 * `mutateRules()` round-trip restoration always agree on one canonical display identity.
 */
function deriveCanonicalReferenceRedactions(
  targets: CapturedReferenceTargets,
  redactedValues: Map<string, string>,
  skipScalars?: ReadonlySet<Scalar>,
  scalarBaseOverrides?: ReadonlyMap<Scalar, string>,
): Map<Scalar, string> {
  const pendingScalarUpdates = new Map<Scalar, string>();
  if (redactedValues.size === 0) return pendingScalarUpdates;
  const readBase = (scalar: Scalar): string =>
    pendingScalarUpdates.get(scalar) ?? scalarBaseOverrides?.get(scalar) ?? String(scalar.value);

  // 1) Structural path redactions stabilized to a canonical fixpoint (protecting base Pass-2 keys).
  const baseKeys = new Set<string>(redactedValues.keys());
  const pathOriginals = new Map<Scalar, string>();
  for (const scalar of targets.pathScalars) {
    if (skipScalars?.has(scalar) || scalar.value == null) continue;
    pathOriginals.set(scalar, readBase(scalar));
  }
  const uniquePaths = [...new Set(pathOriginals.values())].filter((orig) => !baseKeys.has(orig));
  if (uniquePaths.length > 0) {
    const maxRounds = Math.min(uniquePaths.length + 1, 8);
    for (let round = 0; round < maxRounds; round += 1) {
      let changed = false;
      for (const orig of uniquePaths) {
        const prev = redactedValues.get(orig) ?? orig;
        const hadPrev = redactedValues.has(orig);
        if (hadPrev) redactedValues.delete(orig);
        const next = sanitizeProviderPath(orig, redactedValues);
        if (next !== orig) {
          redactedValues.set(orig, next);
        }
        if (next !== prev) {
          changed = true;
        }
      }
      if (!changed) break;
    }
  }
  for (const [scalar, orig] of pathOriginals.entries()) {
    const canonical = redactedValues.get(orig);
    if (canonical !== undefined && canonical !== orig) {
      pendingScalarUpdates.set(scalar, canonical);
    }
  }

  // 2) Entity-aware rule redactions stabilized to a canonical fixpoint (protecting base + path keys).
  const keysAfterPaths = new Set<string>(redactedValues.keys());
  const ruleOriginals = new Map<Scalar, string>();
  for (const scalar of targets.ruleScalars) {
    if (skipScalars?.has(scalar) || scalar.value == null) continue;
    ruleOriginals.set(scalar, readBase(scalar));
  }
  const uniqueRules = [...new Set(ruleOriginals.values())].filter(
    (orig) => !keysAfterPaths.has(orig),
  );
  if (uniqueRules.length > 0) {
    const maxRounds = Math.min(uniqueRules.length + 1, 8);
    for (let round = 0; round < maxRounds; round += 1) {
      let changed = false;
      for (const orig of uniqueRules) {
        const prev = redactedValues.get(orig) ?? orig;
        const hadPrev = redactedValues.has(orig);
        if (hadPrev) redactedValues.delete(orig);
        const next = redactRuleStringByEntities(orig, redactedValues).text;
        if (next !== orig) {
          redactedValues.set(orig, next);
        }
        if (next !== prev) {
          changed = true;
        }
      }
      if (!changed) break;
    }
  }
  for (const [scalar, base] of ruleOriginals.entries()) {
    const canonical = redactedValues.get(base);
    if (canonical !== undefined && canonical !== base) {
      pendingScalarUpdates.set(scalar, canonical);
    }
  }

  // 3) Entity reference scalars against the finalized canonical redaction map.
  for (const scalar of targets.entityScalars) {
    if (skipScalars?.has(scalar) || scalar.value == null) continue;
    const base = readBase(scalar);
    const next = redactExactOrSubstringToken(base, redactedValues);
    if (next !== base) {
      pendingScalarUpdates.set(scalar, next);
    }
  }

  return pendingScalarUpdates;
}

function applyTwoPassRedaction(
  doc: Document.Parsed,
  extraRedactions?: ReadonlyMap<string, string>,
): Map<string, string> {
  if (!doc.contents) return new Map<string, string>();

  // Pass 1: classify all keys, reference target scalars, and redaction targets against the untouched AST
  // so mutating an anchored scalar cannot alter classification of later alias keys.
  const containers = collectContainerContexts(doc);
  const referenceTargets = captureReferenceTargets(doc, containers);
  const plan = buildRedactionPlan(doc, containers);

  // Pass 2 (R19-H2): compute strongest-mode reconciled base redactions first, then apply to
  // scheduled scalars so unmasked allowlisted URLs sharing a secret are fully reconciled.
  for (const replace of plan.replacements) {
    replace();
  }
  const { redactedValues, scalarPass2Values, fullyRedactedScalars } = buildReconciledPass2State(
    plan,
    extraRedactions,
  );
  for (const [scalar, nextVal] of scalarPass2Values.entries()) {
    scalar.value = nextVal;
  }

  // Pass 3 (R11-H1, R11-H2, R13-H1, R13-H2, R13-H3, R17-H3, R18-H3 & R19-H2): derive canonical
  // path/rule/entity redactions and apply to pre-captured target scalars without re-resolving keys.
  const pendingScalarUpdates = deriveCanonicalReferenceRedactions(
    referenceTargets,
    redactedValues,
    fullyRedactedScalars,
    scalarPass2Values,
  );
  for (const [scalar, nextVal] of pendingScalarUpdates.entries()) {
    scalar.value = nextVal;
  }

  return redactedValues;
}

export function maskYamlSecrets(
  raw: string,
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  const lineCounter = new LineCounter();
  const doc = parseDocument(raw, { merge: true, prettyErrors: false, lineCounter });
  if (doc.errors.length > 0) {
    throw new Error(
      `YAML 存在语法错误，无法安全脱敏：${formatSafeYamlParseError(doc.errors[0], lineCounter)}`,
    );
  }
  if (!doc.contents) return raw;
  applyTwoPassRedaction(doc, extraRedactions);
  return doc.toString();
}

export function buildChainSummaries(
  summary: ParsedConfigSummary,
  liveProxies: Record<
    string,
    { type?: string; now?: string; alive?: boolean; "dialer-proxy"?: string }
  >,
  effectiveRedactionMap?: ReadonlyMap<string, string>,
): ChainSummary[] {
  // R9-H3 & R10-H3: Resolve chain topology using unredacted server-side identities so distinct
  // proxies whose names mask to the same placeholder never collide, then project using effective map.
  const rawProxyByName = new Map(summary.rawTopology.proxies.map((proxy) => [proxy.rawName, proxy]));
  const rawGroupByName = new Map(summary.rawTopology.groups.map((group) => [group.rawName, group]));
  const redactionSource = effectiveRedactionMap ?? summary.redactedValues;
  const sanitize = (val: string) => sanitizeTextWithRedactions(val, redactionSource);

  return summary.rawTopology.listeners.map((listener) => {
    const effectiveClientListen = listener.clientListen || listener.listen;
    const listenerDetail =
      listener.clientListen && listener.clientListen !== listener.listen
        ? `${listener.type} ${listener.clientListen}:${listener.port} → ${listener.tlsClientAuth ? "mTLS " : listener.tlsEnabled ? "TLS " : ""}${listener.listen}:${listener.port}`
        : `${listener.type} ${listener.listen}:${listener.port}`;
    const hops: ChainHop[] = [
      {
        kind: "listener",
        name: listener.displayName,
        detail: listenerDetail,
        activeNode: null,
        alive: null,
      },
    ];

    let expectedIp: string | null = null;
    let fixedExitConfigured = false;
    let boundProxyIndex: number | null = null;
    let boundGroupIndex: number | null = null;
    let middleGroupIndex: number | null = null;

    const visited = new Set<string>();
    let current = listener.proxy;
    let isTerminal = true;

    while (current && !visited.has(current)) {
      visited.add(current);
      const liveInfo = Object.prototype.hasOwnProperty.call(liveProxies, current)
        ? liveProxies[current]
        : undefined;
      const staticProxy = rawProxyByName.get(current);
      if (staticProxy) {
        if (isTerminal) {
          fixedExitConfigured = true;
          boundProxyIndex = staticProxy.index;
          if (isIP(staticProxy.server)) expectedIp = staticProxy.server;
        }
        hops.push({
          kind: "proxy",
          name: staticProxy.displayName,
          detail: `${staticProxy.type} ${staticProxy.server}:${staticProxy.port ?? "?"}`,
          activeNode: null,
          alive: liveInfo?.alive ?? null,
        });
        current = staticProxy.dialerProxy;
        isTerminal = false;
        continue;
      }

      const group = rawGroupByName.get(current);
      if (group) {
        if (isTerminal) boundGroupIndex = group.index;
        else if (middleGroupIndex === null) middleGroupIndex = group.index;
        hops.push({
          kind: "group",
          name: group.displayName,
          detail:
            group.use.length > 0
              ? `${group.type} · 订阅: ${group.use.map(sanitize).join(", ")}`
              : `${group.type} · 成员 ${group.proxies.length} 个`,
          activeNode: liveInfo?.now ? sanitize(liveInfo.now) : null,
          alive: liveInfo?.alive ?? null,
        });
        break;
      }

      hops.push({
        kind: "builtin",
        name: sanitize(current),
        detail: liveInfo?.type ?? "目标节点",
        activeNode: liveInfo?.now ? sanitize(liveInfo.now) : null,
        alive: liveInfo?.alive ?? null,
      });
      break;
    }

    return {
      listenerName: listener.displayName,
      listenerIndex: listener.index,
      listenerType: listener.type,
      listen: listener.listen,
      clientListen: effectiveClientListen,
      ...(listener.tlsEnabled ? { tlsEnabled: true } : {}),
      ...(listener.tlsClientAuth ? { tlsClientAuth: true } : {}),
      port: listener.port,
      boundProxy: listener.proxy ? sanitize(listener.proxy) : "",
      boundProxyIndex,
      boundGroupIndex,
      middleGroupIndex,
      expectedIp,
      fixedExitConfigured,
      hops,
    };
  });
}

// --- AST safety guards (R2-H1 merge keys, R2-H2 shared anchors, R2-M2 nested refs) ---

function collectReferencedAnchors(node: unknown, refs = new Set<string>()): Set<string> {
  if (!node || typeof node !== "object") return refs;
  if (isAlias(node)) {
    if (node.source) refs.add(node.source);
    return refs;
  }
  if (isSeq(node)) {
    for (const item of node.items) collectReferencedAnchors(item, refs);
  } else if (isMap(node)) {
    for (const pair of node.items) {
      collectReferencedAnchors(pair.key, refs);
      collectReferencedAnchors(pair.value, refs);
    }
  }
  return refs;
}

function isMergeKeyNode(key: unknown): boolean {
  if (!isScalar(key)) return false;
  if (typeof key.value === "symbol" && key.value.description === "<<") return true;
  // R10-H1: Quoted literal keys ("<<" or '<<') are ordinary strings, NOT YAML merge keys.
  const isPlain = !key.type || key.type === "PLAIN";
  const isMergeTag = !key.tag || key.tag === "tag:yaml.org,2002:merge";
  return isPlain && isMergeTag && key.value === "<<";
}

function hasMergeKey(map: YAMLMap): boolean {
  return map.items.some((pair) => isMergeKeyNode(pair.key));
}

function assertNoMergeInheritance(map: YAMLMap, label: string): void {
  if (hasMergeKey(map)) {
    throw new Error(
      `${label}使用了 YAML 合并键（<<），为防止覆盖继承字段已拒绝结构化修改，请在「高级：YAML 与备份」中编辑。`,
    );
  }
}

function assertNoSharedAnchors(
  node: unknown,
  referencedAnchors: Set<string>,
  label: string,
): void {
  if (!node || typeof node !== "object") return;
  if (isAlias(node)) {
    throw new Error(
      `${label}使用了 YAML 别名引用，为防止破坏共享锚点已拒绝结构化修改，请在「高级：YAML 与备份」中编辑。`,
    );
  }
  const maybeAnchor = (node as { anchor?: string }).anchor;
  if (maybeAnchor && referencedAnchors.has(maybeAnchor)) {
    throw new Error(
      `${label}包含被其他配置引用的 YAML 锚点（&${maybeAnchor}），为避免连带影响其他项已拒绝结构化修改，请在高级 YAML 中编辑。`,
    );
  }
  if (isMap(node)) {
    assertNoMergeInheritance(node, label);
    for (const pair of node.items) {
      assertNoSharedAnchors(pair.key, referencedAnchors, label);
      if (!isScalar(pair.key)) {
        throw new Error(
          `${label}包含非常规映射键，已拒绝结构化修改，请在「高级：YAML 与备份」中编辑。`,
        );
      }
      assertNoSharedAnchors(pair.value, referencedAnchors, label);
    }
  } else if (isSeq(node)) {
    for (const item of node.items) {
      assertNoSharedAnchors(item, referencedAnchors, label);
    }
  }
}

function findMapPairByKey(map: YAMLMap, key: string) {
  return map.items.find((pair) => isScalar(pair.key) && String(pair.key.value ?? "") === key);
}

function findMapPairResolved(
  doc: Document.Parsed,
  map: YAMLMap,
  key: string,
  referencedAnchors: Set<string>,
  label: string,
) {
  let matchedPair: (typeof map.items)[number] | undefined;
  for (const pair of map.items) {
    const resolved = resolveKeyLabel(doc, pair.key);
    if (!resolved.known || resolved.text !== key) continue;
    assertNoSharedAnchors(pair.key, referencedAnchors, label);
    if (!isScalar(pair.key)) {
      throw new Error(`${label}使用了非常规映射键，已拒绝结构化修改，请在高级 YAML 中编辑。`);
    }
    matchedPair = pair;
  }
  return matchedPair;
}

function validateStructuredTargetName(rawName: string, label: string): string {
  if (!rawName || !rawName.trim()) {
    throw new Error(`${label}名称不能为空。`);
  }
  if (rawName !== rawName.trim() || rawName.includes(",")) {
    throw new Error(
      `${label}名称「${rawName}」包含首尾空白字符或逗号，为避免标识歧义已拒绝结构化修改，请在「高级：YAML 与备份」中编辑。`,
    );
  }
  return rawName;
}

function validateStructuredOriginalName(
  rawOriginalName: string | undefined,
  label: string,
): string | undefined {
  if (rawOriginalName === undefined || rawOriginalName === "") return undefined;
  if (rawOriginalName !== rawOriginalName.trim() || rawOriginalName.includes(",")) {
    throw new Error(
      `原${label}名称「${rawOriginalName}」包含首尾空白字符或逗号，为避免误改同名条目已拒绝结构化修改，请在「高级：YAML 与备份」中编辑。`,
    );
  }
  return rawOriginalName;
}

function assertNotMaskedPlaceholderCollision(
  candidateName: string,
  sectionRawNames: string[],
  redactionMap: ReadonlyMap<string, string>,
  label: string,
): void {
  if (!candidateName || redactionMap.size === 0) return;
  for (const rawName of sectionRawNames) {
    if (rawName === candidateName) continue;
    const masked = sanitizeTextWithRedactions(rawName, redactionMap);
    if (masked === candidateName) {
      throw new Error(
        `${label}名称与脱敏占位标签冲突，为避免误操作其他条目已拒绝结构化修改，请在「高级：YAML 与备份」中编辑。`,
      );
    }
  }
}

function mapHasResolvedKey(doc: Document.Parsed, map: YAMLMap, key: string): boolean {
  return map.items.some((pair) => {
    const label = resolveKeyLabel(doc, pair.key);
    return label.known && label.text === key;
  });
}

function seqMatchesStrings(node: unknown, expected: string[]): boolean {
  if (!isSeq(node)) return false;
  if (node.items.length !== expected.length) return false;
  return node.items.every(
    (item, idx) => isScalar(item) && asString(item.value) === expected[idx],
  );
}

function collectAllRawEntityNames(doc: Document.Parsed): {
  providers: string[];
  ruleProviders: string[];
  proxies: string[];
  listeners: string[];
  groups: string[];
  subRules: string[];
} {
  const data = asRecord(doc.toJS());
  const providers = Object.keys(asRecord(data["proxy-providers"]));
  const ruleProviders = Object.keys(asRecord(data["rule-providers"]));
  const subRules = Object.keys(asRecord(data["sub-rules"]));
  const proxies = (Array.isArray(data["proxies"]) ? data["proxies"] : [])
    .map((entry) => asString(asRecord(entry)["name"]))
    .filter(Boolean);
  const listeners = (Array.isArray(data["listeners"]) ? data["listeners"] : [])
    .map((entry) => asString(asRecord(entry)["name"]))
    .filter(Boolean);
  const groups = (Array.isArray(data["proxy-groups"]) ? data["proxy-groups"] : [])
    .map((entry) => asString(asRecord(entry)["name"]))
    .filter(Boolean);
  return { providers, ruleProviders, proxies, listeners, groups, subRules };
}

function collectUnredactedReferences(doc: Document.Parsed): {
  listeners: Array<{ name: string; proxy: string }>;
  proxies: Array<{ name: string; dialerProxy: string }>;
  groups: Array<{ name: string; use: string[]; proxies: string[] }>;
  providers: Array<{ name: string; proxy: string }>;
  ruleProviders: Array<{ name: string; proxy: string }>;
  rules: Array<{ index: number; type: string; payload: string; target: string }>;
} {
  const data = asRecord(doc.toJS());
  const listeners = (Array.isArray(data["listeners"]) ? data["listeners"] : [])
    .map((entry) => asRecord(entry))
    .filter((obj) => Boolean(asString(obj["name"])))
    .map((obj) => ({
      name: asString(obj["name"]),
      proxy: asString(obj["proxy"], ""),
    }));
  const proxies = (Array.isArray(data["proxies"]) ? data["proxies"] : [])
    .map((entry) => asRecord(entry))
    .filter((obj) => Boolean(asString(obj["name"])))
    .map((obj) => ({
      name: asString(obj["name"]),
      dialerProxy: asString(obj["dialer-proxy"], ""),
    }));
  const groups = (Array.isArray(data["proxy-groups"]) ? data["proxy-groups"] : [])
    .map((entry) => asRecord(entry))
    .filter((obj) => Boolean(asString(obj["name"])))
    .map((obj) => ({
      name: asString(obj["name"]),
      use: asStringArray(obj["use"]),
      proxies: asStringArray(obj["proxies"]),
    }));
  const providers = Object.entries(asRecord(data["proxy-providers"])).map(([name, val]) => ({
    name,
    proxy: asString(asRecord(val)["proxy"], ""),
  }));
  const ruleProviders = Object.entries(asRecord(data["rule-providers"])).map(([name, val]) => ({
    name,
    proxy: asString(asRecord(val)["proxy"], ""),
  }));
  const rules = (Array.isArray(data["rules"]) ? data["rules"] : [])
    .map((entry) => asString(entry))
    .filter((line) => line.trim().length > 0)
    .map((rawRule, idx) => parseRuleString(rawRule, idx));
  return { listeners, proxies, groups, providers, ruleProviders, rules };
}

function parseEditableDocument(raw: string): {
  doc: Document.Parsed;
  root: YAMLMap;
  referencedAnchors: Set<string>;
} {
  const lineCounter = new LineCounter();
  const doc = parseDocument(raw, { merge: true, prettyErrors: false, lineCounter });
  if (doc.errors.length > 0) {
    throw new Error(
      `现有 config.yaml 存在语法错误：${formatSafeYamlParseError(doc.errors[0], lineCounter)}`,
    );
  }
  if (!isMap(doc.contents)) {
    throw new Error("config.yaml 根节点必须是 YAML 映射（key-value 对象）。");
  }
  const root = doc.contents as YAMLMap;
  const referencedAnchors = collectReferencedAnchors(root);
  return { doc, root, referencedAnchors };
}

function assertNotAlias(node: unknown, label: string): void {
  if (isAlias(node)) {
    throw new Error(
      `${label}使用了 YAML 别名引用，为防止破坏共享锚点已拒绝结构化修改，请在「高级：YAML 与备份」中编辑。`,
    );
  }
}

function ensureMapSection(
  doc: Document.Parsed,
  root: YAMLMap,
  referencedAnchors: Set<string>,
  key: string,
): YAMLMap {
  assertNoMergeInheritance(root, "配置根节点");
  const pair = findMapPairResolved(doc, root, key, referencedAnchors, `配置段「${key}」`);
  const existing = pair?.value;
  if (existing === undefined || existing === null) {
    const created = doc.createNode({}) as YAMLMap;
    root.set(key, created);
    return created;
  }
  assertNotAlias(existing, `配置段「${key}」`);
  if (!isMap(existing)) {
    throw new Error(`配置段「${key}」不是标准映射结构，为避免覆盖数据已拒绝结构化修改。`);
  }
  const anchor = (existing as { anchor?: string }).anchor;
  if (anchor && referencedAnchors.has(anchor)) {
    throw new Error(`配置段「${key}」被其他别名引用（&${anchor}），请在高级 YAML 中编辑。`);
  }
  assertNoMergeInheritance(existing, `配置段「${key}」`);
  return existing;
}

function ensureSeqSection(
  doc: Document.Parsed,
  root: YAMLMap,
  referencedAnchors: Set<string>,
  key: string,
): YAMLSeq {
  assertNoMergeInheritance(root, "配置根节点");
  const pair = findMapPairResolved(doc, root, key, referencedAnchors, `配置段「${key}」`);
  const existing = pair?.value;
  if (existing === undefined || existing === null) {
    const created = doc.createNode([]) as YAMLSeq;
    root.set(key, created);
    return created;
  }
  assertNotAlias(existing, `配置段「${key}」`);
  if (!isSeq(existing)) {
    throw new Error(`配置段「${key}」不是标准列表结构，为避免覆盖数据已拒绝结构化修改。`);
  }
  const anchor = (existing as { anchor?: string }).anchor;
  if (anchor && referencedAnchors.has(anchor)) {
    throw new Error(`配置段「${key}」被其他别名引用（&${anchor}），请在高级 YAML 中编辑。`);
  }
  return existing;
}

function setOrDelete(map: YAMLMap, key: string, value: unknown): void {
  if (value === undefined || value === null || value === "") {
    map.delete(key);
  } else {
    map.set(key, value);
  }
}

function setRuleLinePreservingComment(
  doc: Document.Parsed,
  rules: YAMLSeq,
  index: number,
  nextLine: string,
): void {
  const existing = rules.items[index];
  if (isScalar(existing)) {
    existing.value = nextLine;
    return;
  }
  rules.set(index, doc.createNode(nextLine));
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertSectionAnchorSafe(
  node: unknown,
  referencedAnchors: Set<string>,
  label: string,
): void {
  assertNotAlias(node, label);
  const anchor = (node as { anchor?: string } | null | undefined)?.anchor;
  if (anchor && referencedAnchors.has(anchor)) {
    throw new Error(`${label}被其他别名引用（&${anchor}），为避免影响其他配置请在高级 YAML 中编辑。`);
  }
}

function requireExistingMapSection(
  doc: Document.Parsed,
  root: YAMLMap,
  referencedAnchors: Set<string>,
  key: string,
): YAMLMap {
  assertNoMergeInheritance(root, "配置根节点");
  const pair = findMapPairResolved(doc, root, key, referencedAnchors, `配置段「${key}」`);
  const existing = pair?.value;
  assertSectionAnchorSafe(existing, referencedAnchors, `配置段「${key}」`);
  if (!isMap(existing)) {
    throw new Error(`未找到可编辑的配置段「${key}」。`);
  }
  assertNoMergeInheritance(existing, `配置段「${key}」`);
  return existing;
}

function requireExistingSeqSection(
  doc: Document.Parsed,
  root: YAMLMap,
  referencedAnchors: Set<string>,
  key: string,
): YAMLSeq {
  assertNoMergeInheritance(root, "配置根节点");
  const pair = findMapPairResolved(doc, root, key, referencedAnchors, `配置段「${key}」`);
  const existing = pair?.value;
  assertSectionAnchorSafe(existing, referencedAnchors, `配置段「${key}」`);
  if (!isSeq(existing)) {
    throw new Error(`未找到可编辑的配置段「${key}」。`);
  }
  return existing;
}

function ruleMentionsToken(
  rawRule: string,
  kind: "IN-NAME" | "RULE-SET" | "TARGET",
  name: string,
): boolean {
  const escaped = escapeRegExp(name);
  if (kind === "IN-NAME") {
    return new RegExp(`(?:^|[(,\\s])IN-NAME\\s*,\\s*${escaped}(?:[),\\s]|$)`, "i").test(rawRule);
  }
  if (kind === "RULE-SET") {
    return new RegExp(`(?:^|[(,\\s])RULE-SET\\s*,\\s*${escaped}(?:[),\\s]|$)`, "i").test(rawRule);
  }
  return new RegExp(`,\\s*${escaped}(?:\\s*,\\s*(?:no-resolve|src))*\\s*$`, "i").test(rawRule);
}

function isGroupSharedOutsideParent(
  rawData: Record<string, unknown>,
  parentGroupName: string,
  autoGroupName: string,
): boolean {
  const groups = Array.isArray(rawData["proxy-groups"]) ? rawData["proxy-groups"] : [];
  for (const entry of groups) {
    const obj = asRecord(entry);
    if (asString(obj["name"]) === parentGroupName) continue;
    if (asStringArray(obj["proxies"]).includes(autoGroupName)) return true;
  }
  const listeners = Array.isArray(rawData["listeners"]) ? rawData["listeners"] : [];
  for (const entry of listeners) {
    if (asString(asRecord(entry)["proxy"]) === autoGroupName) return true;
  }
  const proxies = Array.isArray(rawData["proxies"]) ? rawData["proxies"] : [];
  for (const entry of proxies) {
    if (asString(asRecord(entry)["dialer-proxy"]) === autoGroupName) return true;
  }
  for (const sectionKey of ["proxy-providers", "rule-providers"] as const) {
    for (const entry of Object.values(asRecord(rawData[sectionKey]))) {
      if (asString(asRecord(entry)["proxy"]) === autoGroupName) return true;
    }
  }
  const rules = Array.isArray(rawData["rules"]) ? rawData["rules"] : [];
  for (let i = 0; i < rules.length; i += 1) {
    const line = asString(rules[i]);
    if (parseRuleString(line, i).target === autoGroupName || ruleMentionsToken(line, "TARGET", autoGroupName)) {
      return true;
    }
  }
  const subRules = asRecord(rawData["sub-rules"]);
  for (const list of Object.values(subRules)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (ruleMentionsToken(asString(item), "TARGET", autoGroupName)) {
        return true;
      }
    }
  }
  return false;
}

function assertNoNestedOrSubRuleReferences(
  doc: Document.Parsed,
  kind: "IN-NAME" | "RULE-SET" | "TARGET",
  name: string,
  actionLabel: string,
  extraRedactions?: ReadonlyMap<string, string>,
): void {
  const data = asRecord(doc.toJS());
  const rules = Array.isArray(data["rules"]) ? data["rules"].map((r) => asString(r)) : [];
  for (let i = 0; i < rules.length; i += 1) {
    const parsed = parseRuleString(rules[i], i);
    if (!parsed.editable && ruleMentionsToken(rules[i], kind, name)) {
      const redactionMap = computeRedactionMap(doc, extraRedactions);
      const safeName = sanitizeTextWithRedactions(name, redactionMap);
      throw new Error(
        `「${safeName}」在复杂逻辑规则或只读规则 #${i + 1} 中被引用，无法自动${actionLabel}，请在高级 YAML 中编辑。`,
      );
    }
  }

  const subRules = asRecord(data["sub-rules"]);
  for (const [subName, list] of Object.entries(subRules)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const rawLine = asString(item);
      if (ruleMentionsToken(rawLine, kind, name)) {
        const redactionMap = computeRedactionMap(doc, extraRedactions);
        const safeName = sanitizeTextWithRedactions(name, redactionMap);
        const safeSubName = sanitizeTextWithRedactions(subName, redactionMap);
        throw new Error(
          `「${safeName}」在 sub-rules.${safeSubName} 中被引用，无法自动${actionLabel}，请在高级 YAML 中编辑。`,
        );
      }
    }
  }
}

function assertCascadeSeqEditable(
  section: unknown,
  referencedAnchors: Set<string>,
  label: string,
  hasMatchingReference: boolean,
): YAMLSeq | null {
  if (!hasMatchingReference) return null;
  assertSectionAnchorSafe(section, referencedAnchors, label);
  if (!isSeq(section)) {
    throw new Error(`${label}包含需级联更新的引用，但不是标准列表结构，请在高级 YAML 中编辑。`);
  }
  return section;
}

function resolveNodeText(doc: Document.Parsed, node: unknown): string {
  if (isAlias(node)) {
    const target = node.resolve(doc);
    return target && isScalar(target) ? asString(target.value) : "";
  }
  if (isScalar(node)) {
    return asString(node.value);
  }
  return "";
}

function renameReferences(
  doc: Document.Parsed,
  root: YAMLMap,
  referencedAnchors: Set<string>,
  oldName: string,
  newName: string,
  scope: "provider" | "proxy-or-group" | "rule-provider" | "listener",
  extraRedactions?: ReadonlyMap<string, string>,
): void {
  if (!oldName || oldName === newName) return;

  const resolvedData = asRecord(doc.toJS());
  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const safeItemLabel = (item: YAMLMap) =>
    sanitizeTextWithRedactions(asString(asRecord(item.toJS(doc))["name"]), redactionMap);
  const resolvedRules = Array.isArray(resolvedData["rules"])
    ? resolvedData["rules"].map((r) => asString(r))
    : [];

  if (scope === "provider") {
    const resolvedGroups = Array.isArray(resolvedData["proxy-groups"])
      ? resolvedData["proxy-groups"].map((g) => asRecord(g))
      : [];
    const needsGroupCascade = resolvedGroups.some((g) => asStringArray(g["use"]).includes(oldName));
    const groupsPair = needsGroupCascade
      ? findMapPairResolved(doc, root, "proxy-groups", referencedAnchors, "配置段「proxy-groups」")
      : undefined;
    const groups = assertCascadeSeqEditable(
      groupsPair?.value,
      referencedAnchors,
      "配置段「proxy-groups」",
      needsGroupCascade,
    );
    if (groups) {
      for (const item of groups.items) {
        if (isAlias(item)) {
          const resolved = asRecord(item.resolve(doc)?.toJS(doc));
          if (asStringArray(resolved["use"]).includes(oldName)) {
            assertNoSharedAnchors(item, referencedAnchors, "proxy-groups");
          }
          continue;
        }
        if (!isMap(item)) continue;
        const resolvedItem = asRecord(item.toJS(doc));
        if (!asStringArray(resolvedItem["use"]).includes(oldName)) continue;
        const grpLabel = `代理组「${safeItemLabel(item)}」`;
        assertSectionAnchorSafe(item, referencedAnchors, grpLabel);
        assertNoMergeInheritance(item, grpLabel);
        const usePair = findMapPairResolved(
          doc,
          item,
          "use",
          referencedAnchors,
          "proxy-groups.use",
        );
        const useSeq = usePair?.value;
        assertSectionAnchorSafe(useSeq, referencedAnchors, "proxy-groups.use");
        if (!isSeq(useSeq)) {
          throw new Error("proxy-groups.use 结构受保护，请在高级 YAML 中重命名。");
        }
        for (let i = 0; i < useSeq.items.length; i += 1) {
          if (resolveNodeText(doc, useSeq.items[i]) === oldName) {
            assertNoSharedAnchors(useSeq.items[i], referencedAnchors, "proxy-groups.use");
            setRuleLinePreservingComment(doc, useSeq, i, newName);
          }
        }
      }
    }
    return;
  }

  if (scope === "rule-provider" || scope === "listener") {
    const matchType = scope === "rule-provider" ? "RULE-SET" : "IN-NAME";
    assertNoNestedOrSubRuleReferences(doc, matchType, oldName, "重命名", extraRedactions);
    const needsRuleCascade = resolvedRules.some((r, idx) => {
      const p = parseRuleString(r, idx);
      return p.editable && p.type.toUpperCase() === matchType && p.payload === oldName;
    });
    const rulesPair = needsRuleCascade
      ? findMapPairResolved(doc, root, "rules", referencedAnchors, "配置段「rules」")
      : undefined;
    const rules = assertCascadeSeqEditable(
      rulesPair?.value,
      referencedAnchors,
      "配置段「rules」",
      needsRuleCascade,
    );
    if (rules) {
      for (let i = 0; i < rules.items.length; i += 1) {
        if (!isScalar(rules.items[i])) {
          const resolvedLine = resolvedRules[i] ?? "";
          if (ruleMentionsToken(resolvedLine, matchType, oldName)) {
            assertNoSharedAnchors(rules.items[i], referencedAnchors, `规则 #${i + 1}`);
            throw new Error(`规则 #${i + 1} 不是普通文本节点，无法自动级联重命名。`);
          }
          continue;
        }
        const rawRule = asString(rules.get(i));
        const parsed = parseRuleString(rawRule, i);
        if (parsed.editable && parsed.type.toUpperCase() === matchType && parsed.payload === oldName) {
          assertNoSharedAnchors(rules.items[i], referencedAnchors, `规则 #${i + 1}`);
          setRuleLinePreservingComment(
            doc,
            rules,
            i,
            formatRuleString({
              type: parsed.type,
              payload: newName,
              target: parsed.target,
              noResolve: parsed.noResolve,
              extraParams: parsed.extraParams,
            }),
          );
        }
      }
    }
    return;
  }

  assertNoNestedOrSubRuleReferences(doc, "TARGET", oldName, "重命名", extraRedactions);

  const resolvedListeners = Array.isArray(resolvedData["listeners"])
    ? resolvedData["listeners"].map((l) => asRecord(l))
    : [];
  const needsListenerCascade = resolvedListeners.some((l) => asString(l["proxy"]) === oldName);
  const listenersPair = needsListenerCascade
    ? findMapPairResolved(doc, root, "listeners", referencedAnchors, "配置段「listeners」")
    : undefined;
  const listeners = assertCascadeSeqEditable(
    listenersPair?.value,
    referencedAnchors,
    "配置段「listeners」",
    needsListenerCascade,
  );
  if (listeners) {
    for (const item of listeners.items) {
      if (isAlias(item)) {
        if (asString(asRecord(item.resolve(doc)?.toJS(doc))["proxy"]) === oldName) {
          assertNoSharedAnchors(item, referencedAnchors, "listeners");
        }
        continue;
      }
      if (!isMap(item)) continue;
      if (asString(asRecord(item.toJS(doc))["proxy"]) !== oldName) continue;
      const listenerLabel = `监听器「${safeItemLabel(item)}」`;
      assertSectionAnchorSafe(item, referencedAnchors, listenerLabel);
      assertNoMergeInheritance(item, listenerLabel);
      const proxyPair = findMapPairResolved(doc, item, "proxy", referencedAnchors, "listeners.proxy");
      if (!proxyPair) {
        throw new Error("listeners.proxy 结构受保护，请在高级 YAML 中重命名。");
      }
      assertNoSharedAnchors(proxyPair.value, referencedAnchors, "listeners.proxy");
      item.set("proxy", newName);
    }
  }

  const resolvedProxies = Array.isArray(resolvedData["proxies"])
    ? resolvedData["proxies"].map((p) => asRecord(p))
    : [];
  const needsProxyCascade = resolvedProxies.some((p) => asString(p["dialer-proxy"]) === oldName);
  const proxiesPair = needsProxyCascade
    ? findMapPairResolved(doc, root, "proxies", referencedAnchors, "配置段「proxies」")
    : undefined;
  const proxies = assertCascadeSeqEditable(
    proxiesPair?.value,
    referencedAnchors,
    "配置段「proxies」",
    needsProxyCascade,
  );
  if (proxies) {
    for (const item of proxies.items) {
      if (isAlias(item)) {
        if (asString(asRecord(item.resolve(doc)?.toJS(doc))["dialer-proxy"]) === oldName) {
          assertNoSharedAnchors(item, referencedAnchors, "proxies");
        }
        continue;
      }
      if (!isMap(item)) continue;
      if (asString(asRecord(item.toJS(doc))["dialer-proxy"]) !== oldName) continue;
      const proxyLabel = `节点「${safeItemLabel(item)}」`;
      assertSectionAnchorSafe(item, referencedAnchors, proxyLabel);
      assertNoMergeInheritance(item, proxyLabel);
      const dialerPair = findMapPairResolved(
        doc,
        item,
        "dialer-proxy",
        referencedAnchors,
        "proxies.dialer-proxy",
      );
      if (!dialerPair) {
        throw new Error("proxies.dialer-proxy 结构受保护，请在高级 YAML 中重命名。");
      }
      assertNoSharedAnchors(dialerPair.value, referencedAnchors, "proxies.dialer-proxy");
      item.set("dialer-proxy", newName);
    }
  }

  const resolvedGroups = Array.isArray(resolvedData["proxy-groups"])
    ? resolvedData["proxy-groups"].map((g) => asRecord(g))
    : [];
  const needsGroupMemberCascade = resolvedGroups.some((g) =>
    asStringArray(g["proxies"]).includes(oldName),
  );
  const groupsPair = needsGroupMemberCascade
    ? findMapPairResolved(doc, root, "proxy-groups", referencedAnchors, "配置段「proxy-groups」")
    : undefined;
  const groups = assertCascadeSeqEditable(
    groupsPair?.value,
    referencedAnchors,
    "配置段「proxy-groups」",
    needsGroupMemberCascade,
  );
  if (groups) {
    for (const item of groups.items) {
      if (isAlias(item)) {
        if (asStringArray(asRecord(item.resolve(doc)?.toJS(doc))["proxies"]).includes(oldName)) {
          assertNoSharedAnchors(item, referencedAnchors, "proxy-groups");
        }
        continue;
      }
      if (!isMap(item)) continue;
      if (!asStringArray(asRecord(item.toJS(doc))["proxies"]).includes(oldName)) continue;
      const grpLabel = `代理组「${safeItemLabel(item)}」`;
      assertSectionAnchorSafe(item, referencedAnchors, grpLabel);
      assertNoMergeInheritance(item, grpLabel);
      const membersPair = findMapPairResolved(
        doc,
        item,
        "proxies",
        referencedAnchors,
        "proxy-groups.proxies",
      );
      const members = membersPair?.value;
      assertSectionAnchorSafe(members, referencedAnchors, "proxy-groups.proxies");
      if (!isSeq(members)) {
        throw new Error("proxy-groups.proxies 结构受保护，请在高级 YAML 中重命名。");
      }
      for (let i = 0; i < members.items.length; i += 1) {
        if (resolveNodeText(doc, members.items[i]) === oldName) {
          assertNoSharedAnchors(members.items[i], referencedAnchors, "proxy-groups.proxies");
          setRuleLinePreservingComment(doc, members, i, newName);
        }
      }
    }
  }

  // R13-H1: Cascade proxy-or-group renames into provider-level `proxy` routing fields.
  for (const sectionKey of ["proxy-providers", "rule-providers"] as const) {
    const resolvedProvMap = asRecord(resolvedData[sectionKey]);
    const needsProvCascade = Object.values(resolvedProvMap).some(
      (entry) => asString(asRecord(entry)["proxy"]) === oldName,
    );
    if (!needsProvCascade) continue;
    const sectionLabel = `配置段「${sectionKey}」`;
    const provPair = findMapPairResolved(doc, root, sectionKey, referencedAnchors, sectionLabel);
    const provMap = provPair?.value;
    assertSectionAnchorSafe(provMap, referencedAnchors, sectionLabel);
    if (!isMap(provMap)) {
      throw new Error(`${sectionLabel}包含需级联更新的 proxy 引用，但不是标准映射结构，请在高级 YAML 中编辑。`);
    }
    assertNoMergeInheritance(provMap, sectionLabel);
    for (const pair of provMap.items) {
      if (isMergeKeyNode(pair.key)) continue;
      const keyInfo = resolveKeyLabel(doc, pair.key);
      const rawProvKey = keyInfo.known ? keyInfo.text : "";
      const provEntryLabel = `${sectionKey}.${sanitizeTextWithRedactions(rawProvKey, redactionMap)}`;
      if (isAlias(pair.value)) {
        const resolvedVal = asRecord(pair.value.resolve(doc)?.toJS(doc));
        if (asString(resolvedVal["proxy"]) === oldName) {
          assertNoSharedAnchors(pair.value, referencedAnchors, provEntryLabel);
        }
        continue;
      }
      if (!isMap(pair.value)) continue;
      if (asString(asRecord(pair.value.toJS(doc))["proxy"]) !== oldName) continue;
      assertSectionAnchorSafe(pair.value, referencedAnchors, provEntryLabel);
      assertNoMergeInheritance(pair.value, provEntryLabel);
      const proxyPair = findMapPairResolved(
        doc,
        pair.value,
        "proxy",
        referencedAnchors,
        `${sectionKey}.proxy`,
      );
      if (!proxyPair) {
        throw new Error(`${provEntryLabel}.proxy 结构受保护，请在高级 YAML 中重命名。`);
      }
      assertNoSharedAnchors(proxyPair.value, referencedAnchors, `${sectionKey}.proxy`);
      pair.value.set("proxy", newName);
    }
  }

  const needsRuleTargetCascade = resolvedRules.some((r, idx) => {
    const p = parseRuleString(r, idx);
    return p.editable && p.target === oldName;
  });
  const rulesPair = needsRuleTargetCascade
    ? findMapPairResolved(doc, root, "rules", referencedAnchors, "配置段「rules」")
    : undefined;
  const rules = assertCascadeSeqEditable(
    rulesPair?.value,
    referencedAnchors,
    "配置段「rules」",
    needsRuleTargetCascade,
  );
  if (rules) {
    for (let i = 0; i < rules.items.length; i += 1) {
      if (!isScalar(rules.items[i])) {
        if (ruleMentionsToken(resolvedRules[i] ?? "", "TARGET", oldName)) {
          assertNoSharedAnchors(rules.items[i], referencedAnchors, `规则 #${i + 1}`);
          throw new Error(`规则 #${i + 1} 不是普通文本节点，无法自动级联重命名。`);
        }
        continue;
      }
      const rawRule = asString(rules.get(i));
      const parsed = parseRuleString(rawRule, i);
      if (parsed.editable && parsed.target === oldName) {
        assertNoSharedAnchors(rules.items[i], referencedAnchors, `规则 #${i + 1}`);
        setRuleLinePreservingComment(
          doc,
          rules,
          i,
          formatRuleString({
            type: parsed.type,
            payload: parsed.payload,
            target: newName,
            noResolve: parsed.noResolve,
            extraParams: parsed.extraParams,
          }),
        );
      }
    }
  }
}

export function mutateMode(raw: string, mode: "rule" | "global" | "direct"): string {
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  assertNoMergeInheritance(root, "配置根节点");
  const modePair = findMapPairResolved(doc, root, "mode", referencedAnchors, "配置项 mode");
  if (modePair) {
    assertNoSharedAnchors(modePair.value, referencedAnchors, "配置项 mode");
  }
  root.set("mode", mode);
  return doc.toString();
}

export function mutateUpsertProvider(
  raw: string,
  input: {
    originalName?: string;
    name: string;
    url: string;
    path?: string;
    interval?: number;
    filter?: string;
    excludeFilter?: string;
    userAgent?: string;
    healthCheckEnable?: boolean;
    healthCheckUrl?: string;
    healthCheckInterval?: number;
    healthCheckTimeout?: number;
    healthCheckLazy?: boolean;
  },
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  const providers = ensureMapSection(doc, root, referencedAnchors, "proxy-providers");
  const originalName = validateStructuredOriginalName(input.originalName, "订阅");
  const targetName = validateStructuredTargetName(input.name, "订阅");

  if (!originalName && mapHasResolvedKey(doc, providers, targetName)) {
    throw new Error(`订阅名称「${targetName}」已存在。`);
  }
  if (originalName && originalName !== targetName && mapHasResolvedKey(doc, providers, targetName)) {
    throw new Error(`无法重命名：订阅名称「${targetName}」已存在。`);
  }

  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const allNames = collectAllRawEntityNames(doc);
  if (originalName) {
    assertNotMaskedPlaceholderCollision(originalName, allNames.providers, redactionMap, "订阅");
  }
  assertNotMaskedPlaceholderCollision(targetName, allNames.providers, redactionMap, "订阅");
  const existingPair = originalName ? findMapPairByKey(providers, originalName) : undefined;
  const existingNode = existingPair?.value;
  if (originalName && existingNode === undefined) {
    throw new Error(`未找到待编辑的订阅「${originalName}」（可能来自继承或别名，请在高级 YAML 中编辑）。`);
  }
  if (existingPair) {
    assertNoSharedAnchors(existingPair.key, referencedAnchors, `订阅「${originalName}」`);
    assertNoSharedAnchors(existingPair.value, referencedAnchors, `订阅「${originalName}」`);
  }
  const entry = isMap(existingNode) ? existingNode : (doc.createNode({}) as YAMLMap);

  const existingUrl = asString(entry.get("url"), "");
  const effectiveUrl = input.url.trim() || existingUrl;
  if (!effectiveUrl) {
    throw new Error("订阅链接 URL 不能为空。");
  }

  const existingPaths = new Set<string>();
  for (const pair of providers.items) {
    const k = isScalar(pair.key) ? String(pair.key.value ?? "") : "";
    if (k === originalName) continue;
    if (isMap(pair.value)) {
      const p = asString(pair.value.get("path"), "").trim();
      if (p) existingPaths.add(p);
    }
  }

  const explicitPath = input.path?.trim();
  const currentPath = asString(entry.get("path"), "").trim();
  const pathVal =
    explicitPath ||
    currentPath ||
    generateSafeProviderPath("./providers", targetName, "yaml", existingPaths);
  if (existingPaths.has(pathVal)) {
    throw new Error(`缓存路径「${pathVal}」已被其他订阅占用，请指定不同的本地缓存路径。`);
  }

  entry.set("type", asString(entry.get("type"), "http") || "http");
  entry.set("url", effectiveUrl);
  if (input.interval === 0) {
    entry.delete("interval");
  } else if (input.interval !== undefined) {
    entry.set("interval", input.interval);
  } else if (!existingPair && asNumberOrNull(entry.get("interval")) === null) {
    entry.set("interval", 3600);
  }
  entry.set("path", pathVal);

  if (input.filter !== undefined) setOrDelete(entry, "filter", input.filter);
  if (input.excludeFilter !== undefined) {
    setOrDelete(entry, "exclude-filter", input.excludeFilter);
  }

  if (input.userAgent !== undefined) {
    const ua = input.userAgent.trim();
    const existingHeader = entry.get("header", true);
    if (existingHeader !== undefined) {
      assertNoSharedAnchors(existingHeader, referencedAnchors, `订阅「${targetName}」header`);
    }
    const existingUaPairs = isMap(existingHeader)
      ? existingHeader.items.filter(
          (pair) => isScalar(pair.key) && String(pair.key.value ?? "").toLowerCase() === "user-agent",
        )
      : [];
    const singleUaMatches = (pair: (typeof existingUaPairs)[number], expected: string) => {
      if (isScalar(pair.value)) return asString(pair.value.value).trim() === expected;
      return seqMatchesStrings(pair.value, [expected]);
    };

    if (ua) {
      if (existingUaPairs.length === 1 && singleUaMatches(existingUaPairs[0], ua)) {
        // Preserve existing single-value User-Agent AST node, key casing, and comments.
      } else {
        const headerMap = isMap(existingHeader)
          ? existingHeader
          : (doc.createNode({}) as YAMLMap);
        const preferredKey =
          existingUaPairs.length === 1 && isScalar(existingUaPairs[0].key)
            ? String(existingUaPairs[0].key.value ?? "User-Agent")
            : "User-Agent";
        if (existingUaPairs.length > 0) {
          headerMap.items = headerMap.items.filter(
            (pair) =>
              !(isScalar(pair.key) && String(pair.key.value ?? "").toLowerCase() === "user-agent"),
          );
        }
        headerMap.set(preferredKey, doc.createNode([ua]));
        entry.set("header", headerMap);
      }
    } else if (isMap(existingHeader)) {
      existingHeader.items = existingHeader.items.filter(
        (pair) =>
          !(isScalar(pair.key) && String(pair.key.value ?? "").toLowerCase() === "user-agent"),
      );
      if (existingHeader.items.length === 0) entry.delete("header");
    }
  }

  if (input.healthCheckEnable !== undefined) {
    const existingHc = entry.get("health-check", true);
    if (existingHc !== undefined) {
      assertNoSharedAnchors(existingHc, referencedAnchors, `订阅「${targetName}」health-check`);
    }
    const hcMap = isMap(existingHc) ? existingHc : (doc.createNode({}) as YAMLMap);
    hcMap.set("enable", input.healthCheckEnable);
    if (input.healthCheckEnable) {
      if (input.healthCheckUrl?.trim()) {
        hcMap.set("url", input.healthCheckUrl.trim());
      } else if (!asString(hcMap.get("url"), "").trim()) {
        hcMap.set("url", "https://www.gstatic.com/generate_204");
      }
      if (input.healthCheckInterval !== undefined) {
        hcMap.set("interval", input.healthCheckInterval);
      } else if (asNumberOrNull(hcMap.get("interval")) === null) {
        hcMap.set("interval", 300);
      }
      if (input.healthCheckTimeout !== undefined) {
        hcMap.set("timeout", input.healthCheckTimeout);
      }
      if (input.healthCheckLazy !== undefined) {
        hcMap.set("lazy", input.healthCheckLazy);
      }
    }
    entry.set("health-check", hcMap);
  }

  if (originalName && originalName !== targetName) {
    providers.delete(originalName);
    providers.set(targetName, entry);
    renameReferences(doc, root, referencedAnchors, originalName, targetName, "provider", extraRedactions);
  } else {
    providers.set(targetName, entry);
  }

  return doc.toString();
}

export function mutateDeleteProvider(
  raw: string,
  name: string,
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  validateStructuredTargetName(name, "订阅");
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  assertNoMergeInheritance(root, "配置根节点");
  const refsView = collectUnredactedReferences(doc);
  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const safeLabel = (val: string) => sanitizeTextWithRedactions(val, redactionMap);
  const referencingGroups = refsView.groups
    .filter((group) => group.use.includes(name))
    .map((group) => safeLabel(group.name));
  if (referencingGroups.length > 0) {
    throw new Error(
      `订阅「${safeLabel(name)}」正被代理组引用（${referencingGroups.join("、")}），请先在代理组中解除引用后再删除。`,
    );
  }
  const providers = requireExistingMapSection(doc, root, referencedAnchors, "proxy-providers");
  assertNotMaskedPlaceholderCollision(
    name,
    collectAllRawEntityNames(doc).providers,
    redactionMap,
    "订阅",
  );
  const existingPair = findMapPairResolved(
    doc,
    providers,
    name,
    referencedAnchors,
    `订阅「${name}」`,
  );
  if (!existingPair) {
    throw new Error(`未找到订阅：${name}`);
  }
  assertNoSharedAnchors(existingPair.value, referencedAnchors, `订阅「${name}」`);
  providers.delete(name);
  return doc.toString();
}

export function mutateUpsertProxy(
  raw: string,
  input: {
    originalName?: string;
    name: string;
    type: "socks5" | "http";
    server: string;
    port: number;
    username?: string;
    password?: string;
    clearPassword?: boolean;
    dialerProxy?: string;
    tls?: boolean;
    udp?: boolean;
    skipCertVerify?: boolean;
  },
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  const proxies = ensureSeqSection(doc, root, referencedAnchors, "proxies");
  const originalName = validateStructuredOriginalName(input.originalName, "节点");
  const targetName = validateStructuredTargetName(input.name, "节点");

  const findIndex = (name: string) =>
    proxies.items.findIndex(
      (item) => isMap(item) && asString(asRecord(item.toJS(doc))["name"]) === name,
    );

  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const allNames = collectAllRawEntityNames(doc);
  if (originalName) {
    assertNotMaskedPlaceholderCollision(originalName, allNames.proxies, redactionMap, "节点");
  }
  assertNotMaskedPlaceholderCollision(targetName, allNames.proxies, redactionMap, "节点");
  const existingIndex = originalName ? findIndex(originalName) : -1;
  if (originalName && existingIndex === -1) {
    throw new Error(`未找到待编辑的静态节点「${originalName}」（可能包含别名引用，请在高级 YAML 中编辑）。`);
  }
  const clashIndex = findIndex(targetName);
  if (clashIndex !== -1 && clashIndex !== existingIndex) {
    throw new Error(`节点名称「${targetName}」已存在。`);
  }

  let entry: YAMLMap;
  if (existingIndex >= 0) {
    const existingItem = proxies.items[existingIndex];
    assertNoSharedAnchors(existingItem, referencedAnchors, `节点「${originalName}」`);
    if (!isMap(existingItem)) {
      throw new Error(`节点「${originalName}」不是标准对象结构。`);
    }
    const existingType = asString(existingItem.get("type"), "").toLowerCase();
    if (existingType && !EDITABLE_PROXY_TYPES.has(existingType)) {
      throw new Error(
        `节点「${originalName}」类型为 ${existingType}，不支持结构化修改，请在「高级：YAML 与备份」中编辑。`,
      );
    }
    entry = existingItem;
  } else {
    entry = doc.createNode({}) as YAMLMap;
  }

  entry.set("name", targetName);
  entry.set("type", input.type);
  entry.set("server", input.server.trim());
  entry.set("port", input.port);

  if (input.username !== undefined) {
    setOrDelete(entry, "username", input.username.trim());
  }
  if (input.clearPassword) {
    entry.delete("password");
  } else if (input.password !== undefined && input.password !== "") {
    entry.set("password", input.password);
  }
  if (input.dialerProxy !== undefined) {
    const existingDialer = asString(entry.get("dialer-proxy"), "");
    if (input.dialerProxy === existingDialer) {
      // Preserve unchanged dialer-proxy reference verbatim (never silently trim whitespace-padded refs).
    } else if (input.dialerProxy !== input.dialerProxy.trim()) {
      throw new Error(
        `dialer-proxy 引用名称「${input.dialerProxy}」包含首尾空白字符，请在「高级：YAML 与备份」中编辑。`,
      );
    } else {
      assertNotMaskedPlaceholderCollision(
        input.dialerProxy,
        [...allNames.proxies, ...allNames.groups],
        redactionMap,
        "dialer-proxy 引用",
      );
      setOrDelete(entry, "dialer-proxy", input.dialerProxy);
    }
  }
  if (input.tls !== undefined) {
    if (input.tls) entry.set("tls", true);
    else entry.delete("tls");
  }
  if (input.udp !== undefined) {
    entry.set("udp", input.udp);
  }
  if (input.skipCertVerify !== undefined) {
    if (input.skipCertVerify) entry.set("skip-cert-verify", true);
    else entry.delete("skip-cert-verify");
  }

  if (existingIndex === -1) {
    proxies.add(entry);
  }
  if (originalName && originalName !== targetName) {
    renameReferences(doc, root, referencedAnchors, originalName, targetName, "proxy-or-group", extraRedactions);
  }

  return doc.toString();
}

export function mutateDeleteProxy(
  raw: string,
  name: string,
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  validateStructuredTargetName(name, "节点");
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  assertNoMergeInheritance(root, "配置根节点");
  assertNoNestedOrSubRuleReferences(doc, "TARGET", name, "删除", extraRedactions);
  const refsView = collectUnredactedReferences(doc);
  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const safeLabel = (val: string) => sanitizeTextWithRedactions(val, redactionMap);

  const refs: string[] = [];
  for (const listener of refsView.listeners) {
    if (listener.proxy === name) refs.push(`端口 ${safeLabel(listener.name)}`);
  }
  for (const proxy of refsView.proxies) {
    if (proxy.name !== name && proxy.dialerProxy === name) {
      refs.push(`节点 ${safeLabel(proxy.name)} 的 dialer-proxy`);
    }
  }
  for (const group of refsView.groups) {
    if (group.proxies.includes(name)) refs.push(`代理组 ${safeLabel(group.name)}`);
  }
  for (const provider of refsView.providers) {
    if (provider.proxy === name) refs.push(`订阅 ${safeLabel(provider.name)} 的 proxy`);
  }
  for (const rp of refsView.ruleProviders) {
    if (rp.proxy === name) refs.push(`规则集 ${safeLabel(rp.name)} 的 proxy`);
  }
  for (const rule of refsView.rules) {
    if (rule.target === name) {
      refs.push(`分流规则 #${rule.index + 1}`);
      break;
    }
  }
  if (refs.length > 0) {
    throw new Error(`静态节点「${safeLabel(name)}」仍被引用（${refs.join("、")}），请先解除引用再删除。`);
  }

  const proxies = requireExistingSeqSection(doc, root, referencedAnchors, "proxies");
  assertNotMaskedPlaceholderCollision(
    name,
    collectAllRawEntityNames(doc).proxies,
    redactionMap,
    "节点",
  );
  const idx = proxies.items.findIndex(
    (item) => isMap(item) && asString(asRecord(item.toJS(doc))["name"]) === name,
  );
  if (idx === -1) throw new Error(`未找到静态节点：${name}`);

  const targetItem = proxies.items[idx];
  assertNoSharedAnchors(targetItem, referencedAnchors, `节点「${name}」`);
  if (isMap(targetItem)) {
    const existingType = asString(targetItem.get("type"), "").toLowerCase();
    if (existingType && !EDITABLE_PROXY_TYPES.has(existingType)) {
      throw new Error(
        `节点「${name}」类型为 ${existingType}，受只读保护不可通过结构化界面删除，请在高级 YAML 中编辑。`,
      );
    }
  }

  proxies.delete(idx);
  return doc.toString();
}

export function mutateUpsertListener(
  raw: string,
  input: {
    originalName?: string;
    name: string;
    type: "mixed" | "http" | "socks";
    listen: string;
    port: number;
    proxy?: string;
    rule?: string;
    udp?: boolean;
    localIsolation?: boolean;
  },
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  const listeners = ensureSeqSection(doc, root, referencedAnchors, "listeners");
  const originalName = validateStructuredOriginalName(input.originalName, "监听端口");
  const targetName = validateStructuredTargetName(input.name, "监听端口");

  const findIndex = (name: string) =>
    listeners.items.findIndex(
      (item) => isMap(item) && asString(asRecord(item.toJS(doc))["name"]) === name,
    );

  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const allNames = collectAllRawEntityNames(doc);
  if (originalName) {
    assertNotMaskedPlaceholderCollision(originalName, allNames.listeners, redactionMap, "监听端口");
  }
  assertNotMaskedPlaceholderCollision(targetName, allNames.listeners, redactionMap, "监听端口");
  const existingIndex = originalName ? findIndex(originalName) : -1;
  if (originalName && existingIndex === -1) {
    throw new Error(`未找到待编辑的监听端口「${originalName}」。`);
  }
  const clashIndex = findIndex(targetName);
  if (clashIndex !== -1 && clashIndex !== existingIndex) {
    throw new Error(`监听端口名称「${targetName}」已存在。`);
  }

  const mixedPort = asNumberOrNull(root.get("mixed-port"));
  if (mixedPort === input.port) {
    throw new Error(`端口 ${input.port} 与全局 mixed-port 冲突。`);
  }
  for (let i = 0; i < listeners.items.length; i += 1) {
    if (i === existingIndex) continue;
    const item = listeners.items[i];
    if (isMap(item) && asNumberOrNull(item.get("port")) === input.port) {
      const conflictName = sanitizeTextWithRedactions(
        asString(asRecord(item.toJS(doc))["name"]),
        redactionMap,
      );
      throw new Error(`端口 ${input.port} 已被监听端口「${conflictName}」占用。`);
    }
  }

  let entry: YAMLMap;
  if (existingIndex >= 0) {
    const existingItem = listeners.items[existingIndex];
    assertNoSharedAnchors(existingItem, referencedAnchors, `监听器「${originalName}」`);
    if (!isMap(existingItem)) throw new Error(`监听器「${originalName}」结构异常。`);
    const existingType = asString(existingItem.get("type"), "").toLowerCase();
    if (existingType && !EDITABLE_LISTENER_TYPES.has(existingType)) {
      throw new Error(
        `监听器「${originalName}」类型为 ${existingType}，不支持结构化修改，请在高级 YAML 中编辑。`,
      );
    }
    entry = existingItem;
  } else {
    entry = doc.createNode({}) as YAMLMap;
  }

  entry.set("name", targetName);
  entry.set("type", input.type);
  if (input.localIsolation === true) {
    entry.set("listen", "127.0.0.2");
    entry.set("port", input.port);
    entry.set("udp", false);
    entry.set("certificate", "./local-access/server.pem");
    entry.set("private-key", "./local-access/server.key");
    entry.set("client-auth-cert", "./local-access/client.pem");
    entry.set("x-client-listen", "127.0.0.1");
  } else if (input.localIsolation === false) {
    entry.set("listen", input.listen.trim() === "127.0.0.2" ? "127.0.0.1" : input.listen.trim());
    entry.set("port", input.port);
    entry.delete("certificate");
    entry.delete("private-key");
    entry.delete("client-auth-cert");
    entry.delete("client-auth-type");
    entry.delete("x-client-listen");
    if (input.udp !== undefined) {
      entry.set("udp", input.udp);
    }
  } else {
    entry.set("listen", input.listen.trim());
    entry.set("port", input.port);
    if (input.udp !== undefined) {
      entry.set("udp", input.udp);
    }
  }
  if (input.proxy !== undefined) {
    const existingProxy = asString(entry.get("proxy"), "");
    if (input.proxy === existingProxy) {
      // Preserve unchanged listener proxy reference verbatim.
    } else if (input.proxy !== input.proxy.trim()) {
      throw new Error(
        `端口绑定目标「${input.proxy}」包含首尾空白字符，请在「高级：YAML 与备份」中编辑。`,
      );
    } else {
      assertNotMaskedPlaceholderCollision(
        input.proxy,
        [...allNames.proxies, ...allNames.groups],
        redactionMap,
        "端口绑定目标",
      );
      setOrDelete(entry, "proxy", input.proxy);
    }
  }
  if (input.rule !== undefined) {
    const existingRule = asString(entry.get("rule"), "");
    if (input.rule === existingRule) {
      // Preserve unchanged listener rule reference verbatim.
    } else if (input.rule !== input.rule.trim()) {
      throw new Error(
        `端口绑定规则集「${input.rule}」包含首尾空白字符，请在「高级：YAML 与备份」中编辑。`,
      );
    } else {
      assertNotMaskedPlaceholderCollision(
        input.rule,
        allNames.subRules,
        redactionMap,
        "端口绑定子规则集",
      );
      setOrDelete(entry, "rule", input.rule);
    }
  }

  if (existingIndex === -1) {
    listeners.add(entry);
  }
  if (originalName && originalName !== targetName) {
    renameReferences(doc, root, referencedAnchors, originalName, targetName, "listener", extraRedactions);
  }
  return doc.toString();
}

/**
 * Enable or disable Linux per-UID gate + backend mTLS isolation across all editable listeners
 * (and migrate global `mixed-port` into an isolated `general` listener when enabling).
 */
export function mutateSetAllLocalIsolation(
  raw: string,
  opts: { enable: boolean; generatedSecret?: string },
): string {
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  assertNoMergeInheritance(root, "配置根节点");
  const listeners = ensureSeqSection(doc, root, referencedAnchors, "listeners");

  if (opts.enable) {
    const mixedPortNode = root.get("mixed-port", true);
    const mixedPortVal = asNumberOrNull(root.get("mixed-port"));
    if (mixedPortVal !== null && mixedPortVal >= 1 && mixedPortVal <= 65535) {
      if (mixedPortNode) {
        assertNoSharedAnchors(mixedPortNode, referencedAnchors, "mixed-port");
      }
      const existingPortHit = listeners.items.some(
        (item) => isMap(item) && asNumberOrNull(item.get("port")) === mixedPortVal,
      );
      root.delete("mixed-port");
      if (!existingPortHit) {
        const existingNames = new Set(
          listeners.items
            .map((item) => (isMap(item) ? asString(asRecord(item.toJS(doc))["name"]) : ""))
            .filter(Boolean),
        );
        let genName = "general";
        let suffix = 2;
        while (existingNames.has(genName)) {
          genName = `general-${suffix}`;
          suffix += 1;
        }
        const genEntry = doc.createNode({
          name: genName,
          type: "mixed",
          listen: "127.0.0.2",
          port: mixedPortVal,
          udp: false,
          certificate: "./local-access/server.pem",
          "private-key": "./local-access/server.key",
          "client-auth-cert": "./local-access/client.pem",
          "x-client-listen": "127.0.0.1",
        }) as YAMLMap;
        listeners.items.unshift(genEntry);
      }
    }

    let enabledCount = 0;
    for (const item of listeners.items) {
      if (!isMap(item)) continue;
      const lType = asString(item.get("type"), "mixed").toLowerCase();
      if (!EDITABLE_LISTENER_TYPES.has(lType)) continue;
      const lName = asString(asRecord(item.toJS(doc))["name"], "listener");
      assertNoSharedAnchors(item, referencedAnchors, `监听器「${lName}」`);
      item.set("listen", "127.0.0.2");
      item.set("udp", false);
      item.set("certificate", "./local-access/server.pem");
      item.set("private-key", "./local-access/server.key");
      item.set("client-auth-cert", "./local-access/client.pem");
      item.set("x-client-listen", "127.0.0.1");
      enabledCount += 1;
    }
    if (enabledCount === 0) {
      throw new Error("未找到可开启隔离的 mixed/http/socks 监听端口，请先添加一个端口。");
    }

    const existingSecret = asString(root.get("secret"), "").trim();
    if (!existingSecret && opts.generatedSecret) {
      root.set("secret", opts.generatedSecret);
    }
  } else {
    for (const item of listeners.items) {
      if (!isMap(item)) continue;
      const hasClientListen = Boolean(asString(item.get("x-client-listen"), "").trim());
      const hasClientCert = Boolean(asString(item.get("client-auth-cert"), "").trim());
      if (!hasClientListen && !hasClientCert) continue;
      const lName = asString(asRecord(item.toJS(doc))["name"], "listener");
      assertNoSharedAnchors(item, referencedAnchors, `监听器「${lName}」`);
      const restoredListen = asString(item.get("x-client-listen"), "").trim() || "127.0.0.1";
      item.set("listen", restoredListen);
      item.delete("certificate");
      item.delete("private-key");
      item.delete("client-auth-cert");
      item.delete("client-auth-type");
      item.delete("x-client-listen");
    }
  }

  return doc.toString();
}

export function mutateDeleteListener(
  raw: string,
  name: string,
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  validateStructuredTargetName(name, "监听端口");
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  assertNoMergeInheritance(root, "配置根节点");
  assertNoNestedOrSubRuleReferences(doc, "IN-NAME", name, "删除", extraRedactions);
  const refsView = collectUnredactedReferences(doc);
  const usedInRule = refsView.rules.find(
    (rule) => rule.type.toUpperCase() === "IN-NAME" && rule.payload === name,
  );
  if (usedInRule) {
    throw new Error(
      `监听端口「${name}」正被分流规则 #${usedInRule.index + 1}（IN-NAME）引用，请先修改或移除该规则。`,
    );
  }

  const listeners = requireExistingSeqSection(doc, root, referencedAnchors, "listeners");
  const redactionMap = computeRedactionMap(doc, extraRedactions);
  assertNotMaskedPlaceholderCollision(
    name,
    collectAllRawEntityNames(doc).listeners,
    redactionMap,
    "监听端口",
  );
  const idx = listeners.items.findIndex(
    (item) => isMap(item) && asString(asRecord(item.toJS(doc))["name"]) === name,
  );
  if (idx === -1) throw new Error(`未找到监听端口：${name}`);

  const targetItem = listeners.items[idx];
  assertNoSharedAnchors(targetItem, referencedAnchors, `监听器「${name}」`);
  if (isMap(targetItem)) {
    const existingType = asString(targetItem.get("type"), "").toLowerCase();
    if (existingType && !EDITABLE_LISTENER_TYPES.has(existingType)) {
      throw new Error(
        `监听器「${name}」类型为 ${existingType}，受只读保护不可通过结构化界面删除，请在高级 YAML 中编辑。`,
      );
    }
  }

  listeners.delete(idx);
  return doc.toString();
}

export function mutateUpsertGroup(
  raw: string,
  input: {
    originalName?: string;
    name: string;
    type: "select" | "url-test" | "fallback" | "load-balance";
    use?: string[];
    proxies?: string[];
    filter?: string;
    excludeFilter?: string;
    syncAutoGroup?: string;
    url?: string;
    interval?: number;
    timeout?: number;
    tolerance?: number;
    lazy?: boolean;
    hidden?: boolean;
  },
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  const groups = ensureSeqSection(doc, root, referencedAnchors, "proxy-groups");
  const originalName = validateStructuredOriginalName(input.originalName, "代理组");
  const targetName = validateStructuredTargetName(input.name, "代理组");

  const findIndex = (name: string) =>
    groups.items.findIndex(
      (item) => isMap(item) && asString(asRecord(item.toJS(doc))["name"]) === name,
    );
  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const allNames = collectAllRawEntityNames(doc);
  if (originalName) {
    assertNotMaskedPlaceholderCollision(originalName, allNames.groups, redactionMap, "代理组");
  }
  assertNotMaskedPlaceholderCollision(targetName, allNames.groups, redactionMap, "代理组");
  const existingIndex = originalName ? findIndex(originalName) : -1;
  if (originalName && existingIndex === -1) {
    throw new Error(`未找到待编辑的代理组「${originalName}」。`);
  }
  const clashIndex = findIndex(targetName);
  if (clashIndex !== -1 && clashIndex !== existingIndex) {
    throw new Error(`代理组名称「${targetName}」已存在。`);
  }

  let entry: YAMLMap;
  if (existingIndex >= 0) {
    const existingItem = groups.items[existingIndex];
    assertNoSharedAnchors(existingItem, referencedAnchors, `代理组「${originalName}」`);
    if (!isMap(existingItem)) throw new Error(`代理组「${originalName}」结构异常。`);
    const existingType = asString(existingItem.get("type"), "").toLowerCase();
    if (existingType && !EDITABLE_GROUP_TYPES.has(existingType)) {
      throw new Error(
        `代理组「${originalName}」类型为 ${existingType}，不支持结构化修改，请在高级 YAML 中编辑。`,
      );
    }
    entry = existingItem;
  } else {
    entry = doc.createNode({}) as YAMLMap;
  }

  const resolvedEntry = asRecord(entry.toJS(doc));
  const effectiveUse =
    input.use !== undefined ? input.use : asStringArray(resolvedEntry["use"]);
  const effectiveProxies =
    input.proxies !== undefined ? input.proxies : asStringArray(resolvedEntry["proxies"]);
  if (effectiveUse.length === 0 && effectiveProxies.length === 0) {
    throw new Error("代理组至少需要绑定一个订阅（use）或静态成员（proxies）。");
  }

  entry.set("name", targetName);
  entry.set("type", input.type);

  if (input.use !== undefined) {
    const existingUseNode = entry.get("use", true);
    if (seqMatchesStrings(existingUseNode, input.use)) {
      // Preserve existing AST sequence and any attached comments (including `use: [] # comment`).
    } else {
      // R14-H1: Reject structured `use` replacement when existing group references protected providers.
      const existingRawUse = asStringArray(resolvedEntry["use"]);
      if (
        existingIndex >= 0 &&
        existingRawUse.some((ref) => isProtectedProviderRef(ref, allNames.providers, redactionMap))
      ) {
        throw new Error(
          `代理组「${sanitizeTextWithRedactions(originalName ?? targetName, redactionMap)}」包含脱敏或受保护的订阅引用，不可通过结构化界面修改订阅列表，请在高级 YAML 中编辑。`,
        );
      }
      if (input.use.length === 0) {
        entry.delete("use");
      } else {
        for (const provRef of input.use) {
          assertNotMaskedPlaceholderCollision(provRef, allNames.providers, redactionMap, "代理组订阅引用");
        }
        entry.set("use", doc.createNode(input.use));
      }
    }
  }

  if (input.proxies !== undefined) {
    const existingProxiesNode = entry.get("proxies", true);
    if (seqMatchesStrings(existingProxiesNode, input.proxies)) {
      // Preserve existing AST sequence and any attached comments (including `proxies: [] # comment`).
    } else if (input.proxies.length === 0) {
      entry.delete("proxies");
    } else {
      for (const memberRef of input.proxies) {
        assertNotMaskedPlaceholderCollision(
          memberRef,
          [...allNames.proxies, ...allNames.groups],
          redactionMap,
          "代理组成员引用",
        );
      }
      entry.set("proxies", doc.createNode(input.proxies));
    }
  }

  if (input.filter !== undefined) setOrDelete(entry, "filter", input.filter);
  if (input.excludeFilter !== undefined) {
    setOrDelete(entry, "exclude-filter", input.excludeFilter);
  }

  if (input.type !== "select") {
    if (input.url?.trim()) {
      entry.set("url", input.url.trim());
    } else if (!asString(entry.get("url"), "").trim()) {
      entry.set("url", "https://www.gstatic.com/generate_204");
    }
    if (input.interval !== undefined) {
      entry.set("interval", input.interval);
    } else if (asNumberOrNull(entry.get("interval")) === null) {
      entry.set("interval", 300);
    }
    if (input.timeout !== undefined) entry.set("timeout", input.timeout);
    if (input.type === "url-test" && input.tolerance !== undefined) {
      entry.set("tolerance", input.tolerance);
    }
    if (input.lazy !== undefined) entry.set("lazy", input.lazy);
  }
  if (input.hidden !== undefined) {
    if (input.hidden) entry.set("hidden", true);
    else entry.delete("hidden");
  }

  if (existingIndex === -1) {
    groups.add(entry);
  }

  // Sync companion nested auto-select (url-test) group when updating a select group's subscription sources/filter.
  const syncAutoGroupName = validateStructuredOriginalName(input.syncAutoGroup, "自动优选代理组");
  if (syncAutoGroupName) {
    assertNotMaskedPlaceholderCollision(syncAutoGroupName, allNames.groups, redactionMap, "自动优选代理组");
    const safeAutoLabel = sanitizeTextWithRedactions(syncAutoGroupName, redactionMap);
    if (
      syncAutoGroupName === targetName ||
      input.type !== "select" ||
      !effectiveProxies.includes(syncAutoGroupName)
    ) {
      throw new Error(`自动优选代理组「${safeAutoLabel}」必须是当前手动选择组的直属成员。`);
    }
    const rawDataForSync = asRecord(doc.toJS());
    const rawGroupsForSync = Array.isArray(rawDataForSync["proxy-groups"])
      ? rawDataForSync["proxy-groups"].map((g) => asRecord(g))
      : [];
    const directAutoNames = new Set<string>();
    for (const memberName of effectiveProxies) {
      for (const candidate of rawGroupsForSync) {
        const candType = asString(candidate["type"]).toLowerCase();
        if (
          asString(candidate["name"]) === memberName &&
          (candType === "url-test" || candType === "fallback")
        ) {
          directAutoNames.add(memberName);
        }
      }
    }
    if (directAutoNames.size > 1) {
      throw new Error("当前手动选择组包含多个自动测速子组，无法自动同步指定子组。");
    }
    if (isGroupSharedOutsideParent(rawDataForSync, targetName, syncAutoGroupName)) {
      throw new Error(
        `自动优选代理组「${safeAutoLabel}」同时被其他策略或子规则引用，无法自动同步修改。`,
      );
    }
    const autoIdx = findIndex(syncAutoGroupName);
    if (autoIdx === -1) {
      throw new Error(`未找到待同步的自动优选代理组「${safeAutoLabel}」。`);
    }
    const autoItem = groups.items[autoIdx];
    assertNoSharedAnchors(autoItem, referencedAnchors, `自动优选代理组「${safeAutoLabel}」`);
    if (!isMap(autoItem)) {
      throw new Error(`自动优选代理组「${safeAutoLabel}」结构异常。`);
    }
    const autoType = asString(autoItem.get("type"), "").toLowerCase();
    if (autoType !== "url-test" && autoType !== "fallback") {
      throw new Error(`代理组「${safeAutoLabel}」类型为 ${autoType}，不支持作为自动优选子组同步。`);
    }
    const resolvedAuto = asRecord(autoItem.toJS(doc));
    const nextAutoUse = input.use !== undefined ? input.use : asStringArray(resolvedAuto["use"]);
    const existingAutoProxies = asStringArray(resolvedAuto["proxies"]);
    if (nextAutoUse.length === 0 && existingAutoProxies.length === 0) {
      throw new Error(`自动优选代理组「${safeAutoLabel}」至少需要绑定一个订阅或静态成员。`);
    }
    if (input.use !== undefined) {
      const existingAutoUseNode = autoItem.get("use", true);
      if (seqMatchesStrings(existingAutoUseNode, input.use)) {
        // Preserve AST sequence & comments.
      } else {
        // R14-H2: Never overwrite a companion auto group's protected subscription memberships.
        const existingAutoRawUse = asStringArray(resolvedAuto["use"]);
        if (
          existingAutoRawUse.some((ref) =>
            isProtectedProviderRef(ref, allNames.providers, redactionMap),
          )
        ) {
          throw new Error(
            `自动优选代理组「${safeAutoLabel}」包含脱敏或受保护的订阅引用，不可通过自动同步覆盖其订阅列表，请在高级 YAML 中编辑。`,
          );
        }
        if (input.use.length === 0) {
          autoItem.delete("use");
        } else {
          for (const provRef of input.use) {
            assertNotMaskedPlaceholderCollision(provRef, allNames.providers, redactionMap, "代理组订阅引用");
          }
          autoItem.set("use", doc.createNode(input.use));
        }
      }
    }
    if (input.filter !== undefined) setOrDelete(autoItem, "filter", input.filter);
    if (input.excludeFilter !== undefined) {
      setOrDelete(autoItem, "exclude-filter", input.excludeFilter);
    }
  }

  if (originalName && originalName !== targetName) {
    renameReferences(doc, root, referencedAnchors, originalName, targetName, "proxy-or-group", extraRedactions);
  }

  return doc.toString();
}

export function mutateDeleteGroup(
  raw: string,
  name: string,
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  validateStructuredTargetName(name, "代理组");
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  assertNoMergeInheritance(root, "配置根节点");
  assertNoNestedOrSubRuleReferences(doc, "TARGET", name, "删除", extraRedactions);
  const refsView = collectUnredactedReferences(doc);
  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const safeLabel = (val: string) => sanitizeTextWithRedactions(val, redactionMap);

  const refs: string[] = [];
  for (const listener of refsView.listeners) {
    if (listener.proxy === name) refs.push(`端口 ${safeLabel(listener.name)}`);
  }
  for (const proxy of refsView.proxies) {
    if (proxy.dialerProxy === name) refs.push(`节点 ${safeLabel(proxy.name)} 的 dialer-proxy`);
  }
  for (const group of refsView.groups) {
    if (group.name !== name && group.proxies.includes(name)) refs.push(`代理组 ${safeLabel(group.name)}`);
  }
  for (const provider of refsView.providers) {
    if (provider.proxy === name) refs.push(`订阅 ${safeLabel(provider.name)} 的 proxy`);
  }
  for (const rp of refsView.ruleProviders) {
    if (rp.proxy === name) refs.push(`规则集 ${safeLabel(rp.name)} 的 proxy`);
  }
  for (const rule of refsView.rules) {
    if (rule.target === name) {
      refs.push(`分流规则 #${rule.index + 1}`);
      break;
    }
  }
  if (refs.length > 0) {
    throw new Error(`代理组「${safeLabel(name)}」仍被引用（${refs.join("、")}），请先解除引用再删除。`);
  }

  const groups = requireExistingSeqSection(doc, root, referencedAnchors, "proxy-groups");
  assertNotMaskedPlaceholderCollision(
    name,
    collectAllRawEntityNames(doc).groups,
    redactionMap,
    "代理组",
  );
  const idx = groups.items.findIndex(
    (item) => isMap(item) && asString(asRecord(item.toJS(doc))["name"]) === name,
  );
  if (idx === -1) throw new Error(`未找到代理组：${name}`);

  const targetItem = groups.items[idx];
  assertNoSharedAnchors(targetItem, referencedAnchors, `代理组「${name}」`);
  if (isMap(targetItem)) {
    const existingType = asString(targetItem.get("type"), "").toLowerCase();
    if (existingType && !EDITABLE_GROUP_TYPES.has(existingType)) {
      throw new Error(
        `代理组「${name}」类型为 ${existingType}，受只读保护不可通过结构化界面删除，请在高级 YAML 中编辑。`,
      );
    }
  }

  groups.delete(idx);
  return doc.toString();
}

export function mutateRules(
  raw: string,
  rules: string[],
  sourceIndices?: Array<number | null>,
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  for (let i = 0; i < rules.length; i += 1) {
    const line = rules[i];
    if (!line || !line.trim()) {
      throw new Error(`分流规则 #${i + 1} 不能为空。`);
    }
  }
  const cleaned = rules;
  if (cleaned.length === 0) {
    throw new Error("分流规则列表不能为空，至少保留一条 MATCH 兜底规则。");
  }
  if (sourceIndices && sourceIndices.length !== cleaned.length) {
    throw new Error("规则来源索引与规则数量不一致。");
  }

  const existingSeq = ensureSeqSection(doc, root, referencedAnchors, "rules");

  // R3-H4 & R11-M2: Reject alias-backed or non-scalar rule AST items and track exact per-occurrence
  // counts so duplicate newly-inserted padded rules cannot ride on an existing padded rule's exemption.
  const existingCounts = new Map<string, number>();
  for (let i = 0; i < existingSeq.items.length; i += 1) {
    const item = existingSeq.items[i];
    if (!isScalar(item) || typeof item.value !== "string") {
      throw new Error(
        `分流规则 #${i + 1} 使用了 YAML 别名或非文本节点，受只读保护请在高级 YAML 中编辑。`,
      );
    }
    existingCounts.set(item.value, (existingCounts.get(item.value) ?? 0) + 1);
  }

  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const allNames = collectAllRawEntityNames(doc);

  // R10-H3, R11-H1 & R11-M2: Resolve unchanged masked display rules back to their original disk line
  // via sourceIndices and track exactly which submitted rows correspond to preserved disk occurrences.
  const preservedFlags: boolean[] = [];
  const usedCheckIndices = new Set<number>();
  const remainingUnindexedCounts = new Map(existingCounts);
  const effectiveLines = cleaned.map((line, i) => {
    if (sourceIndices) {
      const srcIdx = sourceIndices[i];
      if (
        srcIdx !== null &&
        srcIdx >= 0 &&
        srcIdx < existingSeq.items.length &&
        !usedCheckIndices.has(srcIdx)
      ) {
        const existingNode = existingSeq.items[srcIdx];
        if (isScalar(existingNode) && typeof existingNode.value === "string") {
          const prevLine = existingNode.value;
          const maskedPrev = redactRuleStringByEntities(prevLine, redactionMap);
          if (line === prevLine) {
            usedCheckIndices.add(srcIdx);
            preservedFlags.push(true);
            return prevLine;
          }
          if (maskedPrev.masked && line === maskedPrev.text) {
            usedCheckIndices.add(srcIdx);
            preservedFlags.push(true);
            return prevLine;
          }
        }
      }
      preservedFlags.push(false);
      return line;
    }

    const rem = remainingUnindexedCounts.get(line) ?? 0;
    if (rem > 0) {
      remainingUnindexedCounts.set(line, rem - 1);
      preservedFlags.push(true);
    } else {
      preservedFlags.push(false);
    }
    return line;
  });

  // R8-H3, R9-M1, R10-H5 & R11-M2: Validate every newly added or edited rule (including duplicates of padded rules).
  for (let i = 0; i < effectiveLines.length; i += 1) {
    if (preservedFlags[i]) continue;
    const line = effectiveLines[i];
    if (line !== line.trim()) {
      throw new Error(`分流规则 #${i + 1} 包含首尾空白字符，请在高级 YAML 中编辑。`);
    }
    const rawParts = line.split(",");
    if (rawParts.some((part) => part !== part.trim())) {
      throw new Error(
        `分流规则 #${i + 1} 的规则字段包含首尾空白字符，请在高级 YAML 中编辑。`,
      );
    }
    const parsed = parseRuleString(line, i);
    if (parsed.target) {
      assertNotMaskedPlaceholderCollision(
        parsed.target,
        [...allNames.proxies, ...allNames.groups],
        redactionMap,
        `规则 #${i + 1} 目标策略`,
      );
    }
    if (parsed.type.toUpperCase() === "IN-NAME" && parsed.payload) {
      assertNotMaskedPlaceholderCollision(
        parsed.payload,
        allNames.listeners,
        redactionMap,
        `规则 #${i + 1} IN-NAME`,
      );
    }
    if (parsed.type.toUpperCase() === "RULE-SET" && parsed.payload) {
      assertNotMaskedPlaceholderCollision(
        parsed.payload,
        allNames.ruleProviders,
        redactionMap,
        `规则 #${i + 1} RULE-SET`,
      );
    }
  }

  // R2-H4, R9-M1, R10-H3 & R11-H1: Protect complex, padded, and entity-masked read-only rules.
  const protectedCounts = new Map<string, number>();
  for (let i = 0; i < existingSeq.items.length; i += 1) {
    const item = existingSeq.items[i];
    const line = isScalar(item) ? String(item.value ?? "") : "";
    if (!line.trim()) continue;
    const maskedLine = redactRuleStringByEntities(line, redactionMap);
    if (!parseRuleString(line, i).editable || maskedLine.masked) {
      protectedCounts.set(line, (protectedCounts.get(line) ?? 0) + 1);
    }
  }
  if (protectedCounts.size > 0) {
    const nextCounts = new Map<string, number>();
    for (const line of effectiveLines) {
      nextCounts.set(line, (nextCounts.get(line) ?? 0) + 1);
    }
    for (const [protectedLine, requiredCount] of protectedCounts.entries()) {
      if ((nextCounts.get(protectedLine) ?? 0) < requiredCount) {
        const safeLine = redactRuleStringByEntities(protectedLine, redactionMap).text;
        throw new Error(
          `受保护规则「${safeLine}」受只读保护，不可通过结构化界面修改或删除，请在高级 YAML 中编辑。`,
        );
      }
    }
  }

  // R2-M1: Preserve AST scalar identity & inline comments for edited, reordered, and duplicate rules.
  if (sourceIndices) {
    const usedIndices = new Set<number>();
    const nextItems: ParsedNode[] = [];
    for (let i = 0; i < effectiveLines.length; i += 1) {
      const line = effectiveLines[i];
      const srcIdx = sourceIndices[i];
      if (
        srcIdx !== null &&
        srcIdx >= 0 &&
        srcIdx < existingSeq.items.length &&
        !usedIndices.has(srcIdx)
      ) {
        usedIndices.add(srcIdx);
        const existingNode = existingSeq.items[srcIdx];
        if (isScalar(existingNode)) {
          const prevLine = String(existingNode.value ?? "");
          if (prevLine !== line) {
            assertNoSharedAnchors(existingNode, referencedAnchors, `规则 #${srcIdx + 1}`);
            existingNode.value = line;
          }
          nextItems.push(existingNode as ParsedNode);
          continue;
        }
      }
      nextItems.push(doc.createNode(line) as ParsedNode);
    }
    for (let idx = 0; idx < existingSeq.items.length; idx += 1) {
      if (!usedIndices.has(idx)) {
        assertNoSharedAnchors(existingSeq.items[idx], referencedAnchors, `规则 #${idx + 1}`);
      }
    }
    existingSeq.items = nextItems;
    return doc.toString();
  }

  // Fallback when sourceIndices is omitted: reuse matching scalar AST nodes in order.
  const pool = new Map<string, ParsedNode[]>();
  for (const item of existingSeq.items) {
    if (isScalar(item) && typeof item.value === "string") {
      const key = item.value;
      const bucket = pool.get(key) ?? [];
      bucket.push(item as ParsedNode);
      pool.set(key, bucket);
    }
  }

  const nextItems: ParsedNode[] = [];
  for (const line of effectiveLines) {
    const bucket = pool.get(line);
    if (bucket && bucket.length > 0) {
      nextItems.push(bucket.shift()!);
    } else {
      nextItems.push(doc.createNode(line) as ParsedNode);
    }
  }
  for (const leftoverBucket of pool.values()) {
    for (const removedNode of leftoverBucket) {
      assertNoSharedAnchors(removedNode, referencedAnchors, "被删除的规则");
    }
  }

  existingSeq.items = nextItems;
  return doc.toString();
}

export function mutateUpsertRuleProvider(
  raw: string,
  input: {
    originalName?: string;
    name: string;
    type: "http" | "file";
    behavior: "domain" | "ipcidr" | "classical";
    format?: "yaml" | "text" | "mrs";
    url?: string;
    path?: string;
    interval?: number;
  },
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  const map = ensureMapSection(doc, root, referencedAnchors, "rule-providers");
  const originalName = validateStructuredOriginalName(input.originalName, "规则集");
  const targetName = validateStructuredTargetName(input.name, "规则集");

  const redactionMap = computeRedactionMap(doc, extraRedactions);
  const allRuleProviders = collectAllRawEntityNames(doc).ruleProviders;
  if (originalName) {
    assertNotMaskedPlaceholderCollision(originalName, allRuleProviders, redactionMap, "规则集");
  }
  assertNotMaskedPlaceholderCollision(targetName, allRuleProviders, redactionMap, "规则集");

  if (!originalName && mapHasResolvedKey(doc, map, targetName)) {
    throw new Error(`规则集「${targetName}」已存在。`);
  }
  if (originalName && originalName !== targetName && mapHasResolvedKey(doc, map, targetName)) {
    throw new Error(`无法重命名：规则集「${targetName}」已存在。`);
  }

  const existingPair = originalName ? findMapPairByKey(map, originalName) : undefined;
  const existing = existingPair?.value;
  if (originalName && existing === undefined) {
    throw new Error(`未找到待编辑的规则集「${originalName}」。`);
  }
  if (existingPair) {
    assertNoSharedAnchors(existingPair.key, referencedAnchors, `规则集「${originalName}」`);
    assertNoSharedAnchors(existingPair.value, referencedAnchors, `规则集「${originalName}」`);
  }
  const entry = isMap(existing) ? existing : (doc.createNode({}) as YAMLMap);

  const existingPaths = new Set<string>();
  for (const pair of map.items) {
    const k = isScalar(pair.key) ? String(pair.key.value ?? "") : "";
    if (k === originalName) continue;
    if (isMap(pair.value)) {
      const p = asString(pair.value.get("path"), "").trim();
      if (p) existingPaths.add(p);
    }
  }

  const ext = input.format === "mrs" ? "mrs" : input.format === "text" ? "txt" : "yaml";
  const pathVal =
    input.path?.trim() ||
    asString(entry.get("path"), "").trim() ||
    generateSafeProviderPath("./rules", targetName, ext, existingPaths);
  if (existingPaths.has(pathVal)) {
    throw new Error(`规则集缓存路径「${pathVal}」已被其他规则集占用。`);
  }

  entry.set("type", input.type);
  entry.set("behavior", input.behavior);
  if (input.format) entry.set("format", input.format);

  if (input.type === "http") {
    const urlVal = input.url?.trim() || asString(entry.get("url"), "");
    if (!urlVal) throw new Error("HTTP 规则集需要填写 URL。");
    entry.set("url", urlVal);
    entry.set("interval", input.interval ?? (asNumberOrNull(entry.get("interval")) ?? 86400));
  } else {
    entry.delete("url");
    entry.delete("interval");
  }

  entry.set("path", pathVal);

  if (originalName && originalName !== targetName) {
    map.delete(originalName);
    map.set(targetName, entry);
    renameReferences(doc, root, referencedAnchors, originalName, targetName, "rule-provider", extraRedactions);
  } else {
    map.set(targetName, entry);
  }
  return doc.toString();
}

export function mutateDeleteRuleProvider(
  raw: string,
  name: string,
  extraRedactions?: ReadonlyMap<string, string>,
): string {
  validateStructuredTargetName(name, "规则集");
  const { doc, root, referencedAnchors } = parseEditableDocument(raw);
  assertNoMergeInheritance(root, "配置根节点");
  assertNoNestedOrSubRuleReferences(doc, "RULE-SET", name, "删除", extraRedactions);
  const refsView = collectUnredactedReferences(doc);
  const usedInRule = refsView.rules.find(
    (rule) => rule.type.toUpperCase() === "RULE-SET" && rule.payload === name,
  );
  if (usedInRule) {
    throw new Error(`规则集「${name}」正被分流规则 #${usedInRule.index + 1} 引用，请先移除对应规则。`);
  }
  const map = requireExistingMapSection(doc, root, referencedAnchors, "rule-providers");
  const redactionMap = computeRedactionMap(doc, extraRedactions);
  assertNotMaskedPlaceholderCollision(
    name,
    collectAllRawEntityNames(doc).ruleProviders,
    redactionMap,
    "规则集",
  );
  const existingPair = findMapPairResolved(doc, map, name, referencedAnchors, `规则集「${name}」`);
  if (!existingPair) {
    throw new Error(`未找到规则集：${name}`);
  }
  assertNoSharedAnchors(existingPair.value, referencedAnchors, `规则集「${name}」`);
  map.delete(name);
  return doc.toString();
}
