import { useState } from "react";
import { ScrollView, Text } from "react-native";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsInput, SettingsSection } from "@getpaseo/plugin/client/ui";
import { proxyPort, proxySettings } from "../shared/proxy";

export function ProxySettings({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(proxySettings);
  const [draft, setDraft] = useState<{ revision: string; text: string }>();
  const ready = settings.status === "ready";
  const port = ready ? settings.values.port : "";
  const text = ready && draft?.revision === settings.revision ? draft.text : port;
  const valid = proxyPort.safeParse(text).success;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 12 }}>
      <SettingsSection title="Antigravity CLI · 代理">
        {ready ? <>
          <SettingsInput key={settings.revision} label="本机混合代理端口" placeholder="留空沿用环境变量"
            hint="填写 Paseo 守护进程所在主机的 Clash / Mihomo 混合端口（HTTP + SOCKS5）。"
            initialValue={port} disabled={settings.saving}
            onChangeText={value => setDraft({ revision: settings.revision, text: value })}
            error={valid ? null : "请输入 1 至 65535 的整数，或清空端口。"} />
          <SettingsAction label={port ? `已配置 127.0.0.1:${port}` : "当前沿用环境变量"}
            hint="清空并保存可恢复继承。指定端口不可用时不会改用其他代理。"
            actionLabel={settings.saving ? "保存中…" : "保存"}
            disabled={!valid || settings.saving || text.trim() === port}
            onPress={() => { void settings.save({ port: text.trim() }, settings.revision); }} />
        </> : settings.status === "loading" ? <Text style={{ color: theme.colors.foregroundMuted }}>正在读取设置…</Text> :
          <SettingsAction label="无法读取代理设置" disabled={settings.saving}
            actionLabel={settings.status === "invalid" ? "重置为继承" : "重试"}
            onPress={() => { void (settings.status === "invalid" ? settings.reset() : settings.reload()); }} />}
        {settings.saveError ? <SettingsAction label="保存失败，请重新加载后再试。" actionLabel="重新加载"
          onPress={() => { void settings.reload(); }} /> : null}
      </SettingsSection>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>用于新启动的对话进程、模型发现、额度查询和新增账号登录。已有对话需重载会话才会更换端口。切号插件请单独配置。</Text>
    </ScrollView>
  );
}
