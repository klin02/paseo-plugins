import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useContext, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { diffRpc } from "../shared/diff";
import { FontSizesContext } from "./fonts";
import { ShowDiffButton } from "./show-diff-button";

type Diff = RpcOutput<typeof diffRpc>;

function useStyles(theme: PluginTheme) {
  const fonts = useContext(FontSizesContext);

  return useMemo(
    () =>
      StyleSheet.create({
        labelRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16 },
        label: { fontSize: fonts.text, color: theme.colors.foregroundMuted },
      }),
    [theme, fonts],
  );
}

interface LabelRowProps {
  label: string;
  diff: Diff;
  onExpand: () => void;
  theme: PluginTheme;
}

// What's shown instead of a diff without lines, with a button that shows a collapsed one's.
export function LabelRow({ label, diff, onExpand, theme }: LabelRowProps): ReactElement {
  const styles = useStyles(theme);

  return (
    <View style={styles.labelRow}>
      <Text style={styles.label}>{label}</Text>
      {diff.collapsed === undefined ? null : <ShowDiffButton onPress={onExpand} theme={theme} />}
    </View>
  );
}
