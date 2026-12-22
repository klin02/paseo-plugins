import type { ReactNode } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";

export type Tone = "default" | "accent" | "success" | "warning" | "danger" | "muted";

export { US_CMIN_FILTER, US_ONLY_FILTER } from "../shared/filters.ts";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatExpireDate(unixSeconds: number): string {
  if (!unixSeconds || unixSeconds <= 0) return "长期 / 未知";
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "未知";
  return date.toISOString().slice(0, 10);
}

export function formatIsoShort(iso: string | null | undefined): string {
  if (!iso || iso.startsWith("0001-") || iso.startsWith("1970-")) return "未记录";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function delayColor(theme: PluginTheme, delay: number | null | undefined): string {
  if (delay == null || delay <= 0) return theme.colors.foregroundMuted;
  if (delay < 200) return theme.colors.statusSuccess;
  if (delay < 600) return theme.colors.statusWarning;
  return theme.colors.statusDanger;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function Card({
  theme,
  children,
  highlight,
}: {
  theme: PluginTheme;
  children: ReactNode;
  highlight?: boolean;
}) {
  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: highlight ? theme.colors.accent : theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        padding: 12,
        gap: 8,
      }}
    >
      {children}
    </View>
  );
}

export function Badge({
  theme,
  label,
  tone = "default",
}: {
  theme: PluginTheme;
  label: string;
  tone?: Tone;
}) {
  const c = theme.colors;
  const textColor =
    tone === "accent"
      ? c.accentForeground
      : tone === "success"
        ? c.statusSuccess
        : tone === "warning"
          ? c.statusWarning
          : tone === "danger"
            ? c.statusDanger
            : tone === "muted"
              ? c.foregroundMuted
              : c.foreground;
  const bgColor = tone === "accent" ? c.accent : c.surface2;
  const borderColor =
    tone === "success"
      ? c.statusSuccess
      : tone === "warning"
        ? c.statusWarning
        : tone === "danger"
          ? c.statusDanger
          : tone === "accent"
            ? c.accent
            : c.border;

  return (
    <View
      style={{
        backgroundColor: bgColor,
        borderColor,
        borderWidth: 1,
        borderRadius: 999,
        paddingHorizontal: 8,
        paddingVertical: 2,
        alignSelf: "flex-start",
      }}
    >
      <Text style={{ color: textColor, fontSize: 11, fontWeight: "600" }}>{label}</Text>
    </View>
  );
}

export function ActionButton({
  theme,
  label,
  onPress,
  tone = "default",
  disabled,
  compact,
}: {
  theme: PluginTheme;
  label: string;
  onPress: () => void;
  tone?: "default" | "primary" | "danger";
  disabled?: boolean;
  compact?: boolean;
}) {
  const c = theme.colors;
  const bg = tone === "primary" ? c.accent : c.surface2;
  const fg =
    tone === "primary"
      ? c.accentForeground
      : tone === "danger"
        ? c.statusDanger
        : c.foreground;
  const border =
    tone === "primary"
      ? c.accent
      : tone === "danger"
        ? c.statusDanger
        : c.border;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        backgroundColor: bg,
        borderColor: border,
        borderWidth: 1,
        borderRadius: 7,
        paddingHorizontal: compact ? 8 : 11,
        paddingVertical: compact ? 4 : 6,
        opacity: disabled ? 0.45 : 1,
        alignSelf: "flex-start",
      }}
    >
      <Text style={{ color: fg, fontSize: compact ? 12 : 13, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

export function Chip({
  theme,
  label,
  selected,
  onPress,
  disabled,
}: {
  theme: PluginTheme;
  label: string;
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        backgroundColor: selected ? c.accent : c.surface2,
        borderColor: selected ? c.accent : c.border,
        borderWidth: 1,
        borderRadius: 999,
        paddingHorizontal: 10,
        paddingVertical: 5,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text
        style={{
          color: selected ? c.accentForeground : c.foreground,
          fontSize: 12,
          fontWeight: selected ? "700" : "500",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function Field({
  theme,
  label,
  hint,
  value,
  onChangeText,
  placeholder,
  secureTextEntry,
  multiline,
  editable = true,
}: {
  theme: PluginTheme;
  label: string;
  hint?: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  multiline?: boolean;
  editable?: boolean;
}) {
  const c = theme.colors;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{label}</Text>
      {hint ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{hint}</Text> : null}
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={c.foregroundMuted}
        secureTextEntry={secureTextEntry}
        multiline={multiline}
        editable={editable}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          backgroundColor: c.surface2,
          borderColor: c.border,
          borderWidth: 1,
          borderRadius: 7,
          paddingHorizontal: 10,
          paddingVertical: 8,
          color: c.foreground,
          fontSize: 13,
          minHeight: multiline ? 96 : undefined,
          textAlignVertical: multiline ? "top" : "center",
          opacity: editable ? 1 : 0.6,
        }}
      />
    </View>
  );
}

export function ToggleRow({
  theme,
  label,
  hint,
  value,
  onValueChange,
}: {
  theme: PluginTheme;
  label: string;
  hint?: string;
  value: boolean;
  onValueChange: (val: boolean) => void;
}) {
  const c = theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{label}</Text>
        {hint ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{hint}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onValueChange} />
    </View>
  );
}

export function SectionTitle({
  theme,
  title,
  subtitle,
  action,
}: {
  theme: PluginTheme;
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  const c = theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: 8,
      }}
    >
      <View style={{ gap: 2, flexShrink: 1 }}>
        <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "700" }}>{title}</Text>
        {subtitle ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{subtitle}</Text>
        ) : null}
      </View>
      {action}
    </View>
  );
}

export function EmptyState({ theme, text }: { theme: PluginTheme; text: string }) {
  return (
    <Card theme={theme}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{text}</Text>
    </Card>
  );
}
