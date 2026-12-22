import { useState } from "react";
import { Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { getStateRpc, reloadConfigRpc } from "../shared/contracts.ts";
import { ConfigTab } from "./ConfigTab.tsx";
import { PortsRulesTab } from "./PortsRulesTab.tsx";
import { ActionButton, Badge, Card, Chip, errorMessage } from "./styles.tsx";

type TabId = "ports" | "config";

export function MainScreen({ theme, layout, host }: PluginScreenProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const fetchState = useRpc(getStateRpc);
  const reloadConfig = useRpc(reloadConfigRpc);

  const [activeTab, setActiveTab] = useState<TabId>("ports");
  const [reloading, setReloading] = useState(false);

  const stateQuery = useQuery({
    queryKey: ["clash-manager", "state", host.id],
    queryFn: () => fetchState({}),
    refetchOnWindowFocus: false,
  });

  const c = theme.colors;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["clash-manager", "state", host.id] });
  };

  async function handleHotReload() {
    setReloading(true);
    try {
      const res = await reloadConfig({});
      toast.show(res.message, { variant: "success" });
      refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setReloading(false);
    }
  }

  const data = stateQuery.data;
  const canWrite = Boolean(
    data &&
      !data.resolved.settingsError &&
      !data.resolved.configError &&
      data.resolved.revision &&
      data.resolved.mihomoBinary,
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      {/* Clean 2-tab Header */}
      <View
        style={{
          paddingHorizontal: layout.compact ? 12 : 20,
          paddingTop: 12,
          paddingBottom: 10,
          borderBottomWidth: 1,
          borderBottomColor: c.border,
          gap: 10,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <Text style={{ color: c.foreground, fontSize: 18, fontWeight: "700" }}>
              Clash / Mihomo
            </Text>
            {data ? (
              <Badge
                theme={theme}
                label={
                  data.live.reachable
                    ? `在线 · ${data.live.version ?? "Mihomo"}`
                    : "控制器离线"
                }
                tone={data.live.reachable ? "success" : "danger"}
              />
            ) : null}
          </View>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <ActionButton
              theme={theme}
              label={stateQuery.isFetching ? "刷新中…" : "刷新"}
              compact
              disabled={stateQuery.isFetching}
              onPress={refresh}
            />
            <ActionButton
              theme={theme}
              label={reloading ? "重载中…" : "重载配置"}
              compact
              disabled={reloading || !canWrite || !data?.live.reachable}
              onPress={() => void handleHotReload()}
            />
          </View>
        </View>

        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Chip
            theme={theme}
            label="端口与规则"
            selected={activeTab === "ports"}
            onPress={() => setActiveTab("ports")}
          />
          <Chip
            theme={theme}
            label="订阅与家宽"
            selected={activeTab === "config"}
            onPress={() => setActiveTab("config")}
          />
        </View>
      </View>

      {stateQuery.isLoading ? (
        <Loading />
      ) : stateQuery.isError ? (
        <View style={{ padding: 20 }}>
          <Card theme={theme}>
            <Text style={{ color: c.statusDanger, fontSize: 14, fontWeight: "700" }}>
              读取 Mihomo 状态失败
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }} selectable>
              {errorMessage(stateQuery.error)}
            </Text>
            <ActionButton theme={theme} label="重试" onPress={refresh} />
          </Card>
        </View>
      ) : data ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: layout.compact ? 12 : 20,
            paddingBottom: 36,
            gap: 12,
          }}
        >
          {data.resolved.settingsError ? (
            <Card theme={theme}>
              <Text style={{ color: c.statusDanger, fontSize: 13, fontWeight: "700" }}>
                插件连接设置异常（已暂停写入）
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {data.resolved.settingsError}
              </Text>
            </Card>
          ) : null}

          {data.resolved.configError ? (
            <Card theme={theme}>
              <Text style={{ color: c.statusDanger, fontSize: 13, fontWeight: "700" }}>
                配置文件读取或解析失败（已暂停写入）
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }} selectable>
                {data.resolved.configError}
              </Text>
            </Card>
          ) : null}

          {!data.resolved.settingsError && !data.resolved.mihomoBinary ? (
            <Card theme={theme}>
              <Text style={{ color: c.statusWarning, fontSize: 13, fontWeight: "700" }}>
                未检测到 mihomo 可执行文件（只读模式）
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                为保证每次保存前都经过 mihomo -t 校验，当前已禁止写入；请在「设置 → 插件 → Clash / Mihomo」中指定 mihomo 路径。
              </Text>
            </Card>
          ) : null}

          {activeTab === "ports" ? (
            <PortsRulesTab
              theme={theme}
              state={data}
              canWrite={canWrite}
              onRefresh={refresh}
              onGoConfig={() => setActiveTab("config")}
            />
          ) : (
            <ConfigTab
              theme={theme}
              state={data}
              canWrite={canWrite}
              onRefresh={refresh}
            />
          )}
        </ScrollView>
      ) : null}
    </View>
  );
}
