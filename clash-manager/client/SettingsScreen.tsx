import { useState } from "react";
import { Text } from "react-native";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsInput,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { controllerUrlSchema, mihomoSettings, type MihomoSettingsValues } from "../shared/settings.ts";

export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(mihomoSettings);
  const [draft, setDraft] = useState<{ revision: string; values: MihomoSettingsValues }>();
  const ready = settings.status === "ready";
  const saved: MihomoSettingsValues = ready
    ? settings.values
    : {
        configPath: "",
        controllerUrl: "",
        secret: "",
        mihomoBinary: "",
        defaultLocalIsolation: true,
      };
  const current = ready && draft?.revision === settings.revision ? draft.values : saved;

  const updateField = <K extends keyof MihomoSettingsValues>(
    key: K,
    value: MihomoSettingsValues[K],
  ) => {
    if (!ready) return;
    setDraft({
      revision: settings.revision,
      values: { ...current, [key]: value },
    });
  };

  const controllerValid = controllerUrlSchema.safeParse(current.controllerUrl).success;
  const dirty =
    current.configPath.trim() !== saved.configPath ||
    current.controllerUrl.trim() !== saved.controllerUrl ||
    current.secret.trim() !== saved.secret ||
    current.mihomoBinary.trim() !== saved.mihomoBinary ||
    current.defaultLocalIsolation !== saved.defaultLocalIsolation;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 14 }}
    >
      <SettingsSection title="Clash / Mihomo · 主机连接设置">
        {ready ? (
          <>
            <SettingsInput
              key={`cfg-${settings.revision}`}
              label="配置文件路径（config.yaml）"
              placeholder="留空自动使用 ~/.config/mihomo/config.yaml"
              hint="Paseo 守护进程所在主机上的 Mihomo 配置文件绝对路径，支持 ~ 展开。"
              initialValue={saved.configPath}
              disabled={settings.saving}
              onChangeText={(value) => updateField("configPath", value)}
            />
            <SettingsInput
              key={`ctrl-${settings.revision}`}
              label="External Controller 地址"
              placeholder="留空从 config.yaml 自动读取（默认 http://127.0.0.1:9090）"
              hint="用于实时查询运行态、切节点、测速、刷新订阅和热重载。"
              initialValue={saved.controllerUrl}
              disabled={settings.saving}
              onChangeText={(value) => updateField("controllerUrl", value)}
              error={controllerValid ? null : "请输入合法的 http:// 或 https:// 地址，或留空自动读取。"}
            />
            <SettingsInput
              key={`sec-${settings.revision}`}
              label="Controller Secret（可选）"
              placeholder="留空从 config.yaml 自动读取"
              hint="仅当需要覆盖配置文件中的 secret 时填写。"
              initialValue={saved.secret}
              secureTextEntry
              disabled={settings.saving}
              onChangeText={(value) => updateField("secret", value)}
            />
            <SettingsInput
              key={`bin-${settings.revision}`}
              label="mihomo 可执行文件路径（可选）"
              placeholder="留空自动检测 ~/.local/bin/mihomo 或 PATH 中的 mihomo"
              hint="保存任何配置修改前，插件都会执行 mihomo -t 进行语法与规则校验。"
              initialValue={saved.mihomoBinary}
              disabled={settings.saving}
              onChangeText={(value) => updateField("mihomoBinary", value)}
            />
            <SettingsSwitch
              label="新建端口默认开启本机用户隔离（Linux）"
              hint="默认开启：通过本机 UID 门禁（127.0.0.1）+ Mihomo 后端 mTLS 双向证书（127.0.0.2）阻止同机其他 Linux 用户访问你的代理端口。"
              value={current.defaultLocalIsolation}
              disabled={settings.saving}
              onValueChange={(value) => updateField("defaultLocalIsolation", value)}
            />
            <SettingsAction
              label={dirty ? "存在未保存的更改" : "配置已同步"}
              hint="全部留空即可自动探测默认安装；修改不会重启 Mihomo。"
              actionLabel={settings.saving ? "保存中…" : "保存"}
              disabled={!controllerValid || settings.saving || !dirty}
              onPress={() => {
                void settings.save(
                  {
                    configPath: current.configPath.trim(),
                    controllerUrl: current.controllerUrl.trim(),
                    secret: current.secret.trim(),
                    mihomoBinary: current.mihomoBinary.trim(),
                    defaultLocalIsolation: current.defaultLocalIsolation,
                  },
                  settings.revision,
                );
              }}
            />
          </>
        ) : settings.status === "loading" ? (
          <Text style={{ color: theme.colors.foregroundMuted }}>正在读取设置…</Text>
        ) : (
          <SettingsAction
            label="无法读取连接设置"
            disabled={settings.saving}
            actionLabel={settings.status === "invalid" ? "重置为自动检测" : "重试"}
            onPress={() => {
              void (settings.status === "invalid" ? settings.reset() : settings.reload());
            }}
          />
        )}
        {settings.saveError ? (
          <SettingsAction
            label={`保存失败：${settings.saveError}`}
            actionLabel="重新加载"
            onPress={() => {
              void settings.reload();
            }}
          />
        ) : null}
      </SettingsSection>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        所有写入操作均在 Paseo 守护进程主机执行：先 mihomo -t 校验、再备份至 backups/ 目录、最后原子替换并热重载。
      </Text>
    </ScrollView>
  );
}
