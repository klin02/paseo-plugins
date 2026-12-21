import { useRpc, type PluginPopoverProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { geminiCost, millionTokens, totalGeminiCost } from "../shared/gemini-cost.ts";
import { getAgyUsage, type AgySnapshot } from "../shared/agy.ts";
import { getQuota } from "../shared/quota.ts";
import { getTelemetry } from "../shared/telemetry.ts";

const quotaRefreshMs = 60_000;
const telemetryRefreshMs = 15_000;
const telemetryRetryMs = 5 * 60_000;
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const rankingPeriods = [
  { id: "today", label: "Today" },
  { id: "month", label: "This month" },
] as const;

function useQuota(hostId: string, poll = false) {
  const get = useRpc(getQuota);
  return useQuery({
    queryKey: ["kxyai-account-quota", hostId],
    queryFn: () => get({}),
    staleTime: quotaRefreshMs,
    refetchInterval: poll ? quotaRefreshMs : false,
    retry: false,
  });
}

function useTelemetry(hostId: string, poll = false) {
  const get = useRpc(getTelemetry);
  const refreshDetails = useRef(false);
  const query = useQuery({
    queryKey: ["kxyai-telemetry", hostId],
    queryFn: () => {
      const force = refreshDetails.current;
      refreshDetails.current = false;
      return get({ refreshDetails: force });
    },
    staleTime: telemetryRefreshMs,
    refetchInterval: ({ state }) =>
      poll && (state.data?.status === "ready" ? telemetryRefreshMs : telemetryRetryMs),
    retry: false,
  });
  return {
    data: query.data,
    isError: query.isError,
    isFetching: query.isFetching,
    refresh: async () => {
      refreshDetails.current = true;
      try {
        await query.refetch();
      } finally {
        refreshDetails.current = false;
      }
    },
  };
}

function formatEstimate(cost: number | null) {
  if (cost == null) return "费率未知";
  return cost > 0 && cost < 0.01 ? "<$0.01" : usd.format(cost);
}

function seconds(milliseconds?: number | null) {
  return milliseconds == null ? "—" : `${(milliseconds / 1000).toFixed(2)}s`;
}

function tokensPerSecond(tps: number | null) {
  return tps == null ? "—" : tps.toFixed(1);
}

function formatAddOnFunds(funds?: { balance: number; used?: number | null } | null) {
  const used = funds?.used == null ? "—" : usd.format(funds.used);
  const balance = funds ? usd.format(funds.balance) : "—";
  return `${used} / ${balance}`;
}

function TelemetryDetails({
  telemetry: { data, isError },
  theme,
}: {
  telemetry: ReturnType<typeof useTelemetry>;
  theme: PluginPopoverProps["theme"];
}) {
  const heading = { color: theme.colors.foreground, fontWeight: "600" } as const;
  const muted = { color: theme.colors.foregroundMuted };

  if ((isError && data?.status !== "ready") || data?.status === "unavailable") {
    return <Text style={muted}>KXYAI telemetry is temporarily unavailable.</Text>;
  }
  if (data?.status === "unauthorized") {
    return <Text style={muted}>Run authorize.sh on the Paseo host to connect KXYAI performance data.</Text>;
  }
  if (!data) return null;

  return (
    <>
      {isError && <Text style={muted}>Refresh failed. Showing the last successful read.</Text>}
      <Text style={muted} testID="kxyai-telemetry-summary">
        Active requests {data.concurrency ?? "—"} · Average upload {seconds(data.averageUploadMs)}
        {" · "}Average first token {seconds(data.averageFirstMs)} · Average TPS {tokensPerSecond(data.averageTps)}
      </Text>
      <View style={{ gap: 8 }} testID="kxyai-model-performance">
        <Text style={heading}>Model performance · Last 100 requests{data.stale?.usage ? " (stale)" : ""}</Text>
        {data.models?.length ? data.models.map(({ model, samples, uploadMs, firstMs, tps }) => (
          <View key={model} style={{ gap: 2 }}>
            <Text style={heading}>{model}</Text>
            <Text style={muted}>
              Upload {seconds(uploadMs)} · First token {seconds(firstMs)} · {tokensPerSecond(tps)} TPS
              {" · "}{samples} {samples === 1 ? "request" : "requests"}
            </Text>
          </View>
        )) : (
          <Text style={muted}>{data.models ? "No recent requests." : "Model performance unavailable."}</Text>
        )}
      </View>
      <View style={{ gap: 8 }} testID="kxyai-channel-status">
        <Text style={heading}>Channel status{data.stale?.channels ? " (stale)" : ""}</Text>
        {data.channels?.length ? data.channels.map(({ name, model, status, latencyMs, availability7d }, index) => (
          <View key={`${name}-${model}-${index}`} style={{ gap: 2 }}>
            <Text style={heading}>{name} · {status.replaceAll("_", " ")}</Text>
            <Text style={muted}>
              {model} · Probe {seconds(latencyMs)} · 7d uptime {availability7d == null ? "—" : `${availability7d.toFixed(2)}%`}
            </Text>
          </View>
        )) : (
          <Text style={muted}>{data.channels ? "No channels reported." : "Channel status unavailable."}</Text>
        )}
      </View>
      <View style={{ gap: 8 }} testID="kxyai-recent-errors">
        <Text style={heading}>Recent errors{data.stale?.errors ? " (stale)" : ""}</Text>
        {data.errors?.length ? data.errors.map(({ model, statusCode, category, createdAt }, index) => (
          <Text key={`${createdAt}-${index}`} style={muted}>
            {statusCode} · {category} · {model || "Unknown model"} · {new Date(createdAt).toLocaleString()}
          </Text>
        )) : (
          <Text style={muted}>{data.errors ? "No recent errors." : "Error history unavailable."}</Text>
        )}
      </View>
    </>
  );
}

function useGeminiUsage(hostId: string, poll = false) {
  const getLocal = useRpc(getAgyUsage);
  return useQuery({
    queryKey: ["kxyai-agy-calendar-daily", hostId],
    queryFn: () => getLocal({}),
    staleTime: quotaRefreshMs,
    refetchInterval: ({ state }) => {
      if (!poll) return false;
      if (state.data?.status === "scanning") return 2_000;
      const data = state.data?.data;
      const resets = [data?.dailyReset, data?.weeklyReset].filter((s): s is string => !!s);
      return Math.min(quotaRefreshMs, ...resets.map(end => Math.max(2_000, Date.parse(end) - Date.now() + 100)));
    },
    retry: false,
  });
}

function geminiPeriod(data: AgySnapshot | undefined, period: "daily" | "weekly") {
  const end = period === "weekly" ? data?.weeklyReset : data?.dailyReset;
  const tally = end && Date.parse(end) > Date.now() ? data?.[period] : null;
  const models = tally && data ? data.models.flatMap(row => {
    const usage = row[period];
    return usage?.calls ? [{ model: row.model, usage, cost: geminiCost(row.model, usage, row.rate) }] : [];
  }) : [];
  const { total, partial } = totalGeminiCost(models.map(row => row.cost));
  const price = tally ? `${formatEstimate(total)}${partial ? " (部分)" : ""}` : "—";
  return { tally, models, price };
}

function QuotaPopover({ host, theme }: PluginPopoverProps) {
  const local = useGeminiUsage(host.id);
  const agy = local.data?.status === "ready" ? local.data.data : undefined;
  const quota = useQuota(host.id);
  const telemetry = useTelemetry(host.id);
  const { data, error } = quota;
  const account = telemetry.data?.status === "ready" ? telemetry.data : null;
  const funds = account?.addOnFunds;
  const oldFunds = funds && (telemetry.isError || account?.stale?.addOnFunds);
  const daily = data?.periods.find(({ id }) => id === "daily");
  const todayCost = data?.todayActualCost == null ? "—" : usd.format(data.todayActualCost);
  const dailyLimit = daily ? usd.format(daily.limit) : "—";
  const muted = { color: theme.colors.foregroundMuted };
  const money = { color: theme.colors.foreground };
  const isFetching = quota.isFetching || telemetry.isFetching || local.isFetching;
  return (
    <ScrollView
      style={{ flex: 1, minHeight: 0 }}
      contentContainerStyle={{ padding: 16, gap: 12 }}
      testID="kxyai-usage-scroll"
    >
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 16 }}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>KXYAI usage</Text>
        <Pressable
          accessibilityRole="button"
          disabled={isFetching}
          onPress={() => void Promise.all([quota.refetch(), telemetry.refresh(), local.refetch()])}
        >
          <Text style={{ color: theme.colors.foreground }}>{isFetching ? "Refreshing…" : "Refresh"}</Text>
        </Pressable>
      </View>
      {error && <Text style={muted}>Refresh failed. {error.message}</Text>}
      {data && data.todayActualCost == null && !error &&
        <Text style={muted}>{data.accountError ?? "KXYAI website daily costs are unavailable."}</Text>}
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 16 }} testID="kxyai-today-actual-cost">
        <Text style={muted}>Daily{data?.todayActualCost != null && (error || data.stale?.spending) ? " (stale)" : ""}</Text>
        <Text style={money}>{todayCost} / {dailyLimit}</Text>
      </View>
      {data?.periods.filter(({ id }) => id !== "daily").map(({ id, label, used, limit }) => (
        <View key={id} style={{ flexDirection: "row", justifyContent: "space-between", gap: 16 }}>
          <Text style={muted}>{label}</Text>
          <Text style={money}>{usd.format(used)} / {usd.format(limit)}</Text>
        </View>
      ))}
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 16 }} testID="kxyai-add-on-funds">
        <Text style={muted}>Add-on{oldFunds ? " (stale)" : ""}</Text>
        <Text style={money}>{formatAddOnFunds(funds)}</Text>
      </View>
      <View style={{ gap: 5 }} testID="kxyai-local-agy">
        {local.isError && <Text style={muted}>本机用量读取失败。{agy ? "以下为上次结果。" : ""}</Text>}
        {agy ? <>
          {(["daily", "weekly"] as const).map(period => {
            const { tally, models, price } = geminiPeriod(agy, period);
            const label = period === "weekly" ? "Gemini Weekly" : "Gemini Daily";
            return <View key={period} style={{ gap: 2 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ ...money, fontWeight: "600" }}>{label}</Text>
                <Text style={money}>{tally ? `${price} / ${millionTokens(tally.tokens)}` : "—"}</Text>
              </View>
              {tally && models.map(row => <View key={row.model} style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ ...muted, flexShrink: 1 }}>{row.model}</Text>
                <Text style={muted}>{formatEstimate(row.cost)} / {millionTokens(row.usage.tokens)}</Text>
              </View>)}
            </View>;
          })}
          {agy.skippedDbs > 0 &&
            <Text style={muted}>有 {agy.skippedDbs} 个数据库未能读取。</Text>}
        </> : !local.isError && <Text style={muted}>正在统计本机 agy 会话…</Text>}
      </View>
      <View style={{ gap: 8 }}>
        <Text style={{ ...money, fontWeight: "700" }}>KXYAI 运行指标</Text>
        <TelemetryDetails telemetry={telemetry} theme={theme} />
      </View>
      {data && rankingPeriods.map(({ id, label }) => (
        <View key={id} style={{ gap: 8 }} testID={`kxyai-model-costs-${id}`}>
          <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>
            Model costs · {label}{data.modelCosts[id] && (error || data.stale?.[id]) ? " (stale)" : ""}
          </Text>
          {data.modelCosts[id]?.length ? data.modelCosts[id].map(({ model, cost }) => (
            <View key={model} style={{ flexDirection: "row", justifyContent: "space-between", gap: 16 }}>
              <Text style={{ color: theme.colors.foregroundMuted, flexShrink: 1 }}>{model}</Text>
              <Text style={{ color: theme.colors.foreground }}>
                {cost > 0 && cost < 0.01 ? "<$0.01" : usd.format(cost)}
              </Text>
            </View>
          )) : (
            <Text style={muted}>{data.modelCosts[id] ? "No model costs reported." : "Model costs unavailable."}</Text>
          )}
        </View>
      ))}
    </ScrollView>
  );
}

export function QuotaSidebar({ host, theme, openPopover }: PluginSidebarItemProps) {
  const [rowWidth, setRowWidth] = useState(0);
  const { data, isError } = useQuota(host.id, true);
  const telemetry = useTelemetry(host.id, true);
  const local = useGeminiUsage(host.id, true);
  const agy = local.data?.status === "ready" ? local.data.data : undefined;
  const actualCost = data?.todayActualCost;
  const cost = actualCost == null ? "—" : usd.format(actualCost);
  const usage = `今日 ${cost}${actualCost != null && (isError || data?.stale?.spending) ? " (旧)" : ""}`;
  const metrics = telemetry.data?.status === "ready" ? telemetry.data : null;
  const oldPerformance = telemetry.isError || metrics?.stale?.usage;
  const funds = metrics?.addOnFunds;
  const summary = [usage];
  if (funds) {
    const oldFunds = telemetry.isError || metrics?.stale?.addOnFunds;
    summary.push(`Add-on ${usd.format(funds.balance)}${oldFunds ? " (旧)" : ""}`);
  }
  summary.push(`Gemini ${geminiPeriod(agy, "daily").price} / ${geminiPeriod(agy, "weekly").price}${local.isError && agy ? " (旧)" : ""}`);
  if (metrics) {
    summary.push(
      `并发 ${metrics.concurrency ?? "—"}${telemetry.isError && metrics.concurrency != null ? " (旧)" : ""}`,
      `上传 ${seconds(metrics.averageUploadMs)}${oldPerformance && metrics.averageUploadMs != null ? " (旧)" : ""}`,
      `首字 ${seconds(metrics.averageFirstMs)}${oldPerformance && metrics.averageFirstMs != null ? " (旧)" : ""}`,
      `TPS ${tokensPerSecond(metrics.averageTps)}${oldPerformance && metrics.averageTps != null ? " (旧)" : ""}`,
    );
  }
  const textStyle = { color: theme.colors.foregroundMuted, fontSize: metrics ? 12 : undefined };
  return (
    <View onLayout={({ nativeEvent }) => setRowWidth(nativeEvent.layout.width)}>
      <SidebarRow
        icon="Gauge"
        label="KXYAI"
        onPress={() => openPopover(QuotaPopover)}
        trailing={
          <View
            style={{
              // Leave room for the icon, title, and the host row's horizontal padding.
              maxWidth: rowWidth > 0 ? Math.max(0, rowWidth - 84) : 140,
              flexDirection: "row",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              columnGap: 4,
            }}
            testID="kxyai-daily-used"
          >
            {summary.map(value => <Text key={value} style={textStyle}>{value}</Text>)}
          </View>
        }
      />
    </View>
  );
}
