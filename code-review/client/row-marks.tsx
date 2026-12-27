import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { Text, View } from "react-native";
import type { TextStyle } from "react-native";

import { pendingLabel } from "./review-list";
import type { SidebarStyles as Styles } from "./sidebar-styles";

interface PendingProps {
  count: number;
  styles: Styles;
  theme: PluginTheme;
}

// How many review comments are pending on the file, after its path, if any are.
export function Pending({ count, styles, theme }: PendingProps): ReactElement | null {
  return count === 0 ? null : (
    <View accessibilityLabel={pendingLabel(count)} style={styles.pending}>
      <Icon name="MessageSquare" size={styles.pendingIcon} color={theme.colors.foregroundMuted} />
      <Text style={styles.pendingCount}>{count}</Text>
    </View>
  );
}

interface ReviewedCheckProps {
  reviewed: boolean | undefined;
  styles: Styles;
  theme: PluginTheme;
}

// A check after the path of a file marked as reviewed.
export function ReviewedCheck({
  reviewed,
  styles,
  theme,
}: ReviewedCheckProps): ReactElement | null {
  return reviewed === true ? (
    <View accessibilityRole="image" accessibilityLabel="Reviewed" style={styles.pending}>
      <Icon name="Check" size={styles.pendingIcon} color={theme.colors.statusSuccess} />
    </View>
  ) : null;
}

interface UnpushedProps {
  unpushed: boolean;
  // The name of the remote branch the head is pushed to, if there's one.
  to: string | undefined;
  style: TextStyle;
}

// An arrow on the row of a commit the remote branch hasn't.
export function Unpushed({ unpushed, to, style }: UnpushedProps): ReactElement | null {
  return unpushed && to !== undefined ? (
    <Text role="img" accessibilityLabel={`Unpushed to ${to}`} style={style}>
      ↑
    </Text>
  ) : null;
}

interface ReviewedCountProps {
  count: number;
  styles: Styles;
}

// How many of the files under a group's heading are marked as reviewed, after it, if any are.
export function ReviewedCount({ count, styles }: ReviewedCountProps): ReactElement | null {
  return count === 0 ? null : <Text style={styles.reviewed}>{count} reviewed</Text>;
}
