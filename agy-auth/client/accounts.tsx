import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { listAccounts, readQuota, reloadAgents, saveAccount, switchAccount } from "../shared/accounts";

type Action = { kind: "switch"; id: string } | { kind: "save" } | { kind: "reload" };

export function AccountsScreen({ theme, host }: PluginScreenProps) {
  const read = useRpc(listAccounts);
  const quotaRpc = useRpc(readQuota);
  const saveRpc = useRpc(saveAccount);
  const switchRpc = useRpc(switchAccount);
  const reloadRpc = useRpc(reloadAgents);
  const queryClient = useQueryClient();
  const accountKey = ["paseo-agy-auth", host.id, "accounts"];
  const quotaKey = ["paseo-agy-auth", host.id, "quota"];
  const [confirmation, setConfirmation] = useState<{ label: string; action: Action }>();
  const [notice, setNotice] = useState("");
  const accountQuery = useQuery({ queryKey: accountKey, queryFn: () => read({}), retry: false });
  const quota = useQuery({
    queryKey: quotaKey, queryFn: () => quotaRpc({}),
    enabled: !!accountQuery.data?.accounts.length, staleTime: 60_000, retry: false,
    refetchOnWindowFocus: false,
  });
  const action = useMutation({
    mutationFn: async (input: Action) => {
      if (input.kind === "reload") {
        const result = await reloadRpc({});
        return result.reloaded + result.skipped + result.failed === 0
          ? "没有需要重载的 Antigravity 会话。"
          : `已重载 ${result.reloaded} 个，跳过 ${result.skipped} 个，失败 ${result.failed} 个。`;
      }
      const state = input.kind === "save" ? await saveRpc({}) : await switchRpc({ id: input.id });
      queryClient.setQueryData(accountKey, state);
      void queryClient.invalidateQueries({ queryKey: quotaKey });
      return input.kind === "save"
        ? "已保存当前 CLI 登录。"
        : "已切换 CLI 登录。新会话会使用新登录，已打开的空闲会话可以重载。";
    },
    onSuccess: setNotice,
    onError: () => { void accountQuery.refetch(); },
  });
  const colors = theme.colors;
  const text = { color: colors.foreground };
  const muted = { ...text, opacity: 0.7 };
  const button = (title: string, onPress: () => void, disabled = action.isPending) => (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={{ alignSelf: "flex-start", paddingHorizontal: 13, paddingVertical: 10, borderRadius: 8,
        backgroundColor: colors.accent, opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ color: colors.accentForeground, fontWeight: "600" }}>{title}</Text>
    </Pressable>
  );
  const current = accountQuery.data?.current;
  const saved = accountQuery.data?.accounts ?? [];
  const error = action.error ?? accountQuery.error ?? quota.error;
  const start = (input: Action) => { setNotice(""); action.mutate(input); };
  return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }}
    contentContainerStyle={{ padding: 20, gap: 16, width: "100%", maxWidth: 840, alignSelf: "center" }}>
    <Text style={[text, { fontSize: 20, fontWeight: "600" }]}>
      当前 CLI 登录　{current?.email ?? current?.alias ?? (accountQuery.isPending ? "读取中…" : "未识别")}
    </Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {button("刷新额度", () => {
        action.reset();
        setNotice("");
        void accountQuery.refetch();
        if (saved.length) void quota.refetch();
      }, action.isPending || quota.isFetching || accountQuery.isFetching)}
      {accountQuery.isSuccess && current?.stored !== true &&
        button("保存当前登录", () => start({ kind: "save" }))}
      {button("重载空闲 agy 会话", () => setConfirmation({
        label: "重载此主机上打开且空闲的 Antigravity 会话？正在工作或等待处理的会话会跳过。",
        action: { kind: "reload" },
      }))}
    </View>
    {confirmation && <View style={{ gap: 10 }}>
      <Text style={text}>{confirmation.label}</Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        {button("确认", () => { setConfirmation(undefined); start(confirmation.action); })}
        {button("取消", () => setConfirmation(undefined))}
      </View>
    </View>}
    {notice && <Text accessibilityLiveRegion="polite" style={text}>{notice}</Text>}
    {error && <Text accessibilityLiveRegion="polite" style={text}>{error.message}</Text>}
    {quota.isFetching && <Text style={muted}>正在查询已保存账号的额度…</Text>}
    {!saved.length && accountQuery.isSuccess &&
      <Text style={muted}>暂无已保存账号。请先在 Paseo 主机上通过官方 agy 登录，再点「保存当前登录」。</Text>}
    {saved.map((row, index) => {
      const { id } = row;
      const name = row.alias || row.email || id || "Antigravity";
      const active = !!id && id === current?.id;
      const balance = quota.data?.accounts.find((entry) => entry.id === id);
      return <View key={id ?? index} style={{ backgroundColor: colors.surface1, padding: 16, borderRadius: 12, gap: 10 }}>
        <Text style={[text, { fontSize: 16, fontWeight: "600" }]}>{name}{active ? " · 当前" : ""}</Text>
        {!!row.alias && !!row.email && <Text style={muted}>{row.email}</Text>}
        {balance?.usage_error && <Text style={muted}>{balance.usage_error}</Text>}
        {balance?.groups?.map((group) => <View key={group.name} style={{ gap: 4 }}>
          <Text style={[text, { fontWeight: "600" }]}>{group.name}</Text>
          {group.buckets.map((bucket) => <Text key={bucket.id} style={muted}>
            {`${bucket.name} · ${bucket.window} 剩余 ${bucket.remaining_percent}%${bucket.reset_time ? " · " + new Date(bucket.reset_time).toLocaleString() + " 重置" : ""}`}
          </Text>)}
        </View>)}
        {id && !active && button("切换到此账号", () => setConfirmation({
          label: `将此主机的默认 CLI 登录切换到 ${name}？`,
          action: { kind: "switch", id },
        }))}
      </View>;
    })}
  </ScrollView>;
}
