import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import {
  checkEgressRpc,
  deleteListenerRpc,
  manageLocalIsolationRpc,
  saveRulesRpc,
  selectProxyRpc,
  setModeRpc,
  testDelayRpc,
  upsertGroupRpc,
  upsertListenerRpc,
  type ChainSummary,
  type EgressCheckOutput,
  type ListenerView,
  type MihomoState,
  type ProxyGroupView,
  type RuleView,
} from "../shared/contracts.ts";
import {
  US_CMIN_FILTER,
  US_ONLY_FILTER,
  assessProviderFilterForUs,
  isSelectableEntityName,
  isUsOnlyGroupFilter,
} from "../shared/filters.ts";
import {
  ActionButton,
  Badge,
  Card,
  Chip,
  EmptyState,
  Field,
  SectionTitle,
  ToggleRow,
  delayColor,
  errorMessage,
} from "./styles.tsx";

const RULE_TYPES = [
  "DOMAIN-SUFFIX",
  "DOMAIN",
  "DOMAIN-KEYWORD",
  "IP-CIDR",
  "GEOIP",
  "IN-NAME",
  "RULE-SET",
  "MATCH",
] as const;

interface ListenerDraft {
  openedRevision: string;
  originalName?: string;
  name: string;
  type: "mixed" | "http" | "socks";
  listen: string;
  port: string;
  proxy: string;
  initialProxy: string;
  rule: string;
  initialRule: string;
  udp: boolean;
  localIsolation: boolean;
  initialLocalIsolation: boolean;
}

interface RuleDraft {
  openedRevision: string;
  editIndex: number | null;
  type: string;
  payload: string;
  target: string;
  noResolve: boolean;
  extraParams: string[];
  position: "before-match" | "top" | "bottom";
}

function composeRuleLine(draft: RuleDraft): string {
  const type = draft.type.trim();
  const target = draft.target;
  if (!type) throw new Error("请选择规则类型。");
  if (!target.trim()) throw new Error("请选择目标策略。");
  if (target !== target.trim() || target.includes(",")) {
    throw new Error("目标策略名称包含首尾空格或逗号，请在高级 YAML 中编辑。");
  }
  if (type.toUpperCase() === "MATCH") {
    const parts = ["MATCH", target, ...draft.extraParams.filter(Boolean)];
    return parts.join(",");
  }
  const payload = draft.payload;
  if (!payload.trim()) throw new Error("请填写匹配内容（如域名或 IP 段）。");
  if (payload !== payload.trim() || payload.includes(",")) {
    throw new Error("匹配内容包含首尾空格或逗号，请在高级 YAML 中编辑。");
  }
  const parts = [type, payload, target];
  if (draft.noResolve) parts.push("no-resolve");
  for (const extra of draft.extraParams) {
    const trimmed = extra.trim();
    if (trimmed && trimmed.toLowerCase() !== "no-resolve") parts.push(trimmed);
  }
  return parts.join(",");
}

export function PortsRulesTab({
  theme,
  state,
  canWrite,
  onRefresh,
  onGoConfig,
}: {
  theme: PluginTheme;
  state: MihomoState;
  canWrite: boolean;
  onRefresh: () => void;
  onGoConfig: () => void;
}) {
  const toast = useToast();
  const setMode = useRpc(setModeRpc);
  const checkEgress = useRpc(checkEgressRpc);
  const selectProxy = useRpc(selectProxyRpc);
  const testDelay = useRpc(testDelayRpc);
  const upsertGroup = useRpc(upsertGroupRpc);
  const upsertListener = useRpc(upsertListenerRpc);
  const deleteListener = useRpc(deleteListenerRpc);
  const manageLocalIsolation = useRpc(manageLocalIsolationRpc);
  const saveRules = useRpc(saveRulesRpc);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDisableIsolation, setConfirmDisableIsolation] = useState(false);
  const [egressResults, setEgressResults] = useState<Record<string, EgressCheckOutput>>({});
  const [confirmDeleteListener, setConfirmDeleteListener] = useState<{
    index: number;
    name: string;
    revision: string;
  } | null>(null);
  const [groupSourceDraft, setGroupSourceDraft] = useState<{
    groupName: string;
    openedRevision: string;
    use: string[];
    initialUse: string[];
    filter: string;
    initialFilter: string;
  } | null>(null);

  const listenerSessionRef = useRef(0);
  const ruleSessionRef = useRef(0);
  const groupSourceSessionRef = useRef(0);

  const [listenerModal, setListenerModal] = useState(false);
  const [listenerDraft, setListenerDraft] = useState<ListenerDraft>({
    openedRevision: "",
    name: "",
    type: "mixed",
    listen: "127.0.0.1",
    port: "27368",
    proxy: "",
    initialProxy: "",
    rule: "",
    initialRule: "",
    udp: true,
    localIsolation: true,
    initialLocalIsolation: true,
  });

  const [ruleModal, setRuleModal] = useState(false);
  const [ruleDraft, setRuleDraft] = useState<RuleDraft>({
    openedRevision: "",
    editIndex: null,
    type: "DOMAIN-SUFFIX",
    payload: "",
    target: "PROXY",
    noResolve: false,
    extraParams: [],
    position: "before-match",
  });

  const c = theme.colors;
  const activeMode = (state.live.mode ?? state.general.mode ?? "rule").toLowerCase();
  const proxyByName = new Map(state.proxies.map((p) => [p.name, p]));
  const groupByName = new Map(state.groups.map((g) => [g.name, g]));
  const listenerByName = new Map(state.listeners.map((l) => [l.name, l]));
  const selectableProviders = state.providers.filter((p) =>
    isSelectableEntityName(p.name, p.masked),
  );
  // R10-M3: Fingerprint all live group selections (via non-sensitive HMAC tokens) so egress results
  // invalidate across indirect routing (`MATCH,G1`) and nested selectors whenever any selection changes.
  const allSelectionsFingerprint = state.groups
    .map((g, idx) => `${idx}:${g.live?.selectionToken ?? g.live?.now ?? ""}`)
    .join(";");

  async function handleModeSwitch(mode: "rule" | "global" | "direct") {
    if (!canWrite) return;
    setBusyKey(`mode:${mode}`);
    try {
      const res = await setMode({
        mode,
        persist: true,
        revision: state.resolved.revision,
      });
      toast.show(res.message, { variant: res.reloaded ? "success" : "warning" });
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function runEgress(
    key: string,
    port: number,
    host: string,
    protocol: "http" | "socks5",
    expectedIp?: string,
  ) {
    setBusyKey(`egress:${key}`);
    try {
      const res = await checkEgress({ port, host, protocol, expectedIp });
      setEgressResults((prev) => ({ ...prev, [key]: res }));
      if (res.ok) {
        toast.show(`实测出口：${res.ip ?? "未知"} (${res.latencyMs} ms)`, {
          variant: res.matchesExpected === false ? "warning" : "success",
        });
      } else {
        toast.error(res.error ?? "出口探测失败");
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSelectNode(groupName: string, nodeName: string) {
    setBusyKey(`sel:${groupName}:${nodeName}`);
    try {
      await selectProxy({ group: groupName, proxy: nodeName });
      toast.show(`已切换 ${groupName} → ${nodeName}`, { variant: "success" });
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDelayGroup(groupName: string) {
    setBusyKey(`delay:${groupName}`);
    try {
      const res = await testDelay({ kind: "group", name: groupName });
      toast.show(res.message, { variant: "success" });
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  interface AutoChildResolution {
    displayChild?: ProxyGroupView;
    syncChild?: ProxyGroupView;
    syncNotice?: string;
  }

  function resolveAutoChild(group: ProxyGroupView): AutoChildResolution {
    if (group.type !== "select") return {};
    const autoChildren: ProxyGroupView[] = [];
    const seenIndices = new Set<number>();
    for (const memberName of group.proxies) {
      for (let idx = 0; idx < state.groups.length; idx += 1) {
        const candidate = state.groups[idx];
        if (
          candidate.name === memberName &&
          (candidate.type === "url-test" || candidate.type === "fallback") &&
          !seenIndices.has(idx)
        ) {
          seenIndices.add(idx);
          autoChildren.push(candidate);
        }
      }
    }

    // R12-H4: Prefer server-derived companion eligibility (which checks unredacted topology + sub-rules).
    if (group.autoSyncBlockedReason !== undefined || group.autoSyncTargetIndex !== undefined) {
      if (group.autoSyncBlockedReason === "multiple") {
        return {
          syncNotice: "当前组包含多个自动测速子组，保存仅更新当前组，不会自动改动子组。",
        };
      }
      if (typeof group.autoSyncTargetIndex === "number") {
        const target = state.groups[group.autoSyncTargetIndex];
        if (target && !target.masked) {
          return { displayChild: target, syncChild: target };
        }
      }
      const singleChild = autoChildren.length === 1 ? autoChildren[0] : undefined;
      if (group.autoSyncBlockedReason === "shared") {
        return {
          displayChild: singleChild && !singleChild.masked ? singleChild : undefined,
          syncNotice:
            singleChild && !singleChild.masked
              ? `自动测速子组「${singleChild.name}」同时被其他策略或子规则引用，保存仅更新当前组。`
              : "配套自动测速子组同时被其他策略或子规则引用，保存仅更新当前组。",
        };
      }
      if (group.autoSyncBlockedReason === "protected") {
        return {
          displayChild: singleChild && !singleChild.masked ? singleChild : undefined,
          syncNotice:
            singleChild && !singleChild.masked
              ? `配套自动测速子组「${singleChild.name}」为受保护或特殊命名结构，保存仅更新当前组，如需同步子组请在高级 YAML 中编辑。`
              : "配套自动测速子组名称已脱敏或受保护，保存仅更新当前组。",
        };
      }
      return {};
    }

    if (autoChildren.length === 0) return {};
    if (autoChildren.length > 1) {
      return {
        syncNotice: "当前组包含多个自动测速子组，保存仅更新当前组，不会自动改动子组。",
      };
    }

    const child = autoChildren[0];
    if (child.masked) {
      return {
        syncNotice: "配套自动测速子组名称已脱敏，保存仅更新当前组。",
      };
    }

    if (!child.editable || !isSelectableEntityName(child.name, child.masked)) {
      return {
        displayChild: child,
        syncNotice: `配套自动测速子组「${child.name}」为受保护或特殊命名结构，保存仅更新当前组，如需同步子组请在高级 YAML 中编辑。`,
      };
    }

    const sharedElsewhere =
      state.groups.some((other) => other !== group && other.proxies.includes(child.name)) ||
      state.listeners.some((l) => l.proxy === child.name) ||
      state.proxies.some((p) => p.dialerProxy === child.name) ||
      state.rules.some((r) => r.target === child.name);
    if (sharedElsewhere) {
      return {
        displayChild: child,
        syncNotice: `自动测速子组「${child.name}」同时被其他策略引用，保存仅更新当前组。`,
      };
    }

    return {
      displayChild: child,
      syncChild: child,
    };
  }

  function openGroupSources(group: ProxyGroupView) {
    groupSourceSessionRef.current += 1;
    if (groupSourceDraft?.groupName === group.name) {
      setGroupSourceDraft(null);
      return;
    }
    setGroupSourceDraft({
      groupName: group.name,
      openedRevision: state.resolved.revision,
      use: [...group.use],
      initialUse: [...group.use],
      filter: group.filter,
      initialFilter: group.filter,
    });
  }

  async function handleSaveGroupSources(group: ProxyGroupView) {
    if (!groupSourceDraft || groupSourceDraft.groupName !== group.name) return;
    const { displayChild, syncChild } = resolveAutoChild(group);
    const useChanged =
      groupSourceDraft.use.length !== groupSourceDraft.initialUse.length ||
      groupSourceDraft.use.some((v, i) => v !== groupSourceDraft.initialUse[i]);
    if (
      useChanged &&
      groupSourceDraft.use.length === 0 &&
      (group.proxies.length === 0 || (syncChild && syncChild.proxies.length === 0))
    ) {
      toast.error("至少选择一个订阅来源（或保留静态成员）。");
      return;
    }
    const reqSession = groupSourceSessionRef.current;
    const filterChanged = groupSourceDraft.filter !== groupSourceDraft.initialFilter;
    setBusyKey(`save-sources:${group.name}`);
    try {
      // Save directly to config.yaml (syncing unambiguous dedicated url-test companion if eligible), validate, reload, and probe delays.
      const res = await upsertGroup({
        revision: groupSourceDraft.openedRevision,
        originalName: group.name,
        name: group.name,
        type:
          group.type === "url-test" ||
          group.type === "fallback" ||
          group.type === "load-balance"
            ? group.type
            : "select",
        use: useChanged ? groupSourceDraft.use : undefined,
        filter: filterChanged ? groupSourceDraft.filter : undefined,
        syncAutoGroup: syncChild?.name,
      });
      if (groupSourceSessionRef.current === reqSession) {
        setGroupSourceDraft(null);
      }
      if (!res.reloaded) {
        toast.show(res.message, { variant: "warning" });
        onRefresh();
        return;
      }
      try {
        const probeTarget =
          syncChild?.name ??
          (displayChild && isSelectableEntityName(displayChild.name, displayChild.masked)
            ? displayChild.name
            : group.name);
        const probe = await testDelay({ kind: "group", name: probeTarget });
        toast.show(`已写入配置并完成测速：${probe.message}`, { variant: "success" });
      } catch (probeErr) {
        toast.show(`已写入配置并热重载，但测速失败：${errorMessage(probeErr)}`, {
          variant: "warning",
        });
      }
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  function openAddListener() {
    listenerSessionRef.current += 1;
    const defaultProxy =
      state.proxies.find((p) => isSelectableEntityName(p.name, p.masked))?.name ??
      state.groups.find((g) => isSelectableEntityName(g.name, g.masked))?.name ??
      "";
    const defaultIsolated =
      state.localIsolation.supported && state.resolved.defaultLocalIsolation;
    setListenerDraft({
      openedRevision: state.resolved.revision,
      name: "",
      type: "mixed",
      listen: defaultIsolated ? "127.0.0.2" : "127.0.0.1",
      port: "27368",
      proxy: defaultProxy,
      initialProxy: "",
      rule: "",
      initialRule: "",
      udp: !defaultIsolated,
      localIsolation: defaultIsolated,
      initialLocalIsolation: defaultIsolated,
    });
    setListenerModal(true);
  }

  function openEditListener(listener: ListenerView) {
    listenerSessionRef.current += 1;
    const isIsolated = Boolean(listener.tlsClientAuth);
    setListenerDraft({
      openedRevision: state.resolved.revision,
      originalName: listener.name,
      name: listener.name,
      type:
        listener.type === "http" || listener.type === "socks"
          ? listener.type
          : "mixed",
      listen: listener.listen || "127.0.0.1",
      port: String(listener.port),
      proxy: listener.proxy,
      initialProxy: listener.proxy,
      rule: listener.rule,
      initialRule: listener.rule,
      udp: listener.udp !== false,
      localIsolation: isIsolated,
      initialLocalIsolation: isIsolated,
    });
    setListenerModal(true);
  }

  async function handleIsolationAction(action: "enable" | "disable" | "sync" | "rotate-certs") {
    setBusyKey(`isolation:${action}`);
    setConfirmDisableIsolation(false);
    try {
      const res = await manageLocalIsolation({
        action,
        revision: action === "enable" || action === "disable" ? state.resolved.revision : undefined,
      });
      toast.show(res.message, { variant: "success" });
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveListener() {
    const port = Number(listenerDraft.port);
    if (!listenerDraft.name.trim()) {
      toast.error("请输入应用/端口名称（例如 agy）。");
      return;
    }
    if (listenerDraft.name !== listenerDraft.name.trim() || listenerDraft.name.includes(",")) {
      toast.error("应用/端口名称不能包含首尾空格或逗号。");
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      toast.error("请输入 1–65535 的端口号。");
      return;
    }
    const reqSession = listenerSessionRef.current;
    const proxyChanged =
      !listenerDraft.originalName || listenerDraft.proxy !== listenerDraft.initialProxy;
    const ruleChanged =
      !listenerDraft.originalName || listenerDraft.rule !== listenerDraft.initialRule;
    const isolationChanged =
      !listenerDraft.originalName ||
      listenerDraft.localIsolation !== listenerDraft.initialLocalIsolation;
    setBusyKey("save-listener");
    try {
      const res = await upsertListener({
        revision: listenerDraft.openedRevision,
        originalName: listenerDraft.originalName,
        name: listenerDraft.name,
        type: listenerDraft.type,
        listen: listenerDraft.listen.trim() || "127.0.0.1",
        port,
        proxy: proxyChanged ? listenerDraft.proxy : undefined,
        rule: ruleChanged ? listenerDraft.rule : undefined,
        udp: listenerDraft.localIsolation ? false : listenerDraft.udp,
        localIsolation:
          state.localIsolation.supported && (isolationChanged || listenerDraft.localIsolation)
            ? listenerDraft.localIsolation
            : undefined,
      });
      toast.show(res.message, { variant: res.reloaded ? "success" : "warning" });
      if (listenerSessionRef.current === reqSession) {
        setListenerModal(false);
      }
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  function openAddRule() {
    ruleSessionRef.current += 1;
    const defaultTarget =
      state.groups.find((g) => isSelectableEntityName(g.name, g.masked))?.name ??
      state.availableTargets.find((t) => t !== "REJECT") ??
      "DIRECT";
    setRuleDraft({
      openedRevision: state.resolved.revision,
      editIndex: null,
      type: "DOMAIN-SUFFIX",
      payload: "",
      target: defaultTarget,
      noResolve: false,
      extraParams: [],
      position: "before-match",
    });
    setRuleModal(true);
  }

  function openEditRule(rule: RuleView) {
    ruleSessionRef.current += 1;
    setRuleDraft({
      openedRevision: state.resolved.revision,
      editIndex: rule.index,
      type: rule.type,
      payload: rule.payload,
      target: rule.target,
      noResolve: rule.noResolve,
      extraParams: [...rule.extraParams],
      position: "before-match",
    });
    setRuleModal(true);
  }

  async function commitRules(
    nextRules: string[],
    revision: string,
    sourceIndices: Array<number | null>,
  ): Promise<boolean> {
    setBusyKey("save-rules");
    try {
      const res = await saveRules({ revision, rules: nextRules, sourceIndices });
      toast.show(res.message, { variant: res.reloaded ? "success" : "warning" });
      onRefresh();
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveRuleModal() {
    let line: string;
    try {
      line = composeRuleLine(ruleDraft);
    } catch (err) {
      toast.error(errorMessage(err));
      return;
    }

    const reqSession = ruleSessionRef.current;
    const next = state.rules.map((r) => r.raw);
    const sources: Array<number | null> = state.rules.map((r) => r.index);
    if (ruleDraft.editIndex !== null) {
      next[ruleDraft.editIndex] = line;
    } else if (ruleDraft.position === "top") {
      next.unshift(line);
      sources.unshift(null);
    } else if (ruleDraft.position === "bottom") {
      next.push(line);
      sources.push(null);
    } else {
      const matchIdx = state.rules.findIndex((r) => r.type.toUpperCase() === "MATCH");
      if (matchIdx >= 0) {
        next.splice(matchIdx, 0, line);
        sources.splice(matchIdx, 0, null);
      } else {
        next.push(line);
        sources.push(null);
      }
    }

    const ok = await commitRules(next, ruleDraft.openedRevision, sources);
    if (ok && ruleSessionRef.current === reqSession) {
      setRuleModal(false);
    }
  }

  function renderEgressBanner(result: EgressCheckOutput | undefined) {
    if (!result) return null;
    if (!result.ok) {
      return (
        <View
          style={{
            backgroundColor: c.surface2,
            borderColor: c.statusDanger,
            borderWidth: 1,
            borderRadius: 8,
            padding: 10,
            gap: 4,
          }}
        >
          <Text style={{ color: c.statusDanger, fontSize: 12, fontWeight: "700" }}>
            出口探测失败（未回退直连，{result.latencyMs} ms）
          </Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }} selectable>
            {result.error}
          </Text>
        </View>
      );
    }

    const loc = [result.country, result.region, result.city].filter(Boolean).join(" · ");
    return (
      <View
        style={{
          backgroundColor: c.surface2,
          borderColor: result.matchesExpected === false ? c.statusDanger : c.statusSuccess,
          borderWidth: 1,
          borderRadius: 8,
          padding: 10,
          gap: 4,
        }}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "700" }} selectable>
            实测出口：{result.ip}
          </Text>
          <Badge theme={theme} label={`${result.latencyMs} ms`} tone="muted" />
          {result.matchesExpected === true ? (
            <Badge theme={theme} label="与固定家宽 IP 一致" tone="success" />
          ) : result.matchesExpected === false ? (
            <Badge theme={theme} label="与配置家宽 IP 不一致" tone="danger" />
          ) : null}
        </View>
        {loc || result.org ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }} selectable>
            {[loc, result.asn, result.org].filter(Boolean).join(" · ")}
          </Text>
        ) : null}
      </View>
    );
  }

  function renderGroupNodePicker(group: ProxyGroupView, roleLabel: string) {
    const liveType = group.live?.type ?? "";
    const isSelectLive = state.live.reachable ? liveType === "Selector" : false;
    const { displayChild: autoChild, syncChild, syncNotice } = resolveAutoChild(group);
    const liveNodes = group.live?.all ?? [];
    const orderedNodes = autoChild
      ? [
          ...liveNodes.filter((n) => n.name === autoChild.name),
          ...liveNodes.filter((n) => n.name !== autoChild.name),
        ]
      : liveNodes;
    const activeAutoResolved =
      autoChild && group.live?.now === autoChild.name ? autoChild.live?.now : null;
    const probeTargetName =
      syncChild?.name ??
      (autoChild && isSelectableEntityName(autoChild.name, autoChild.masked)
        ? autoChild.name
        : group.name);

    return (
      <View
        style={{
          backgroundColor: c.surface2,
          borderColor: c.border,
          borderWidth: 1,
          borderRadius: 8,
          padding: 10,
          gap: 8,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "700" }}>
              {roleLabel}：{group.name}
            </Text>
            {group.filter ? (
              <Badge
                theme={theme}
                label={
                  group.filter === US_ONLY_FILTER
                    ? "仅美国节点"
                    : group.filter === US_CMIN_FILTER
                      ? "仅美国 CMIN"
                      : "已设地区筛选"
                }
                tone="success"
              />
            ) : null}
            {group.live?.now ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                当前：
                {autoChild && group.live.now === autoChild.name
                  ? `自动选择${activeAutoResolved ? ` → ${activeAutoResolved}` : ""}`
                  : group.live.now}
              </Text>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            {group.editable &&
            (selectableProviders.length > 0 || group.use.length > 0 || Boolean(group.filter)) ? (
              <ActionButton
                theme={theme}
                label={
                  groupSourceDraft?.groupName === group.name
                    ? "收起订阅范围"
                    : selectableProviders.length > 0
                      ? `订阅来源 (${group.use.length}/${selectableProviders.length})`
                      : `订阅与筛选 (${group.use.length})`
                }
                compact
                disabled={!canWrite || busyKey !== null}
                onPress={() => openGroupSources(group)}
              />
            ) : null}
            {!group.masked ? (
              <ActionButton
                theme={theme}
                label={busyKey === `delay:${probeTargetName}` ? "测速中…" : "测速"}
                compact
                disabled={busyKey !== null || !state.live.reachable}
                onPress={() => void handleDelayGroup(probeTargetName)}
              />
            ) : null}
          </View>
        </View>

        {groupSourceDraft?.groupName === group.name ? (
          <View
            style={{
              backgroundColor: c.surface1,
              borderColor: c.border,
              borderWidth: 1,
              borderRadius: 8,
              padding: 10,
              gap: 8,
            }}
          >
            <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "700" }}>
              选择用于此中间跳的订阅（可多选或全选）
            </Text>
            {(() => {
              const selectableProviderNameSet = new Set(selectableProviders.map((p) => p.name));
              const groupHasProtectedUse =
                group.hasProtectedUse === true ||
                group.use.some(
                  (u) => !isSelectableEntityName(u) || !selectableProviderNameSet.has(u),
                );
              return (
                <>
                  {groupHasProtectedUse ? (
                    <Text style={{ color: c.statusWarning, fontSize: 11 }}>
                      当前代理组包含脱敏或受保护的订阅，为防误删已锁定订阅范围（请在高级 YAML 中增删订阅）；下方地区筛选仍可安全修改。
                    </Text>
                  ) : null}
                  {selectableProviders.length > 0 ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Chip
                        theme={theme}
                        label={`全部订阅 (${selectableProviders.length})`}
                        selected={
                          selectableProviders.length > 0 &&
                          selectableProviders.every((p) => groupSourceDraft.use.includes(p.name))
                        }
                        disabled={groupHasProtectedUse}
                        onPress={() => {
                          if (groupHasProtectedUse) return;
                          setGroupSourceDraft((prev) =>
                            prev ? { ...prev, use: selectableProviders.map((p) => p.name) } : prev,
                          );
                        }}
                      />
                      {selectableProviders.map((p) => {
                        const picked = groupSourceDraft.use.includes(p.name);
                        const countLabel = p.live ? ` (${p.live.nodeCount})` : "";
                        return (
                          <Chip
                            key={p.name}
                            theme={theme}
                            label={`${p.name}${countLabel}`}
                            selected={picked}
                            disabled={groupHasProtectedUse}
                            onPress={() => {
                              if (groupHasProtectedUse) return;
                              setGroupSourceDraft((prev) => {
                                if (!prev) return prev;
                                const nextUse = prev.use.includes(p.name)
                                  ? prev.use.filter((x) => x !== p.name)
                                  : [...prev.use, p.name];
                                return { ...prev, use: nextUse };
                              });
                            }}
                          />
                        );
                      })}
                    </View>
                  ) : null}
                </>
              );
            })()}
            <View style={{ gap: 6 }}>
              <Field
                theme={theme}
                label="组内节点筛选（默认推荐仅筛美国节点）"
                hint="点击下方快捷标签可一键只筛选美国节点；注意各订阅自身在「订阅与家宽」页配置的 filter 会先过滤一次。"
                placeholder="留空不额外筛选"
                value={groupSourceDraft.filter}
                onChangeText={(value) =>
                  setGroupSourceDraft((prev) => (prev ? { ...prev, filter: value } : prev))
                }
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Chip
                  theme={theme}
                  label="仅美国节点"
                  selected={groupSourceDraft.filter === US_ONLY_FILTER}
                  onPress={() =>
                    setGroupSourceDraft((prev) =>
                      prev ? { ...prev, filter: US_ONLY_FILTER } : prev,
                    )
                  }
                />
                <Chip
                  theme={theme}
                  label="仅美国 CMIN"
                  selected={groupSourceDraft.filter === US_CMIN_FILTER}
                  onPress={() =>
                    setGroupSourceDraft((prev) =>
                      prev ? { ...prev, filter: US_CMIN_FILTER } : prev,
                    )
                  }
                />
                <Chip
                  theme={theme}
                  label="不限制地区"
                  selected={groupSourceDraft.filter === ""}
                  onPress={() =>
                    setGroupSourceDraft((prev) => (prev ? { ...prev, filter: "" } : prev))
                  }
                />
              </View>
              {(() => {
                if (!isUsOnlyGroupFilter(groupSourceDraft.filter)) return null;
                const excluding: string[] = [];
                const unknown: string[] = [];
                for (const name of groupSourceDraft.use) {
                  const prov = state.providers.find((p) => p.name === name);
                  if (!prov || (!prov.filter && !prov.excludeFilter)) continue;
                  const status = assessProviderFilterForUs(prov.filter, prov.excludeFilter);
                  if (status === "excludes-us") excluding.push(name);
                  else if (status === "unknown") unknown.push(name);
                }
                if (excluding.length === 0 && unknown.length === 0) return null;
                return (
                  <View style={{ gap: 4 }}>
                    {excluding.length > 0 ? (
                      <Text style={{ color: c.statusWarning, fontSize: 11 }}>
                        提示：已选订阅（{excluding.join("、")}）自身配置的 filter 可能会过滤掉美国节点，请先到「订阅与家宽」放宽对应订阅的筛选，否则该订阅不会产出美国节点。
                      </Text>
                    ) : null}
                    {unknown.length > 0 ? (
                      <Text style={{ color: c.statusWarning, fontSize: 11 }}>
                        提示：已选订阅（{unknown.join("、")}）使用了自定义正则筛选，无法自动确认是否包含美国节点，请到「订阅与家宽」核对。
                      </Text>
                    ) : null}
                  </View>
                );
              })()}
            </View>
            {syncChild ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                保存时将同步更新配套自动优选组「{syncChild.name}」的订阅范围与筛选条件。
              </Text>
            ) : syncNotice ? (
              <Text style={{ color: c.statusWarning, fontSize: 11 }}>{syncNotice}</Text>
            ) : null}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}>
              <ActionButton
                theme={theme}
                label="取消"
                compact
                onPress={() => {
                  groupSourceSessionRef.current += 1;
                  setGroupSourceDraft(null);
                }}
              />
              <ActionButton
                theme={theme}
                label={busyKey === `save-sources:${group.name}` ? "保存中…" : "保存并生效"}
                tone="primary"
                compact
                disabled={!canWrite || busyKey !== null}
                onPress={() => void handleSaveGroupSources(group)}
              />
            </View>
          </View>
        ) : null}

        {orderedNodes.length > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {orderedNodes.map((node, idx) => {
              const isAutoBox = Boolean(autoChild && node.name === autoChild.name);
              const selected =
                node.selected !== undefined
                  ? node.selected
                  : !node.masked && group.live?.now === node.name;
              const canSelect =
                !group.masked &&
                isSelectLive &&
                !node.masked &&
                busyKey === null &&
                state.live.reachable;
              const boxLabel = isAutoBox
                ? `自动选择${autoChild?.live?.now ? ` (${autoChild.live.now})` : ""}`
                : node.name;
              const activeAutoMember = isAutoBox
                ? autoChild?.live?.all.find((m) => m.selected) ??
                  autoChild?.live?.all.find(
                    (m) => !m.masked && m.name === autoChild.live?.now,
                  )
                : undefined;
              const displayDelay =
                node.delay ?? (isAutoBox ? activeAutoMember?.delay ?? null : null);
              const displayTested = Boolean(
                node.tested || (isAutoBox && activeAutoMember?.tested),
              );
              const delayLabel =
                displayDelay !== null
                  ? `${displayDelay}ms`
                  : displayTested
                    ? "超时"
                    : null;
              const delayTextColor = selected
                ? c.accentForeground
                : displayDelay !== null
                  ? delayColor(theme, displayDelay)
                  : c.statusDanger;
              return (
                <Pressable
                  key={`${idx}:${node.name}`}
                  accessibilityRole="button"
                  disabled={!canSelect}
                  onPress={() => {
                    if (canSelect) void handleSelectNode(group.name, node.name);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    backgroundColor: selected ? c.accent : c.surface1,
                    borderColor: selected ? c.accent : isAutoBox ? c.accent : c.border,
                    borderWidth: 1,
                    borderRadius: 7,
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                    opacity: !canSelect && !selected ? 0.72 : 1,
                    maxWidth: 320,
                  }}
                >
                  <Text
                    style={{
                      flexShrink: 1,
                      color: selected ? c.accentForeground : c.foreground,
                      fontSize: 12,
                      fontWeight: selected || isAutoBox ? "700" : "500",
                    }}
                    numberOfLines={1}
                  >
                    {selected ? "● " : ""}
                    {boxLabel}
                  </Text>
                  {delayLabel ? (
                    <Text
                      style={{
                        flexShrink: 0,
                        color: delayTextColor,
                        fontSize: 11,
                        fontWeight: "700",
                      }}
                    >
                      {delayLabel}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            暂无实时节点列表（请先在「订阅与家宽」更新订阅，或确认 Mihomo 控制器在线）。
          </Text>
        )}
      </View>
    );
  }

  function renderAppPortCard(chain: ChainSummary, chainIdx: number) {
    const listener =
      chain.listenerIndex !== undefined
        ? state.listeners[chain.listenerIndex]
        : listenerByName.get(chain.listenerName);
    const boundStaticProxy =
      chain.boundProxyIndex !== undefined
        ? chain.boundProxyIndex !== null
          ? state.proxies[chain.boundProxyIndex]
          : undefined
        : chain.boundProxy
          ? proxyByName.get(chain.boundProxy)
          : undefined;
    const boundDirectGroup =
      chain.boundGroupIndex !== undefined
        ? chain.boundGroupIndex !== null
          ? state.groups[chain.boundGroupIndex]
          : undefined
        : chain.boundProxy
          ? groupByName.get(chain.boundProxy)
          : undefined;
    const middleGroup =
      chain.middleGroupIndex !== undefined
        ? chain.middleGroupIndex !== null
          ? state.groups[chain.middleGroupIndex]
          : undefined
        : boundStaticProxy?.dialerProxy
          ? groupByName.get(boundStaticProxy.dialerProxy)
          : undefined;
    const probeHost = chain.clientListen || chain.listen;
    const probeProtocol: "http" | "socks5" =
      chain.listenerType.toLowerCase() === "socks" ? "socks5" : "http";
    const directTlsWithoutGate = Boolean(chain.tlsEnabled && !chain.clientListen);
    const selectionId =
      middleGroup?.live?.selectionToken ??
      middleGroup?.live?.now ??
      boundDirectGroup?.live?.selectionToken ??
      boundDirectGroup?.live?.now ??
      "";
    const key = [
      String(chain.listenerIndex ?? chainIdx),
      chain.listenerName,
      `${probeHost}:${chain.port}`,
      probeProtocol,
      chain.expectedIp ?? "",
      state.resolved.revision,
      selectionId,
      allSelectionsFingerprint,
      activeMode,
    ].join("|");
    const probing = busyKey === `egress:${key}`;
    const isConfirmingDel =
      confirmDeleteListener?.index === chainIdx &&
      confirmDeleteListener.name === chain.listenerName &&
      confirmDeleteListener.revision === state.resolved.revision;

    return (
      <Card key={`${chainIdx}:${chain.listenerName}`} theme={theme} highlight={chain.fixedExitConfigured}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "700" }}>
              {chain.listenerName}
            </Text>
            <Badge
              theme={theme}
              label={`${probeHost}:${chain.port} (${chain.listenerType})`}
              tone="accent"
            />
            {chain.tlsClientAuth ? (
              <Badge
                theme={theme}
                label={
                  chain.clientListen && chain.clientListen !== chain.listen
                    ? `mTLS 隔离（后端 ${chain.listen}）`
                    : "mTLS 认证"
                }
                tone="success"
              />
            ) : chain.tlsEnabled ? (
              <Badge theme={theme} label="TLS 监听" tone="muted" />
            ) : null}
            {chain.fixedExitConfigured ? (
              <Badge theme={theme} label="配置：固定家宽末跳" tone="success" />
            ) : (
              <Badge theme={theme} label="走代理组 / 分流规则" tone="muted" />
            )}
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <ActionButton
              theme={theme}
              label={probing ? "探测中…" : "探测出口 IP"}
              tone="primary"
              compact
              disabled={busyKey !== null || !state.live.reachable || directTlsWithoutGate}
              onPress={() =>
                void runEgress(
                  key,
                  chain.port,
                  probeHost,
                  probeProtocol,
                  chain.expectedIp ?? undefined,
                )
              }
            />
            {listener ? (
              listener.editable ? (
                <>
                  <ActionButton
                    theme={theme}
                    label="编辑端口"
                    compact
                    disabled={!canWrite}
                    onPress={() => openEditListener(listener)}
                  />
                  {isConfirmingDel ? (
                    <>
                      <ActionButton
                        theme={theme}
                        label="确认删除"
                        tone="danger"
                        compact
                        disabled={!canWrite || busyKey !== null}
                        onPress={() => {
                          const targetRev = confirmDeleteListener!.revision;
                          setBusyKey(`del-listener:${chain.listenerName}`);
                          void deleteListener({
                            revision: targetRev,
                            name: chain.listenerName,
                          })
                            .then((res) => {
                              toast.show(res.message, { variant: "success" });
                              setConfirmDeleteListener(null);
                              onRefresh();
                            })
                            .catch((err) => toast.error(errorMessage(err)))
                            .finally(() => setBusyKey(null));
                        }}
                      />
                      <ActionButton
                        theme={theme}
                        label="取消"
                        compact
                        onPress={() => setConfirmDeleteListener(null)}
                      />
                    </>
                  ) : (
                    <ActionButton
                      theme={theme}
                      label="删除"
                      tone="danger"
                      compact
                      disabled={!canWrite}
                      onPress={() =>
                        setConfirmDeleteListener({
                          index: chainIdx,
                          name: chain.listenerName,
                          revision: state.resolved.revision,
                        })
                      }
                    />
                  )}
                </>
              ) : (
                <Badge theme={theme} label="请在 YAML 编辑" tone="muted" />
              )
            ) : null}
          </View>
        </View>

        {/* Middle hop (selectable US / transit nodes) */}
        {middleGroup ? renderGroupNodePicker(middleGroup, "中间跳节点") : null}
        {!middleGroup && boundDirectGroup
          ? renderGroupNodePicker(boundDirectGroup, "出口代理组")
          : null}

        {/* Fixed Residential Exit (last hop) */}
        {boundStaticProxy ? (
          <View
            style={{
              backgroundColor: c.surface2,
              borderColor: c.statusSuccess,
              borderWidth: 1,
              borderRadius: 8,
              padding: 10,
              gap: 4,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 6,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "700" }}>
                  最后一跳（固定家宽 IP）：{boundStaticProxy.name}
                </Text>
                <Badge
                  theme={theme}
                  label={`${boundStaticProxy.type.toUpperCase()} ${boundStaticProxy.server}:${boundStaticProxy.port ?? "?"}`}
                  tone="success"
                />
                {boundStaticProxy.live ? (
                  <Text
                    style={{
                      color: delayColor(theme, boundStaticProxy.live.delay),
                      fontSize: 11,
                      fontWeight: "600",
                    }}
                  >
                    {boundStaticProxy.live.delay
                      ? `${boundStaticProxy.live.delay} ms`
                      : boundStaticProxy.live.alive
                        ? "在线"
                        : "离线"}
                  </Text>
                ) : null}
              </View>
              <ActionButton theme={theme} label="去改家宽 IP" compact onPress={onGoConfig} />
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              该端口配置为固定绑定此末跳（不走全局规则）；当家宽节点不可用时连接直接失败，不回退到直连或中间跳。
            </Text>
          </View>
        ) : !boundDirectGroup ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            当前未固定末跳，流量按下方全局分流规则处理。
          </Text>
        ) : null}

        {renderEgressBanner(egressResults[key])}
      </Card>
    );
  }

  // Pick default PROXY group referenced by MATCH or first select group
  const matchRule = state.rules.find((r) => r.type.toUpperCase() === "MATCH");
  const defaultGroup =
    (matchRule ? groupByName.get(matchRule.target) : undefined) ??
    state.groups.find((g) => g.type === "select");
  const defaultEgressKey = [
    "default",
    `${state.general.bindAddress || "127.0.0.1"}:${state.general.mixedPort ?? ""}`,
    state.resolved.revision,
    defaultGroup?.live?.selectionToken ?? defaultGroup?.live?.now ?? "",
    allSelectionsFingerprint,
    activeMode,
  ].join("|");

  const isMatchType = ruleDraft.type.toUpperCase() === "MATCH";
  const showNoResolve =
    ruleDraft.type.toUpperCase().includes("IP-CIDR") ||
    ruleDraft.type.toUpperCase() === "GEOIP" ||
    ruleDraft.type.toUpperCase() === "RULE-SET";

  const iso = state.localIsolation;
  const needsIsolationEnable =
    iso.supported &&
    (iso.unisolatedListenerCount > 0 || iso.hasGlobalMixedPort || iso.expectedRoutes.length === 0);

  return (
    <View style={{ gap: 16 }}>
      {/* Linux Local User Isolation (Per-UID Gate + Backend mTLS) */}
      {iso.platform === "linux" ? (
        <Card theme={theme} highlight={iso.supported && iso.inSync && iso.expectedRoutes.length > 0}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "700" }}>
                本机用户隔离（UID 门禁 + mTLS）
              </Text>
              {!iso.supported ? (
                <Badge theme={theme} label="当前环境不可用" tone="muted" />
              ) : iso.expectedRoutes.length > 0 && iso.inSync && !needsIsolationEnable ? (
                <Badge
                  theme={theme}
                  label={`已保护 ${iso.expectedRoutes.length} 个端口 · 仅 UID ${iso.uid ?? "当前用户"}`}
                  tone="success"
                />
              ) : iso.expectedRoutes.length > 0 && !iso.inSync ? (
                <Badge theme={theme} label="门禁待同步" tone="warning" />
              ) : (
                <Badge theme={theme} label="默认推荐开启" tone="warning" />
              )}
              {iso.controllerSecretConfigured ? (
                <Badge theme={theme} label="控制口已设密钥" tone="success" />
              ) : (
                <Badge theme={theme} label="控制口未设密钥" tone="warning" />
              )}
            </View>

            {iso.supported ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {needsIsolationEnable ? (
                  <ActionButton
                    theme={theme}
                    label={busyKey === "isolation:enable" ? "开启中…" : "一键开启隔离"}
                    tone="primary"
                    compact
                    disabled={!canWrite || busyKey !== null}
                    onPress={() => void handleIsolationAction("enable")}
                  />
                ) : null}
                {iso.expectedRoutes.length > 0 ? (
                  <>
                    <ActionButton
                      theme={theme}
                      label={busyKey === "isolation:sync" ? "同步中…" : "同步 / 重启门禁"}
                      tone={iso.inSync ? "default" : "primary"}
                      compact
                      disabled={busyKey !== null}
                      onPress={() => void handleIsolationAction("sync")}
                    />
                    <ActionButton
                      theme={theme}
                      label={busyKey === "isolation:rotate-certs" ? "轮换中…" : "轮换证书"}
                      compact
                      disabled={!canWrite || busyKey !== null}
                      onPress={() => void handleIsolationAction("rotate-certs")}
                    />
                    {confirmDisableIsolation ? (
                      <>
                        <ActionButton
                          theme={theme}
                          label={busyKey === "isolation:disable" ? "关闭中…" : "确认关闭隔离"}
                          tone="danger"
                          compact
                          disabled={!canWrite || busyKey !== null}
                          onPress={() => void handleIsolationAction("disable")}
                        />
                        <ActionButton
                          theme={theme}
                          label="取消"
                          compact
                          disabled={busyKey !== null}
                          onPress={() => setConfirmDisableIsolation(false)}
                        />
                      </>
                    ) : (
                      <ActionButton
                        theme={theme}
                        label="关闭隔离"
                        compact
                        disabled={!canWrite || busyKey !== null}
                        onPress={() => setConfirmDisableIsolation(true)}
                      />
                    )}
                  </>
                ) : null}
              </View>
            ) : null}
          </View>

          {!iso.supported ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              {iso.unsupportedReason ?? "当前主机不支持本机 UID 门禁服务。"}
            </Text>
          ) : (
            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                门禁服务：{iso.serviceActive ? "运行中" : "未启动"}
                {iso.serviceEnabled ? "（开机自启）" : ""} · 证书：
                {iso.certsReady
                  ? iso.certExpiresAt
                    ? `有效至 ${iso.certExpiresAt.slice(0, 10)}`
                    : "已就绪"
                  : "未生成"}
                {" · "}
                {iso.expectedRoutes.length > 0
                  ? `路由：${iso.expectedRoutes.map((r) => `${r.clientListen}:${r.port}→${r.backendListen}`).join("，")}`
                  : "尚未配置隔离端口（新建端口默认启用隔离，或点击「一键开启隔离」转换现有端口）"}
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                数据面由独立 systemd 用户服务托管，重载或重启 Paseo 插件不会断开代理连接；增删改端口时自动同步门禁路由。
              </Text>
            </View>
          )}
        </Card>
      ) : null}

      {/* Dedicated Application Ports */}
      <SectionTitle
        theme={theme}
        title="应用专用端口与链路"
        subtitle="每个应用端口独立显示「中间节点 → 固定家宽末跳」，支持直接点选中间节点和实测出口 IP。"
        action={
          <ActionButton
            theme={theme}
            label="+ 添加应用端口"
            tone="primary"
            compact
            disabled={!canWrite}
            onPress={openAddListener}
          />
        }
      />

      {state.chains.length === 0 ? (
        <EmptyState
          theme={theme}
          text="尚未配置应用专用端口。点击「+ 添加应用端口」可将某个本地端口绑定到固定家宽 IP。"
        />
      ) : (
        state.chains.map((chain, idx) => renderAppPortCard(chain, idx))
      )}

      {/* Default Port & Routing Rules */}
      <SectionTitle
        theme={theme}
        title={
          state.general.mixedPort
            ? `默认端口（${state.general.bindAddress || "127.0.0.1"}:${state.general.mixedPort}）与分流规则`
            : "分流模式与规则"
        }
        subtitle={
          state.general.mixedPort
            ? "未走专用端口的普通流量按此模式与规则分流。"
            : "未配置全局 mixed-port；通用端口按此处运行模式与分流规则路由。"
        }
        action={
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {state.general.mixedPort ? (
              <ActionButton
                theme={theme}
                label={busyKey === `egress:${defaultEgressKey}` ? "探测中…" : "探测默认出口"}
                compact
                disabled={busyKey !== null || !state.live.reachable}
                onPress={() =>
                  void runEgress(
                    defaultEgressKey,
                    state.general.mixedPort!,
                    state.general.bindAddress || "127.0.0.1",
                    "http",
                  )
                }
              />
            ) : null}
            <ActionButton
              theme={theme}
              label="+ 新增分流规则"
              tone="primary"
              compact
              disabled={!canWrite}
              onPress={openAddRule}
            />
          </View>
        }
      />

      <Card theme={theme}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>当前模式：</Text>
          {(
            [
              ["rule", "规则分流"],
              ["global", "全局代理"],
              ["direct", "全部直连"],
            ] as const
          ).map(([mode, label]) => (
            <Chip
              key={mode}
              theme={theme}
              label={label}
              selected={activeMode === mode}
              disabled={!canWrite || busyKey !== null}
              onPress={() => void handleModeSwitch(mode)}
            />
          ))}
        </View>

        {defaultGroup ? renderGroupNodePicker(defaultGroup, "默认代理组") : null}
        {renderEgressBanner(egressResults[defaultEgressKey])}

        <View style={{ gap: 8, paddingTop: 4 }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "700" }}>
            分流规则顺序（共 {state.rules.length} 条，自上而下匹配）
          </Text>
          {state.rules.map((rule) => {
            const isMatch = rule.type.toUpperCase() === "MATCH";
            const targetTone =
              rule.target === "DIRECT"
                ? "success"
                : rule.target === "REJECT"
                  ? "danger"
                  : "accent";
            return (
              <View
                key={`${rule.index}-${rule.raw}`}
                style={{
                  backgroundColor: c.surface2,
                  borderColor: c.border,
                  borderWidth: 1,
                  borderRadius: 8,
                  padding: 8,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 6,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 6,
                    flex: 1,
                  }}
                >
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>#{rule.index + 1}</Text>
                  <Badge theme={theme} label={rule.type} tone={isMatch ? "warning" : "default"} />
                  {rule.payload ? (
                    <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }} selectable>
                      {rule.payload}
                    </Text>
                  ) : null}
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>→</Text>
                  <Badge theme={theme} label={rule.target || "未知"} tone={targetTone} />
                  {rule.noResolve ? <Badge theme={theme} label="no-resolve" tone="muted" /> : null}
                  {rule.liveHitCount != null ? (
                    <Badge theme={theme} label={`命中 ${rule.liveHitCount}`} tone="muted" />
                  ) : null}
                  {!rule.editable ? (
                    <Badge theme={theme} label="复杂规则 · YAML 编辑" tone="muted" />
                  ) : null}
                </View>

                <View style={{ flexDirection: "row", gap: 4 }}>
                  <ActionButton
                    theme={theme}
                    label="↑"
                    compact
                    disabled={!canWrite || busyKey !== null || rule.index === 0}
                    onPress={() => {
                      const next = state.rules.map((r) => r.raw);
                      const sources: Array<number | null> = state.rules.map((r) => r.index);
                      const [moved] = next.splice(rule.index, 1);
                      const [movedIdx] = sources.splice(rule.index, 1);
                      next.splice(rule.index - 1, 0, moved);
                      sources.splice(rule.index - 1, 0, movedIdx);
                      void commitRules(next, state.resolved.revision, sources);
                    }}
                  />
                  <ActionButton
                    theme={theme}
                    label="↓"
                    compact
                    disabled={
                      !canWrite || busyKey !== null || rule.index === state.rules.length - 1
                    }
                    onPress={() => {
                      const next = state.rules.map((r) => r.raw);
                      const sources: Array<number | null> = state.rules.map((r) => r.index);
                      const [moved] = next.splice(rule.index, 1);
                      const [movedIdx] = sources.splice(rule.index, 1);
                      next.splice(rule.index + 1, 0, moved);
                      sources.splice(rule.index + 1, 0, movedIdx);
                      void commitRules(next, state.resolved.revision, sources);
                    }}
                  />
                  {rule.editable ? (
                    <>
                      <ActionButton
                        theme={theme}
                        label="编辑"
                        compact
                        disabled={!canWrite || busyKey !== null}
                        onPress={() => openEditRule(rule)}
                      />
                      <ActionButton
                        theme={theme}
                        label="删除"
                        tone="danger"
                        compact
                        disabled={!canWrite || busyKey !== null || state.rules.length <= 1}
                        onPress={() => {
                          const kept = state.rules.filter((_, idx) => idx !== rule.index);
                          void commitRules(
                            kept.map((r) => r.raw),
                            state.resolved.revision,
                            kept.map((r) => r.index),
                          );
                        }}
                      />
                    </>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      </Card>

      {/* Add / Edit Listener Modal */}
      <Modal
        title={listenerDraft.originalName ? `编辑应用端口：${listenerDraft.originalName}` : "添加应用专用端口"}
        open={listenerModal}
        onOpenChange={(open) => {
          if (!open) listenerSessionRef.current += 1;
          setListenerModal(open);
        }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Field
              theme={theme}
              label="应用 / 端口名称"
              placeholder="例如 agy 或 app-us"
              value={listenerDraft.name}
              onChangeText={(value) => setListenerDraft((prev) => ({ ...prev, name: value }))}
            />
            <Field
              theme={theme}
              label="本地监听端口"
              placeholder="例如 7891"
              value={listenerDraft.port}
              onChangeText={(value) => setListenerDraft((prev) => ({ ...prev, port: value }))}
            />
            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>协议类型</Text>
              <View style={{ flexDirection: "row", gap: 6 }}>
                {(["mixed", "http", "socks"] as const).map((t) => (
                  <Chip
                    key={t}
                    theme={theme}
                    label={t}
                    selected={listenerDraft.type === t}
                    onPress={() => setListenerDraft((prev) => ({ ...prev, type: t }))}
                  />
                ))}
              </View>
            </View>
            <View style={{ gap: 6 }}>
              <Field
                theme={theme}
                label="绑定固定出口（家宽节点或代理组）"
                hint="选择家宽节点即可实现最后一跳固定；留空则走分流规则。"
                placeholder="留空按规则分流"
                value={listenerDraft.proxy}
                onChangeText={(value) => setListenerDraft((prev) => ({ ...prev, proxy: value }))}
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Chip
                  theme={theme}
                  label="走分流规则"
                  selected={listenerDraft.proxy === ""}
                  onPress={() => setListenerDraft((prev) => ({ ...prev, proxy: "" }))}
                />
                {[
                  ...state.proxies
                    .filter((p) => isSelectableEntityName(p.name, p.masked))
                    .map((p) => p.name),
                  ...state.groups
                    .filter((g) => isSelectableEntityName(g.name, g.masked))
                    .map((g) => g.name),
                ].map((target) => (
                    <Chip
                      key={target}
                      theme={theme}
                      label={target}
                      selected={listenerDraft.proxy === target}
                      onPress={() => setListenerDraft((prev) => ({ ...prev, proxy: target }))}
                    />
                  ))}
              </View>
            </View>
            <Field
              theme={theme}
              label="子规则名（rule，可选）"
              hint="通常留空；若原配置使用了 Mihomo listener sub-rule 会在此保留。"
              placeholder="留空"
              value={listenerDraft.rule}
              onChangeText={(value) => setListenerDraft((prev) => ({ ...prev, rule: value }))}
            />
            {state.localIsolation.supported ? (
              <ToggleRow
                theme={theme}
                label="本机用户隔离（仅当前 Linux 用户可访问）"
                hint={
                  listenerDraft.localIsolation
                    ? `已开启：客户端免密码连 127.0.0.1:${listenerDraft.port || "<端口>"}（内核核验 UID=${state.localIsolation.uid ?? "当前用户"}）→ 后端 mTLS 127.0.0.2:${listenerDraft.port || "<端口>"}。`
                    : "已关闭：Mihomo 直接监听 127.0.0.1，同机其他 Linux 用户也可连接此端口。"
                }
                value={listenerDraft.localIsolation}
                onValueChange={(val) =>
                  setListenerDraft((prev) => ({
                    ...prev,
                    localIsolation: val,
                    listen: val ? "127.0.0.2" : "127.0.0.1",
                    udp: val ? false : prev.udp,
                  }))
                }
              />
            ) : null}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <ActionButton
                theme={theme}
                label="取消"
                onPress={() => {
                  listenerSessionRef.current += 1;
                  setListenerModal(false);
                }}
              />
              <ActionButton
                theme={theme}
                label={busyKey === "save-listener" ? "保存中…" : "校验并保存"}
                tone="primary"
                disabled={busyKey !== null}
                onPress={() => void handleSaveListener()}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      {/* Add / Edit Rule Modal */}
      <Modal
        title={ruleDraft.editIndex !== null ? `编辑分流规则 #${ruleDraft.editIndex + 1}` : "新增分流规则"}
        open={ruleModal}
        onOpenChange={(open) => {
          if (!open) ruleSessionRef.current += 1;
          setRuleModal(open);
        }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>规则类型</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {RULE_TYPES.map((t) => (
                  <Chip
                    key={t}
                    theme={theme}
                    label={t}
                    selected={ruleDraft.type.toUpperCase() === t}
                    onPress={() => setRuleDraft((prev) => ({ ...prev, type: t }))}
                  />
                ))}
              </View>
            </View>

            {!isMatchType ? (
              <Field
                theme={theme}
                label="匹配内容"
                placeholder={
                  ruleDraft.type === "DOMAIN-SUFFIX"
                    ? "例如 google.com"
                    : ruleDraft.type === "IP-CIDR"
                      ? "例如 10.0.0.0/8"
                      : ruleDraft.type === "GEOIP"
                        ? "例如 CN"
                        : "请输入匹配值"
                }
                value={ruleDraft.payload}
                onChangeText={(value) => setRuleDraft((prev) => ({ ...prev, payload: value }))}
              />
            ) : null}

            <View style={{ gap: 6 }}>
              <Field
                theme={theme}
                label="目标出口 / 策略"
                value={ruleDraft.target}
                onChangeText={(value) => setRuleDraft((prev) => ({ ...prev, target: value }))}
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {state.availableTargets.map((target) => (
                  <Chip
                    key={target}
                    theme={theme}
                    label={target}
                    selected={ruleDraft.target === target}
                    onPress={() => setRuleDraft((prev) => ({ ...prev, target }))}
                  />
                ))}
              </View>
            </View>

            {showNoResolve ? (
              <ToggleRow
                theme={theme}
                label="no-resolve（跳过本地 DNS 解析）"
                value={ruleDraft.noResolve}
                onValueChange={(value) => setRuleDraft((prev) => ({ ...prev, noResolve: value }))}
              />
            ) : null}

            {ruleDraft.editIndex === null ? (
              <View style={{ gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>插入位置</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {(
                    [
                      ["before-match", "MATCH 之前（推荐）"],
                      ["top", "最顶部"],
                      ["bottom", "最末尾"],
                    ] as const
                  ).map(([pos, label]) => (
                    <Chip
                      key={pos}
                      theme={theme}
                      label={label}
                      selected={ruleDraft.position === pos}
                      onPress={() => setRuleDraft((prev) => ({ ...prev, position: pos }))}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <ActionButton
                theme={theme}
                label="取消"
                onPress={() => {
                  ruleSessionRef.current += 1;
                  setRuleModal(false);
                }}
              />
              <ActionButton
                theme={theme}
                label={busyKey === "save-rules" ? "保存中…" : "校验并保存"}
                tone="primary"
                disabled={busyKey !== null}
                onPress={() => void handleSaveRuleModal()}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
