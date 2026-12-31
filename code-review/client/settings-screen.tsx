import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { usePaseo, useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text } from "react-native";

import {
  busySendBehaviorOf,
  defaultDiffModeOf,
  defaultExplanationPlacementOf,
  enterBehaviorOf,
  fontSizeRanges,
  ignoreWhitespaceOf,
  layoutSettings,
  lineLengthRange,
  tabSizeRange,
  verificationDelegationOf,
  viewSettings,
} from "../shared/settings";
import type { LayoutValues, ViewValues } from "../shared/settings";
import { debounced } from "./debounce";
import { sizeOptions } from "./fonts";
import { keyList, keysText } from "./key-list";
import { layoutSettingsOf, lineLengthOf, noLayout, settingsOf, viewDefaults } from "./settings";
import type { Settings } from "./settings";
import { onMac, useLatest } from "./web";

// The styles a diff can show in.
const diffStyles = [
  { label: "Auto", value: "auto" },
  { label: "Inline", value: "inline" },
  { label: "Side by side", value: "side by side" },
] as const;

const enterBehaviors = [
  { label: "Enter 发送，Shift+Enter 换行", value: "send" },
  { label: "Enter 换行，Ctrl/⌘+Enter 发送", value: "newline" },
] as const;

const busySendBehaviors = [
  { label: "直接发入当前回合（steer，不支持时自动排队）", value: "steer" },
  { label: "排队等本回合结束（queue）", value: "queue" },
  { label: "中断当前回合立即处理（interrupt）", value: "interrupt" },
] as const;

const defaultDiffModes = [
  { label: "内联（默认）", value: "inline" },
  { label: "自动（宽屏并排、窄屏内联）", value: "auto" },
  { label: "并排", value: "split" },
] as const;

const defaultExplanationPlacements = [
  { label: "解释在行内（默认）", value: "inline" },
  { label: "解释在右侧", value: "beside" },
] as const;

const diffSizes = sizeOptions(fontSizeRanges.diff);
const panelSizes = sizeOptions(fontSizeRanges.panel);
const tabSizes = sizeOptions(tabSizeRange);

// How long typing pauses before the line length typed is saved.
const typingPause = 500;

// Paseo's own sizes, though its code size says it sizes diffs, don't reach Better Diff, and its zoom
// reaches everything.
const sizesInfo =
  "Paseo's own font sizes, under Appearance, don't change Code Review. Zooming Paseo in or out scales Code Review with it";

interface LineLengthProps {
  settings: Settings<LayoutValues>;
}

// The line length as it's typed, saved once typing pauses on one the settings take, or at once on
// leaving the page.
function LineLength({ settings }: LineLengthProps): ReactElement {
  const [typed, setTyped] = useState(String(settings.values.lineLength));
  // The settings as they are when typing pauses, which a save changes, rather than as they were
  // when the length was typed.
  const latest = useLatest(settings);
  const save = useMemo(() => debounced(typingPause), []);

  useEffect(() => save.flush, [save]);

  return (
    <SettingsInput
      label="Line length"
      hint="Characters per line Auto needs room for on each side. Set it to where your code wraps"
      initialValue={typed}
      onChangeText={(text) => {
        const lineLength = lineLengthOf(text);

        setTyped(text);
        save.set(
          lineLength === undefined
            ? undefined
            : () => {
                if (lineLength !== latest.current.values.lineLength) {
                  void latest.current.change({ lineLength });
                }
              },
        );
      }}
      error={
        lineLengthOf(typed) === undefined
          ? `Enter a whole number from ${lineLengthRange.min} to ${lineLengthRange.max}`
          : null
      }
    />
  );
}

interface KeysProps {
  theme: PluginTheme;
}

// Every key of the panel, by where focus is, and what it does.
function Keys({ theme }: KeysProps): ReactElement {
  const mac = onMac();

  const styles = useMemo(
    () => StyleSheet.create({ keys: { color: theme.colors.foreground } }),
    [theme],
  );

  return (
    <>
      {keyList.map(({ title, info, lines }) => (
        <SettingsSection key={title} title={title} info={info}>
          <SettingsCard>
            {lines.map((line) => (
              <SettingsRow key={[line.place, ...line.commands].join(" ")} label={line.does}>
                <Text style={styles.keys}>{keysText(line, mac)}</Text>
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsSection>
      ))}
    </>
  );
}

function VerificationCustomInput({ settings }: { settings: Settings<ViewValues> }): ReactElement {
  const initial = settings.values.verificationSubagentCustom ?? "";
  const [typed, setTyped] = useState(initial);
  const latest = useLatest(settings);
  const save = useMemo(() => debounced(typingPause), []);

  useEffect(() => save.flush, [save]);

  return (
    <SettingsInput
      label="自定义子代理 AI"
      hint="填写 Paseo Profile 名称或 provider/model（例如 dsh-worker 或 codex/gpt-5.4）；留空则沿用当前对话 AI"
      placeholder="例如 dsh-worker 或 codex/gpt-5.4"
      initialValue={typed}
      onChangeText={(text) => {
        setTyped(text);
        save.set(() => {
          const next = text.trim();
          const current = latest.current.values.verificationSubagentCustom ?? "";

          if (next !== current) {
            void latest.current.change({ verificationSubagentCustom: next });
          }
        });
      }}
    />
  );
}

function VerificationDelegationSection({
  settings,
}: {
  settings: Settings<ViewValues>;
}): ReactElement {
  const paseo = usePaseo();
  const delegation = verificationDelegationOf(settings.values);

  const aiChoicesQuery = useQuery({
    queryKey: ["ai-code-review", "settings-ai-choices"],
    queryFn: async () => {
      const [configRes, providersRes] = await Promise.all([
        paseo.config.get().catch(() => null),
        paseo.providers.snapshot().catch(() => null),
      ]);

      const profiles = (configRes?.config.agentProfiles ?? []).map((profile) => {
        const modelSuffix =
          profile.model !== undefined && profile.model.length > 0
            ? `${profile.provider}/${profile.model}`
            : profile.provider;

        return {
          value: `profile:${profile.name}`,
          label: `Profile: ${profile.name} (${modelSuffix})`,
        };
      });

      const providers = (providersRes?.entries ?? [])
        .filter((entry) => entry.enabled !== false && entry.status === "ready")
        .map((entry) => ({
          value: `provider:${entry.provider}`,
          label: `Provider: ${entry.provider}`,
        }));

      return [...profiles, ...providers];
    },
    staleTime: 30_000,
  });

  const options = useMemo(() => {
    const base: { value: string; label: string }[] = [
      { value: "same", label: "与当前对话相同（默认）" },
      ...(aiChoicesQuery.data ?? []),
      { value: "custom", label: "自定义 provider/model 或 Profile 名…" },
    ];

    if (!base.some((item) => item.value === delegation.target)) {
      const fallbackLabel = delegation.target.startsWith("profile:")
        ? `Profile: ${delegation.target.slice("profile:".length)}`
        : delegation.target.startsWith("provider:")
          ? `Provider: ${delegation.target.slice("provider:".length)}`
          : delegation.target;

      base.splice(1, 0, { value: delegation.target, label: fallbackLabel });
    }

    return base;
  }, [aiChoicesQuery.data, delegation.target]);

  return (
    <SettingsSection title="Build & test subagent">
      <SettingsCard>
        <SettingsSwitch
          label="Code Review 面板回复时将耗时构建 / 测试交给子代理"
          hint="默认关闭。开启后仅在通过 Code Review 面板发送回复时实时生效，提示主对话将耗时编译、lint 或测试派给指定子代理（不影响主会话普通对话）"
          value={delegation.enabled}
          onValueChange={(delegateVerificationTasks) => {
            void settings.change({ delegateVerificationTasks });
          }}
        />
        {delegation.enabled ? (
          <>
            <SettingsSelect
              label="构建 / 测试子代理 AI"
              hint="默认使用与当前对话相同的 AI；也可指定任意已配置的 Paseo Profile、Provider 或自定义 provider/model"
              value={delegation.target}
              options={options}
              onValueChange={(verificationSubagent) => {
                void settings.change({ verificationSubagent });
              }}
            />
            {delegation.target === "custom" ? (
              <VerificationCustomInput settings={settings} />
            ) : null}
          </>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

// Better Diff's page in Paseo's settings, which lists the panel's keys after the settings, the last
// of which shows them in the panel or not.
export function SettingsScreen({ theme }: PluginSurfaceProps): ReactElement {
  const toast = useToast();
  const settings = settingsOf(useSettings(viewSettings), viewDefaults, toast.error);
  const device = settingsOf(useSettings(layoutSettings), noLayout, toast.error);

  if (settings === undefined || device === undefined) {
    return <Loading />;
  }

  const layout = layoutSettingsOf(device, settings.values);

  return (
    <>
      <SettingsSection title="Review input">
        <SettingsCard>
          <SettingsSelect
            label="Enter key in reply boxes"
            hint="Default sends on Enter and inserts a newline on Shift+Enter"
            value={enterBehaviorOf(settings.values)}
            options={enterBehaviors}
            onValueChange={(enterBehavior) => {
              void settings.change({ enterBehavior });
            }}
          />
          <SettingsSelect
            label="原对话忙碌时的发送方式"
            hint="默认直接发入当前回合（steer），不中断正在执行的工具；如果该模型不支持回合中插话，Paseo 会自动退回排队并合并"
            value={busySendBehaviorOf(settings.values)}
            options={busySendBehaviors}
            onValueChange={(busySendBehavior) => {
              void settings.change({ busySendBehavior });
            }}
          />
        </SettingsCard>
      </SettingsSection>
      <VerificationDelegationSection settings={settings} />
      <SettingsSection title="Layout">
        <SettingsCard>
          <SettingsSelect
            label="默认 Diff 视图"
            hint="Code Review 面板打开时的默认 Diff 展示方式，仍可随时在面板顶部按钮临时切换"
            value={defaultDiffModeOf(settings.values)}
            options={defaultDiffModes}
            onValueChange={(defaultDiffMode) => {
              void settings.change({ defaultDiffMode });
            }}
          />
          <SettingsSelect
            label="默认解释位置"
            hint="Code Review 面板打开时 AI 解释卡片的默认摆放位置，仍可随时在面板顶部按钮临时切换"
            value={defaultExplanationPlacementOf(settings.values)}
            options={defaultExplanationPlacements}
            onValueChange={(defaultExplanationPlacement) => {
              void settings.change({ defaultExplanationPlacement });
            }}
          />
          <SettingsSelect
            label="Diff style"
            hint="Auto shows diffs side by side where lines of the line length fit, and inline where they don't"
            value={layout.values.diffStyle}
            options={diffStyles}
            onValueChange={(diffStyle) => {
              void layout.change({ diffStyle });
            }}
          />
          <LineLength settings={layout} />
          <SettingsSelect
            label="Tab size"
            hint="Columns between tab stops in diff lines"
            value={String(settings.values.tabSize)}
            options={tabSizes}
            onValueChange={(size) => {
              void settings.change({ tabSize: Number(size) });
            }}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Whitespace changes">
        <SettingsCard>
          <SettingsSwitch
            label="默认忽略空格改动（同 GitHub ?w=1）"
            hint="默认开启：忽略缩进与空白字符差异，与 GitHub ?w=1 一致；也可在 Code Review 面板顶部临时切换"
            value={ignoreWhitespaceOf(settings.values)}
            onValueChange={(ignoreWhitespace) => {
              void settings.change({ ignoreWhitespace });
            }}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Font sizes" info={sizesInfo}>
        <SettingsCard>
          <SettingsSelect
            label="Diff font size"
            hint="Used for diff lines and line numbers"
            value={String(layout.values.diffFontSize)}
            options={diffSizes}
            onValueChange={(size) => {
              void layout.change({ diffFontSize: Number(size) });
            }}
          />
          <SettingsSelect
            label="Panel font size"
            hint="Used for the file list, bars, and buttons"
            value={String(layout.values.panelFontSize)}
            options={panelSizes}
            onValueChange={(size) => {
              void layout.change({ panelFontSize: Number(size) });
            }}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Keyboard">
        <SettingsCard>
          <SettingsSwitch
            label="Show keys"
            hint="A strip along the bottom of the panel shows the keys that work where focus is"
            value={settings.values.showKeys}
            onValueChange={(showKeys) => {
              void settings.change({ showKeys });
            }}
          />
        </SettingsCard>
      </SettingsSection>
      <Keys theme={theme} />
    </>
  );
}
