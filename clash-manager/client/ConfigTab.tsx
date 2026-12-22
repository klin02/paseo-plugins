import { useRef, useState } from "react";
import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  deleteGroupRpc,
  deleteProviderRpc,
  deleteProxyRpc,
  getRawYamlRpc,
  listBackupsRpc,
  restoreBackupRpc,
  revealSecretRpc,
  saveRawYamlRpc,
  testDelayRpc,
  updateProviderRpc,
  upsertGroupRpc,
  upsertProviderRpc,
  upsertProxyRpc,
  validateYamlRpc,
  type BackupItem,
  type MihomoState,
  type ProxyGroupView,
  type ProxyProviderView,
  type StaticProxyView,
} from "../shared/contracts.ts";
import {
  US_CMIN_FILTER,
  US_ONLY_FILTER,
  isSelectableEntityName,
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
  formatBytes,
  formatExpireDate,
  formatIsoShort,
} from "./styles.tsx";

interface ProviderDraft {
  openedRevision: string;
  originalName?: string;
  name: string;
  url: string;
  autoUpdateEnabled: boolean;
  intervalMinutes: string;
  intervalTouched: boolean;
  filter: string;
  initialFilter: string;
  excludeFilter: string;
  initialExcludeFilter: string;
  userAgent: string;
  initialUserAgent: string;
  healthCheckEnable: boolean;
}

function formatIntervalShort(seconds: number | null | undefined): string {
  if (seconds == null || seconds <= 0) return "仅手动更新";
  if (seconds % 86400 === 0) return `每 ${seconds / 86400} 天自动更新`;
  if (seconds % 3600 === 0) return `每 ${seconds / 3600} 小时自动更新`;
  if (seconds % 60 === 0) return `每 ${seconds / 60} 分钟自动更新`;
  return `每 ${seconds} 秒自动更新`;
}

interface ProxyDraft {
  openedRevision: string;
  originalName?: string;
  name: string;
  type: "socks5" | "http";
  server: string;
  port: string;
  username: string;
  password: string;
  clearPassword: boolean;
  dialerProxy: string;
  initialDialerProxy: string;
}

interface GroupDraft {
  openedRevision: string;
  originalName?: string;
  name: string;
  type: "select" | "url-test" | "fallback" | "load-balance";
  use: string[];
  initialUse: string[];
  hasProtectedUse: boolean;
  proxies: string[];
  initialProxies: string[];
  filter: string;
  initialFilter: string;
  excludeFilter: string;
  initialExcludeFilter: string;
}

export function ConfigTab({
  theme,
  state,
  canWrite,
  onRefresh,
}: {
  theme: PluginTheme;
  state: MihomoState;
  canWrite: boolean;
  onRefresh: () => void;
}) {
  const toast = useToast();
  const upsertProvider = useRpc(upsertProviderRpc);
  const deleteProvider = useRpc(deleteProviderRpc);
  const updateProvider = useRpc(updateProviderRpc);
  const upsertProxy = useRpc(upsertProxyRpc);
  const deleteProxy = useRpc(deleteProxyRpc);
  const upsertGroup = useRpc(upsertGroupRpc);
  const deleteGroup = useRpc(deleteGroupRpc);
  const testDelay = useRpc(testDelayRpc);
  const revealSecret = useRpc(revealSecretRpc);
  const getRawYaml = useRpc(getRawYamlRpc);
  const validateYaml = useRpc(validateYamlRpc);
  const saveRawYaml = useRpc(saveRawYamlRpc);
  const listBackups = useRpc(listBackupsRpc);
  const restoreBackup = useRpc(restoreBackupRpc);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ key: string; revision: string } | null>(null);

  // R2-H5 & R3-M4: Monotonic modal session guards for async reveal and save completion.
  const providerSessionRef = useRef(0);
  const providerUrlDirtyRef = useRef(false);
  const proxySessionRef = useRef(0);
  const proxyPwdDirtyRef = useRef(false);
  const groupSessionRef = useRef(0);

  // Provider modal
  const [providerModal, setProviderModal] = useState(false);
  const [providerDraft, setProviderDraft] = useState<ProviderDraft>({
    openedRevision: "",
    name: "",
    url: "",
    autoUpdateEnabled: true,
    intervalMinutes: "60",
    intervalTouched: false,
    filter: "",
    initialFilter: "",
    excludeFilter: "",
    initialExcludeFilter: "",
    userAgent: "Clash.Meta",
    initialUserAgent: "Clash.Meta",
    healthCheckEnable: true,
  });
  const [revealedUrl, setRevealedUrl] = useState(false);

  // Static residential proxy modal
  const [proxyModal, setProxyModal] = useState(false);
  const [proxyDraft, setProxyDraft] = useState<ProxyDraft>({
    openedRevision: "",
    name: "",
    type: "socks5",
    server: "",
    port: "1080",
    username: "",
    password: "",
    clearPassword: false,
    dialerProxy: "",
    initialDialerProxy: "",
  });
  const [revealedPwd, setRevealedPwd] = useState(false);

  // Advanced collapsible drawer (groups, backups, YAML)
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [groupModal, setGroupModal] = useState(false);
  const [groupDraft, setGroupDraft] = useState<GroupDraft>({
    openedRevision: "",
    name: "",
    type: "select",
    use: [],
    initialUse: [],
    hasProtectedUse: false,
    proxies: [],
    initialProxies: [],
    filter: "",
    initialFilter: "",
    excludeFilter: "",
    initialExcludeFilter: "",
  });
  const [backups, setBackups] = useState<BackupItem[] | null>(null);
  const [yamlText, setYamlText] = useState<string | null>(null);
  const [yamlMasked, setYamlMasked] = useState(true);
  const [yamlRevision, setYamlRevision] = useState("");
  const [validationMsg, setValidationMsg] = useState<{ ok: boolean; output: string } | null>(null);

  const c = theme.colors;

  function openAddProvider() {
    providerSessionRef.current += 1;
    providerUrlDirtyRef.current = false;
    setProviderDraft({
      openedRevision: state.resolved.revision,
      name: "",
      url: "",
      autoUpdateEnabled: true,
      intervalMinutes: "60",
      intervalTouched: true,
      filter: "",
      initialFilter: "",
      excludeFilter: "",
      initialExcludeFilter: "",
      userAgent: "Clash.Meta",
      initialUserAgent: "",
      healthCheckEnable: true,
    });
    setRevealedUrl(true);
    setProviderModal(true);
  }

  function openEditProvider(provider: ProxyProviderView) {
    providerSessionRef.current += 1;
    providerUrlDirtyRef.current = false;
    const autoEnabled = provider.interval != null && provider.interval > 0;
    const minsStr = autoEnabled ? String(Math.max(1, Math.round(provider.interval! / 60))) : "60";
    setProviderDraft({
      openedRevision: state.resolved.revision,
      originalName: provider.name,
      name: provider.name,
      url: "",
      autoUpdateEnabled: autoEnabled,
      intervalMinutes: minsStr,
      intervalTouched: false,
      filter: provider.filter,
      initialFilter: provider.filter,
      excludeFilter: provider.excludeFilter,
      initialExcludeFilter: provider.excludeFilter,
      userAgent: provider.userAgent,
      initialUserAgent: provider.userAgent,
      healthCheckEnable: provider.healthCheck.enable,
    });
    setRevealedUrl(false);
    setProviderModal(true);
  }

  async function handleSaveProvider() {
    if (!providerDraft.name.trim()) {
      toast.error("请输入订阅名称。");
      return;
    }
    if (providerDraft.name !== providerDraft.name.trim() || providerDraft.name.includes(",")) {
      toast.error("订阅名称不能包含首尾空格或逗号。");
      return;
    }
    if (!providerDraft.originalName && !providerDraft.url.trim()) {
      toast.error("请输入订阅链接 URL。");
      return;
    }
    const intervalChanged = !providerDraft.originalName || providerDraft.intervalTouched;
    let intervalSeconds: number | undefined;
    if (intervalChanged) {
      if (!providerDraft.autoUpdateEnabled) {
        intervalSeconds = 0;
      } else {
        const mins = Number(providerDraft.intervalMinutes.trim());
        if (!Number.isInteger(mins) || mins < 1 || mins > 10080) {
          toast.error("自动更新频率请输入 1–10080 分钟（1 分钟至 7 天）。");
          return;
        }
        intervalSeconds = mins * 60;
      }
    }
    const reqSession = providerSessionRef.current;
    const uaChanged =
      !providerDraft.originalName ||
      providerDraft.userAgent.trim() !== providerDraft.initialUserAgent.trim();
    const filterChanged =
      !providerDraft.originalName || providerDraft.filter !== providerDraft.initialFilter;
    const excludeFilterChanged =
      !providerDraft.originalName ||
      providerDraft.excludeFilter !== providerDraft.initialExcludeFilter;
    setBusyKey("save-provider");
    try {
      const res = await upsertProvider({
        revision: providerDraft.openedRevision,
        originalName: providerDraft.originalName,
        name: providerDraft.name,
        url: providerDraft.url.trim(),
        interval: intervalSeconds,
        filter: filterChanged ? providerDraft.filter : undefined,
        excludeFilter: excludeFilterChanged ? providerDraft.excludeFilter : undefined,
        userAgent: uaChanged ? providerDraft.userAgent.trim() : undefined,
        healthCheckEnable: providerDraft.healthCheckEnable,
      });
      toast.show(res.message, { variant: res.reloaded ? "success" : "warning" });
      if (providerSessionRef.current === reqSession) {
        setProviderModal(false);
      }
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  function openAddProxy() {
    proxySessionRef.current += 1;
    proxyPwdDirtyRef.current = false;
    setProxyDraft({
      openedRevision: state.resolved.revision,
      name: "",
      type: "socks5",
      server: "",
      port: "1080",
      username: "",
      password: "",
      clearPassword: false,
      dialerProxy:
        state.groups.find((g) => isSelectableEntityName(g.name, g.masked))?.name ?? "",
      initialDialerProxy: "",
    });
    setRevealedPwd(true);
    setProxyModal(true);
  }

  function openEditProxy(proxy: StaticProxyView) {
    proxySessionRef.current += 1;
    proxyPwdDirtyRef.current = false;
    setProxyDraft({
      openedRevision: state.resolved.revision,
      originalName: proxy.name,
      name: proxy.name,
      type: proxy.type === "http" ? "http" : "socks5",
      server: proxy.server,
      port: String(proxy.port ?? ""),
      username: proxy.username,
      password: "",
      clearPassword: false,
      dialerProxy: proxy.dialerProxy,
      initialDialerProxy: proxy.dialerProxy,
    });
    setRevealedPwd(false);
    setProxyModal(true);
  }

  async function handleSaveProxy() {
    const port = Number(proxyDraft.port);
    if (!proxyDraft.name.trim() || !proxyDraft.server.trim()) {
      toast.error("请填写节点名称与家宽 IP。");
      return;
    }
    if (proxyDraft.name !== proxyDraft.name.trim() || proxyDraft.name.includes(",")) {
      toast.error("节点名称不能包含首尾空格或逗号。");
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      toast.error("请输入 1–65535 的端口。");
      return;
    }
    const reqSession = proxySessionRef.current;
    const dialerChanged =
      !proxyDraft.originalName || proxyDraft.dialerProxy !== proxyDraft.initialDialerProxy;
    setBusyKey("save-proxy");
    try {
      const res = await upsertProxy({
        revision: proxyDraft.openedRevision,
        originalName: proxyDraft.originalName,
        name: proxyDraft.name,
        type: proxyDraft.type,
        server: proxyDraft.server.trim(),
        port,
        username: proxyDraft.username.trim(),
        password: proxyDraft.password || undefined,
        clearPassword: proxyDraft.clearPassword,
        dialerProxy: dialerChanged ? proxyDraft.dialerProxy : undefined,
      });
      toast.show(res.message, { variant: res.reloaded ? "success" : "warning" });
      if (proxySessionRef.current === reqSession) {
        setProxyModal(false);
      }
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  function openAddGroup() {
    groupSessionRef.current += 1;
    const defaultUse = (() => {
      const first = state.providers.find((p) => isSelectableEntityName(p.name, p.masked));
      return first ? [first.name] : [];
    })();
    setGroupDraft({
      openedRevision: state.resolved.revision,
      name: "",
      type: "select",
      use: defaultUse,
      initialUse: [],
      hasProtectedUse: false,
      proxies: [],
      initialProxies: [],
      filter: "",
      initialFilter: "",
      excludeFilter: "",
      initialExcludeFilter: "",
    });
    setGroupModal(true);
  }

  function openEditGroup(group: ProxyGroupView) {
    groupSessionRef.current += 1;
    const t =
      group.type === "url-test" || group.type === "fallback" || group.type === "load-balance"
        ? group.type
        : "select";
    const selectableProviderNameSet = new Set(
      state.providers
        .filter((p) => isSelectableEntityName(p.name, p.masked))
        .map((p) => p.name),
    );
    const hasProtectedUse =
      group.hasProtectedUse === true ||
      group.use.some((u) => !isSelectableEntityName(u) || !selectableProviderNameSet.has(u));
    setGroupDraft({
      openedRevision: state.resolved.revision,
      originalName: group.name,
      name: group.name,
      type: t,
      use: [...group.use],
      initialUse: [...group.use],
      hasProtectedUse,
      proxies: [...group.proxies],
      initialProxies: [...group.proxies],
      filter: group.filter,
      initialFilter: group.filter,
      excludeFilter: group.excludeFilter,
      initialExcludeFilter: group.excludeFilter,
    });
    setGroupModal(true);
  }

  async function handleSaveGroup() {
    if (!groupDraft.name.trim()) {
      toast.error("请填写代理组名称。");
      return;
    }
    if (groupDraft.name !== groupDraft.name.trim() || groupDraft.name.includes(",")) {
      toast.error("代理组名称不能包含首尾空格或逗号。");
      return;
    }
    if (groupDraft.use.length === 0 && groupDraft.proxies.length === 0) {
      toast.error("请至少选择一个订阅或节点。");
      return;
    }
    const reqSession = groupSessionRef.current;
    const arraysEqual = (a: string[], b: string[]) =>
      a.length === b.length && a.every((v, i) => v === b[i]);
    const useChanged = !groupDraft.originalName || !arraysEqual(groupDraft.use, groupDraft.initialUse);
    const proxiesChanged =
      !groupDraft.originalName || !arraysEqual(groupDraft.proxies, groupDraft.initialProxies);
    const filterChanged =
      !groupDraft.originalName || groupDraft.filter !== groupDraft.initialFilter;
    const excludeFilterChanged =
      !groupDraft.originalName || groupDraft.excludeFilter !== groupDraft.initialExcludeFilter;
    setBusyKey("save-group");
    try {
      const res = await upsertGroup({
        revision: groupDraft.openedRevision,
        originalName: groupDraft.originalName,
        name: groupDraft.name,
        type: groupDraft.type,
        use: useChanged ? groupDraft.use : undefined,
        proxies: proxiesChanged ? groupDraft.proxies : undefined,
        filter: filterChanged ? groupDraft.filter : undefined,
        excludeFilter: excludeFilterChanged ? groupDraft.excludeFilter : undefined,
      });
      toast.show(res.message, { variant: res.reloaded ? "success" : "warning" });
      if (groupSessionRef.current === reqSession) {
        setGroupModal(false);
      }
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleAdvanced() {
    const next = !showAdvanced;
    setShowAdvanced(next);
    if (next && backups === null) {
      try {
        const res = await listBackups({});
        setBackups(res.backups);
      } catch (err) {
        toast.error(errorMessage(err));
      }
    }
  }

  async function loadYaml(includeSecrets: boolean) {
    setBusyKey("yaml-load");
    setValidationMsg(null);
    try {
      const res = await getRawYaml({ includeSecrets });
      setYamlText(res.yaml);
      setYamlMasked(res.masked);
      setYamlRevision(res.revision);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  const dialerCandidates = [
    ...state.groups
      .filter((g) => isSelectableEntityName(g.name, g.masked))
      .map((g) => g.name),
    ...state.proxies
      .filter(
        (p) =>
          p.name !== proxyDraft.originalName && isSelectableEntityName(p.name, p.masked),
      )
      .map((p) => p.name),
  ];

  return (
    <View style={{ gap: 16 }}>
      {/* Section 1: Subscriptions */}
      <SectionTitle
        theme={theme}
        title={`机场订阅（${state.providers.length}）`}
        subtitle="填入机场订阅链接与可选地区筛选，供中间节点组选用。"
        action={
          <ActionButton
            theme={theme}
            label="+ 添加订阅"
            tone="primary"
            compact
            disabled={!canWrite}
            onPress={openAddProvider}
          />
        }
      />

      {state.providers.length === 0 ? (
        <EmptyState theme={theme} text="暂无机场订阅，点击右上角「+ 添加订阅」填写链接。" />
      ) : (
        state.providers.map((provider, provIdx) => {
          const sub = provider.live?.subscriptionInfo;
          const used = sub ? sub.upload + sub.download : 0;
          const pct =
            sub && sub.total > 0 ? Math.min(100, Math.round((used / sub.total) * 100)) : 0;
          const delKey = `prov:${provIdx}:${provider.name}`;
          const providerEditable =
            !provider.masked && provider.name === provider.name.trim() && !provider.name.includes(",");

          return (
            <Card key={`${provIdx}:${provider.name}`} theme={theme}>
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
                  <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "700" }}>
                    {provider.name}
                  </Text>
                  {provider.live ? (
                    <Badge theme={theme} label={`${provider.live.nodeCount} 节点`} tone="accent" />
                  ) : null}
                  <Badge
                    theme={theme}
                    label={formatIntervalShort(provider.interval)}
                    tone={provider.interval && provider.interval > 0 ? "success" : "muted"}
                  />
                  {provider.filter ? (
                    <Badge theme={theme} label={`筛选：${provider.filter}`} tone="muted" />
                  ) : null}
                </View>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  更新：{formatIsoShort(provider.live?.updatedAt)}
                </Text>
              </View>

              <Text style={{ color: c.foregroundMuted, fontSize: 12 }} selectable>
                {provider.urlMasked || "未填写链接"}
              </Text>

              {sub && sub.total > 0 ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                  已用 {formatBytes(used)} / {formatBytes(sub.total)} ({pct}%) · 到期{" "}
                  {formatExpireDate(sub.expire)}
                </Text>
              ) : null}

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {providerEditable ? (
                  <>
                    <ActionButton
                      theme={theme}
                      label={busyKey === `upd:${provIdx}:${provider.name}` ? "更新中…" : "更新订阅"}
                      compact
                      disabled={busyKey !== null || !state.live.reachable}
                      onPress={() => {
                        setBusyKey(`upd:${provIdx}:${provider.name}`);
                        void updateProvider({ kind: "proxy", name: provider.name })
                          .then((res) => {
                            toast.show(res.message, { variant: "success" });
                            onRefresh();
                          })
                          .catch((err) => toast.error(errorMessage(err)))
                          .finally(() => setBusyKey(null));
                      }}
                    />
                    <ActionButton
                      theme={theme}
                      label="编辑"
                      compact
                      disabled={!canWrite}
                      onPress={() => openEditProvider(provider)}
                    />
                    {confirmDelete?.key === delKey &&
                    confirmDelete.revision === state.resolved.revision ? (
                      <>
                        <ActionButton
                          theme={theme}
                          label="确认删除"
                          tone="danger"
                          compact
                          disabled={!canWrite || busyKey !== null}
                          onPress={() => {
                            const targetRev = confirmDelete.revision;
                            setBusyKey(delKey);
                            void deleteProvider({
                              revision: targetRev,
                              name: provider.name,
                            })
                              .then((res) => {
                                toast.show(res.message, { variant: "success" });
                                setConfirmDelete(null);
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
                          onPress={() => setConfirmDelete(null)}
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
                          setConfirmDelete({ key: delKey, revision: state.resolved.revision })
                        }
                      />
                    )}
                  </>
                ) : (
                  <Badge theme={theme} label="脱敏/特殊名称 · 请在 YAML 编辑" tone="muted" />
                )}
              </View>
            </Card>
          );
        })
      )}

      {/* Section 2: Residential Static IPs */}
      <SectionTitle
        theme={theme}
        title={`家宽 IP / 固定末跳（${state.proxies.length}）`}
        subtitle="填写 SOCKS5 / HTTP 家宽 IP 与账密，并指定前一级中间节点组（dialer-proxy）。"
        action={
          <ActionButton
            theme={theme}
            label="+ 添加家宽 IP"
            tone="primary"
            compact
            disabled={!canWrite}
            onPress={openAddProxy}
          />
        }
      />

      {state.proxies.length === 0 ? (
        <EmptyState theme={theme} text="暂无家宽 IP 节点，点击右上角「+ 添加家宽 IP」录入。" />
      ) : (
        state.proxies.map((proxy, proxyIdx) => {
          const delKey = `proxy:${proxyIdx}:${proxy.name}`;
          return (
            <Card key={`${proxyIdx}:${proxy.name}`} theme={theme} highlight={Boolean(proxy.dialerProxy)}>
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
                  <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "700" }}>
                    {proxy.name}
                  </Text>
                  <Badge theme={theme} label={proxy.type.toUpperCase()} tone="accent" />
                  {proxy.dialerProxy ? (
                    <Badge theme={theme} label={`中间跳：${proxy.dialerProxy}`} tone="success" />
                  ) : (
                    <Badge theme={theme} label="直连家宽" tone="muted" />
                  )}
                </View>
                {proxy.live ? (
                  <Text
                    style={{
                      color: delayColor(theme, proxy.live.delay),
                      fontSize: 12,
                      fontWeight: "600",
                    }}
                  >
                    {proxy.live.delay
                      ? `${proxy.live.delay} ms`
                      : proxy.live.alive
                        ? "在线"
                        : "离线"}
                  </Text>
                ) : null}
              </View>

              <Text style={{ color: c.foreground, fontSize: 13 }} selectable>
                {proxy.server}:{proxy.port ?? "?"}
                {proxy.username ? ` · 用户 ${proxy.username}` : ""}
                {proxy.hasPassword ? " · 已设密码" : ""}
              </Text>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {!proxy.masked ? (
                  <ActionButton
                    theme={theme}
                    label={busyKey === `delay:${proxyIdx}:${proxy.name}` ? "测速中…" : "测延迟"}
                    compact
                    disabled={busyKey !== null || !state.live.reachable}
                    onPress={() => {
                      setBusyKey(`delay:${proxyIdx}:${proxy.name}`);
                      void testDelay({ kind: "proxy", name: proxy.name })
                        .then((res) => {
                          toast.show(res.message, { variant: res.ok ? "success" : "warning" });
                          onRefresh();
                        })
                        .catch((err) => toast.error(errorMessage(err)))
                        .finally(() => setBusyKey(null));
                    }}
                  />
                ) : null}
                {proxy.editable ? (
                  <>
                    <ActionButton
                      theme={theme}
                      label="编辑"
                      compact
                      disabled={!canWrite}
                      onPress={() => openEditProxy(proxy)}
                    />
                    {confirmDelete?.key === delKey &&
                    confirmDelete.revision === state.resolved.revision ? (
                      <>
                        <ActionButton
                          theme={theme}
                          label="确认删除"
                          tone="danger"
                          compact
                          disabled={!canWrite || busyKey !== null}
                          onPress={() => {
                            const targetRev = confirmDelete.revision;
                            setBusyKey(delKey);
                            void deleteProxy({
                              revision: targetRev,
                              name: proxy.name,
                            })
                              .then((res) => {
                                toast.show(res.message, { variant: "success" });
                                setConfirmDelete(null);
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
                          onPress={() => setConfirmDelete(null)}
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
                          setConfirmDelete({ key: delKey, revision: state.resolved.revision })
                        }
                      />
                    )}
                  </>
                ) : (
                  <Badge
                    theme={theme}
                    label={proxy.masked ? "脱敏名称 · 请在 YAML 编辑" : "非 SOCKS5/HTTP · 请在 YAML 编辑"}
                    tone="muted"
                  />
                )}
              </View>
            </Card>
          );
        })
      )}

      {/* Collapsible Advanced Drawer */}
      <View style={{ paddingTop: 4, gap: 10 }}>
        <ActionButton
          theme={theme}
          label={showAdvanced ? "收起高级选项（代理组 / 备份回滚 / YAML）" : "展开高级选项（代理组 / 备份回滚 / YAML）"}
          compact
          onPress={() => void toggleAdvanced()}
        />

        {showAdvanced ? (
          <View style={{ gap: 12 }}>
            {/* Proxy Groups */}
            <Card theme={theme}>
              <SectionTitle
                theme={theme}
                title={`中间跳 / 代理组管理（${state.groups.length}）`}
                subtitle="将订阅组合成「手动任选」或「自动优选」代理组，供家宽 IP 前置跳或默认端口使用。"
                action={
                  <ActionButton
                    theme={theme}
                    label="+ 新建代理组"
                    compact
                    disabled={!canWrite}
                    onPress={openAddGroup}
                  />
                }
              />
              {state.groups.map((group, grpIdx) => (
                <View
                  key={`${grpIdx}:${group.name}`}
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 6,
                    paddingVertical: 4,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                    <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
                      {group.name}
                    </Text>
                    <Badge theme={theme} label={group.type} tone="muted" />
                    {group.use.length > 0 ? (
                      <Badge theme={theme} label={`订阅：${group.use.join(",")}`} tone="muted" />
                    ) : null}
                  </View>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    {group.editable ? (
                      <>
                        <ActionButton
                          theme={theme}
                          label="编辑"
                          compact
                          disabled={!canWrite}
                          onPress={() => openEditGroup(group)}
                        />
                        <ActionButton
                          theme={theme}
                          label="删除"
                          tone="danger"
                          compact
                          disabled={!canWrite || busyKey !== null}
                          onPress={() => {
                            setBusyKey(`del-grp:${grpIdx}:${group.name}`);
                            void deleteGroup({
                              revision: state.resolved.revision,
                              name: group.name,
                            })
                              .then((res) => {
                                toast.show(res.message, { variant: "success" });
                                onRefresh();
                              })
                              .catch((err) => toast.error(errorMessage(err)))
                              .finally(() => setBusyKey(null));
                          }}
                        />
                      </>
                    ) : (
                      <Badge theme={theme} label="请在 YAML 编辑" tone="muted" />
                    )}
                  </View>
                </View>
              ))}
            </Card>

            {/* Backups */}
            <Card theme={theme}>
              <SectionTitle
                theme={theme}
                title={`自动配置备份（${backups?.length ?? 0}）`}
                subtitle="每次修改都会先自动备份至 backups/ 目录，随时可一键回滚。"
                action={
                  <ActionButton
                    theme={theme}
                    label="刷新备份"
                    compact
                    onPress={() => {
                      void listBackups({})
                        .then((res) => setBackups(res.backups))
                        .catch((err) => toast.error(errorMessage(err)));
                    }}
                  />
                }
              />
              {!backups || backups.length === 0 ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>暂无插件生成的备份文件。</Text>
              ) : (
                backups.slice(0, 10).map((b) => (
                  <View
                    key={b.filename}
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 6,
                    }}
                  >
                    <Text style={{ color: c.foreground, fontSize: 12, flex: 1 }} selectable>
                      {b.filename} ({formatIsoShort(b.modifiedAt)})
                    </Text>
                    <ActionButton
                      theme={theme}
                      label="回滚"
                      compact
                      disabled={!canWrite || busyKey !== null}
                      onPress={() => {
                        setBusyKey(`restore:${b.filename}`);
                        void restoreBackup({
                          revision: state.resolved.revision,
                          filename: b.filename,
                        })
                          .then((res) => {
                            toast.show(res.message, { variant: "success" });
                            onRefresh();
                          })
                          .catch((err) => toast.error(errorMessage(err)))
                          .finally(() => setBusyKey(null));
                      }}
                    />
                  </View>
                ))
              )}
            </Card>

            {/* Raw YAML */}
            <Card theme={theme}>
              <SectionTitle
                theme={theme}
                title="YAML 配置校验与编辑"
                subtitle="仅在需要修改复杂协议或高级字段时使用；默认已对常见密钥字段脱敏。"
                action={
                  <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                    <ActionButton
                      theme={theme}
                      label="查看脱敏 YAML"
                      compact
                      disabled={busyKey !== null}
                      onPress={() => void loadYaml(false)}
                    />
                    <ActionButton
                      theme={theme}
                      label="载入完整 YAML 编辑"
                      compact
                      disabled={busyKey !== null}
                      onPress={() => void loadYaml(true)}
                    />
                  </View>
                }
              />
              {yamlText !== null ? (
                <View style={{ gap: 8 }}>
                  <TextInput
                    value={yamlText}
                    onChangeText={setYamlText}
                    editable={!yamlMasked}
                    multiline
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={{
                      backgroundColor: c.surface2,
                      borderColor: c.border,
                      borderWidth: 1,
                      borderRadius: 8,
                      padding: 10,
                      color: c.foreground,
                      fontSize: 12,
                      minHeight: 240,
                      textAlignVertical: "top",
                    }}
                  />
                  {!yamlMasked ? (
                    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                      <ActionButton
                        theme={theme}
                        label="先运行 mihomo -t 校验"
                        compact
                        disabled={busyKey !== null}
                        onPress={() => {
                          setBusyKey("yaml-val");
                          void validateYaml({ yaml: yamlText })
                            .then((res) =>
                              setValidationMsg({
                                ok: res.ok && !res.syntaxOnly,
                                output: res.output,
                              }),
                            )
                            .catch((err) => toast.error(errorMessage(err)))
                            .finally(() => setBusyKey(null));
                        }}
                      />
                      <ActionButton
                        theme={theme}
                        label="校验并保存"
                        tone="primary"
                        compact
                        disabled={!canWrite || busyKey !== null}
                        onPress={() => {
                          setBusyKey("yaml-save");
                          void saveRawYaml({ revision: yamlRevision, yaml: yamlText })
                            .then((res) => {
                              toast.show(res.message, {
                                variant: res.reloaded ? "success" : "warning",
                              });
                              setYamlRevision(res.revision);
                              setValidationMsg({ ok: true, output: res.message });
                              onRefresh();
                            })
                            .catch((err) => {
                              const msg = errorMessage(err);
                              setValidationMsg({ ok: false, output: msg });
                              toast.error(msg);
                            })
                            .finally(() => setBusyKey(null));
                        }}
                      />
                    </View>
                  ) : null}
                  {validationMsg ? (
                    <Text
                      style={{
                        color: validationMsg.ok ? c.statusSuccess : c.statusDanger,
                        fontSize: 12,
                      }}
                      selectable
                    >
                      {validationMsg.output}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </Card>
          </View>
        ) : null}
      </View>

      {/* Subscription Modal */}
      <Modal
        title={providerDraft.originalName ? `编辑订阅：${providerDraft.originalName}` : "添加机场订阅"}
        open={providerModal}
        onOpenChange={(open) => {
          if (!open) providerSessionRef.current += 1;
          setProviderModal(open);
        }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Field
              theme={theme}
              label="订阅名称"
              placeholder="例如 airport-us"
              value={providerDraft.name}
              onChangeText={(value) => setProviderDraft((prev) => ({ ...prev, name: value }))}
            />
            <Field
              theme={theme}
              label="订阅链接 URL"
              hint={providerDraft.originalName && !revealedUrl ? "留空保持原链接不变。" : undefined}
              placeholder={providerDraft.originalName ? "留空保持原链接" : "https://..."}
              value={providerDraft.url}
              onChangeText={(value) => {
                providerUrlDirtyRef.current = true;
                setProviderDraft((prev) => ({ ...prev, url: value }));
              }}
            />
            {providerDraft.originalName && !revealedUrl ? (
              <ActionButton
                theme={theme}
                label="显示并编辑原链接"
                compact
                onPress={() => {
                  const reqSession = providerSessionRef.current;
                  const reqName = providerDraft.originalName!;
                  const reqRev = providerDraft.openedRevision;
                  void revealSecret({
                    kind: "proxy-provider",
                    name: reqName,
                    revision: reqRev,
                  })
                    .then((res) => {
                      if (
                        providerSessionRef.current !== reqSession ||
                        providerUrlDirtyRef.current
                      ) {
                        return;
                      }
                      setProviderDraft((prev) => {
                        if (prev.originalName !== reqName || prev.openedRevision !== reqRev) {
                          return prev;
                        }
                        return { ...prev, url: res.value };
                      });
                      setRevealedUrl(true);
                    })
                    .catch((err) => toast.error(errorMessage(err)));
                }}
              />
            ) : null}
            <Field
              theme={theme}
              label="节点地区 / 关键词筛选（可选）"
              hint="正则表达式，例如 (?i)(?:US-|美国|🇺🇸).*CMIN 或 日本|新加坡"
              placeholder="留空导入全部节点"
              value={providerDraft.filter}
              onChangeText={(value) => setProviderDraft((prev) => ({ ...prev, filter: value }))}
            />
            <Field
              theme={theme}
              label="排除关键词（可选）"
              placeholder="例如 (?i)IPv6|到期|流量"
              value={providerDraft.excludeFilter}
              onChangeText={(value) =>
                setProviderDraft((prev) => ({ ...prev, excludeFilter: value }))
              }
            />
            <Field
              theme={theme}
              label="User-Agent（可选）"
              placeholder="Clash.Meta"
              value={providerDraft.userAgent}
              onChangeText={(value) => setProviderDraft((prev) => ({ ...prev, userAgent: value }))}
            />
            <ToggleRow
              theme={theme}
              label="启用订阅自动定时更新"
              hint="开启后 Mihomo 按下方间隔自动拉取最新订阅；关闭则仅手动点击「更新订阅」时拉取。"
              value={providerDraft.autoUpdateEnabled}
              onValueChange={(value) =>
                setProviderDraft((prev) => ({
                  ...prev,
                  autoUpdateEnabled: value,
                  intervalTouched: true,
                }))
              }
            />
            {providerDraft.autoUpdateEnabled ? (
              <View style={{ gap: 6 }}>
                <Field
                  theme={theme}
                  label="自动更新频率（分钟）"
                  hint="范围 1–10080 分钟（1 分钟至 7 天），默认 60 分钟。"
                  placeholder="60"
                  value={providerDraft.intervalMinutes}
                  onChangeText={(value) =>
                    setProviderDraft((prev) => ({
                      ...prev,
                      intervalMinutes: value,
                      intervalTouched: true,
                    }))
                  }
                />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {(
                    [
                      ["30", "30 分钟"],
                      ["60", "60 分钟"],
                      ["360", "6 小时"],
                      ["1440", "24 小时"],
                    ] as const
                  ).map(([mins, label]) => (
                    <Chip
                      key={mins}
                      theme={theme}
                      label={label}
                      selected={providerDraft.intervalMinutes.trim() === mins}
                      onPress={() =>
                        setProviderDraft((prev) => ({
                          ...prev,
                          intervalMinutes: mins,
                          intervalTouched: true,
                        }))
                      }
                    />
                  ))}
                </View>
              </View>
            ) : null}
            <ToggleRow
              theme={theme}
              label="自动定时测速（health-check）"
              value={providerDraft.healthCheckEnable}
              onValueChange={(value) =>
                setProviderDraft((prev) => ({ ...prev, healthCheckEnable: value }))
              }
            />
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <ActionButton
                theme={theme}
                label="取消"
                onPress={() => {
                  providerSessionRef.current += 1;
                  setProviderModal(false);
                }}
              />
              <ActionButton
                theme={theme}
                label={busyKey === "save-provider" ? "保存中…" : "校验并保存"}
                tone="primary"
                disabled={busyKey !== null}
                onPress={() => void handleSaveProvider()}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      {/* Residential Static Proxy Modal */}
      <Modal
        title={proxyDraft.originalName ? `编辑家宽 IP：${proxyDraft.originalName}` : "添加家宽 IP（固定末跳）"}
        open={proxyModal}
        onOpenChange={(open) => {
          if (!open) proxySessionRef.current += 1;
          setProxyModal(open);
        }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Field
              theme={theme}
              label="节点名称"
              placeholder="例如 RES-US-STATIC"
              value={proxyDraft.name}
              onChangeText={(value) => setProxyDraft((prev) => ({ ...prev, name: value }))}
            />
            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>协议</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {(["socks5", "http"] as const).map((t) => (
                  <Chip
                    key={t}
                    theme={theme}
                    label={t.toUpperCase()}
                    selected={proxyDraft.type === t}
                    onPress={() => setProxyDraft((prev) => ({ ...prev, type: t }))}
                  />
                ))}
              </View>
            </View>
            <Field
              theme={theme}
              label="家宽 IP / 主机"
              placeholder="例如 203.0.113.10"
              value={proxyDraft.server}
              onChangeText={(value) => setProxyDraft((prev) => ({ ...prev, server: value }))}
            />
            <Field
              theme={theme}
              label="端口"
              placeholder="例如 1337"
              value={proxyDraft.port}
              onChangeText={(value) => setProxyDraft((prev) => ({ ...prev, port: value }))}
            />
            <Field
              theme={theme}
              label="用户名（可选）"
              value={proxyDraft.username}
              onChangeText={(value) => setProxyDraft((prev) => ({ ...prev, username: value }))}
            />
            <Field
              theme={theme}
              label="密码（可选）"
              hint={proxyDraft.originalName && !revealedPwd ? "留空保持原密码不变。" : undefined}
              placeholder={proxyDraft.originalName ? "留空保持原密码" : "可选"}
              secureTextEntry={!revealedPwd}
              value={proxyDraft.password}
              onChangeText={(value) => {
                proxyPwdDirtyRef.current = true;
                setProxyDraft((prev) => ({ ...prev, password: value, clearPassword: false }));
              }}
            />
            {proxyDraft.originalName ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {!revealedPwd ? (
                  <ActionButton
                    theme={theme}
                    label="显示原密码"
                    compact
                    onPress={() => {
                      const reqSession = proxySessionRef.current;
                      const reqName = proxyDraft.originalName!;
                      const reqRev = proxyDraft.openedRevision;
                      void revealSecret({
                        kind: "proxy",
                        name: reqName,
                        revision: reqRev,
                      })
                        .then((res) => {
                          if (
                            proxySessionRef.current !== reqSession ||
                            proxyPwdDirtyRef.current
                          ) {
                            return;
                          }
                          setProxyDraft((prev) => {
                            if (prev.originalName !== reqName || prev.openedRevision !== reqRev) {
                              return prev;
                            }
                            return { ...prev, password: res.value };
                          });
                          setRevealedPwd(true);
                        })
                        .catch((err) => toast.error(errorMessage(err)));
                    }}
                  />
                ) : null}
                <Chip
                  theme={theme}
                  label="保存时清空密码"
                  selected={proxyDraft.clearPassword}
                  onPress={() => {
                    proxyPwdDirtyRef.current = true;
                    setProxyDraft((prev) => ({
                      ...prev,
                      clearPassword: !prev.clearPassword,
                      password: !prev.clearPassword ? "" : prev.password,
                    }));
                  }}
                />
              </View>
            ) : null}

            <View style={{ gap: 6 }}>
              <Field
                theme={theme}
                label="前一级中间跳（dialer-proxy，可选）"
                hint="选择美国节点组作为中间跳，即可构成「中间任选节点 → 固定家宽 IP」链式代理。"
                placeholder="留空则直连该家宽 IP"
                value={proxyDraft.dialerProxy}
                onChangeText={(value) => setProxyDraft((prev) => ({ ...prev, dialerProxy: value }))}
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Chip
                  theme={theme}
                  label="无中间跳"
                  selected={proxyDraft.dialerProxy === ""}
                  onPress={() => setProxyDraft((prev) => ({ ...prev, dialerProxy: "" }))}
                />
                {dialerCandidates.map((cand) => (
                  <Chip
                    key={cand}
                    theme={theme}
                    label={cand}
                    selected={proxyDraft.dialerProxy === cand}
                    onPress={() => setProxyDraft((prev) => ({ ...prev, dialerProxy: cand }))}
                  />
                ))}
              </View>
            </View>

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <ActionButton
                theme={theme}
                label="取消"
                onPress={() => {
                  proxySessionRef.current += 1;
                  setProxyModal(false);
                }}
              />
              <ActionButton
                theme={theme}
                label={busyKey === "save-proxy" ? "保存中…" : "校验并保存"}
                tone="primary"
                disabled={busyKey !== null}
                onPress={() => void handleSaveProxy()}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      {/* Group Modal (inside Advanced) */}
      <Modal
        title={groupDraft.originalName ? `编辑代理组：${groupDraft.originalName}` : "新建代理组"}
        open={groupModal}
        onOpenChange={(open) => {
          if (!open) groupSessionRef.current += 1;
          setGroupModal(open);
        }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Field
              theme={theme}
              label="代理组名称"
              placeholder="例如 US-TRANSIT"
              value={groupDraft.name}
              onChangeText={(value) => setGroupDraft((prev) => ({ ...prev, name: value }))}
            />
            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>选择方式</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {(
                  [
                    ["select", "手动任选 (select)"],
                    ["url-test", "自动优选 (url-test)"],
                    ["fallback", "故障切换 (fallback)"],
                  ] as const
                ).map(([t, label]) => (
                  <Chip
                    key={t}
                    theme={theme}
                    label={label}
                    selected={groupDraft.type === t}
                    onPress={() => setGroupDraft((prev) => ({ ...prev, type: t }))}
                  />
                ))}
              </View>
            </View>
            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>关联订阅</Text>
              {(() => {
                const selectableProviderNameSet = new Set(
                  state.providers
                    .filter((p) => isSelectableEntityName(p.name, p.masked))
                    .map((p) => p.name),
                );
                const groupModalHasProtectedUse =
                  Boolean(groupDraft.originalName) &&
                  (groupDraft.hasProtectedUse ||
                    groupDraft.initialUse.some(
                      (u) => !isSelectableEntityName(u) || !selectableProviderNameSet.has(u),
                    ));
                return (
                  <>
                    {groupModalHasProtectedUse ? (
                      <Text style={{ color: c.statusWarning, fontSize: 11 }}>
                        当前代理组包含脱敏或受保护的订阅，为防误删已锁定订阅范围（请在高级 YAML 中增删订阅）；下方地区筛选仍可安全修改。
                      </Text>
                    ) : null}
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {state.providers
                        .filter((p) => isSelectableEntityName(p.name, p.masked))
                        .map((p) => (
                          <Chip
                            key={p.name}
                            theme={theme}
                            label={p.name}
                            selected={groupDraft.use.includes(p.name)}
                            disabled={groupModalHasProtectedUse}
                            onPress={() => {
                              if (groupModalHasProtectedUse) return;
                              setGroupDraft((prev) => ({
                                ...prev,
                                use: prev.use.includes(p.name)
                                  ? prev.use.filter((x) => x !== p.name)
                                  : [...prev.use, p.name],
                              }));
                            }}
                          />
                        ))}
                    </View>
                  </>
                );
              })()}
            </View>
            <View style={{ gap: 6 }}>
              <Field
                theme={theme}
                label="节点筛选正则（可选）"
                placeholder="例如 (?i)US|美国"
                value={groupDraft.filter}
                onChangeText={(value) => setGroupDraft((prev) => ({ ...prev, filter: value }))}
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Chip
                  theme={theme}
                  label="仅美国节点"
                  selected={groupDraft.filter === US_ONLY_FILTER}
                  onPress={() =>
                    setGroupDraft((prev) => ({ ...prev, filter: US_ONLY_FILTER }))
                  }
                />
                <Chip
                  theme={theme}
                  label="仅美国 CMIN"
                  selected={groupDraft.filter === US_CMIN_FILTER}
                  onPress={() =>
                    setGroupDraft((prev) => ({ ...prev, filter: US_CMIN_FILTER }))
                  }
                />
                <Chip
                  theme={theme}
                  label="不限制地区"
                  selected={groupDraft.filter === ""}
                  onPress={() => setGroupDraft((prev) => ({ ...prev, filter: "" }))}
                />
              </View>
            </View>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <ActionButton
                theme={theme}
                label="取消"
                onPress={() => {
                  groupSessionRef.current += 1;
                  setGroupModal(false);
                }}
              />
              <ActionButton
                theme={theme}
                label={busyKey === "save-group" ? "保存中…" : "校验并保存"}
                tone="primary"
                disabled={busyKey !== null}
                onPress={() => void handleSaveGroup()}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
