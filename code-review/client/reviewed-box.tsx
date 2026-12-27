import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useContext, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { FontSizesContext } from "./fonts";
import { Hoverable, TintLayer } from "./hoverable";
import { chordOf } from "./keymap";
import { ShortcutTip } from "./shortcut-tip";
import { shortcutText } from "./shortcuts";
import { onMac } from "./web";

function useStyles(theme: PluginTheme) {
  const fonts = useContext(FontSizesContext);

  return useMemo(
    () => ({
      ...StyleSheet.create({
        // Rounded as its face is, for its focus ring.
        button: { borderRadius: 6 },
        // As tall as the buttons beside it.
        face: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: fonts.button,
          paddingHorizontal: 8,
          borderRadius: 6,
          overflow: "hidden",
        },
        box: {
          width: fonts.buttonIcon,
          height: fonts.buttonIcon,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
          borderRadius: 4,
          borderColor: theme.colors.foregroundMuted,
        },
        checked: { borderColor: theme.colors.accent, backgroundColor: theme.colors.accent },
        label: { fontSize: fonts.small, color: theme.colors.foreground },
      }),
      check: fonts.buttonIcon - 4,
    }),
    [theme, fonts],
  );
}

interface CheckProps {
  checked: boolean;
  theme: PluginTheme;
}

function Check({ checked, theme }: CheckProps): ReactElement {
  const styles = useStyles(theme);

  return (
    <View style={[styles.box, checked && styles.checked]}>
      {checked ? (
        <Icon name="Check" size={styles.check} color={theme.colors.accentForeground} />
      ) : null}
    </View>
  );
}

interface ReviewedBoxProps {
  // Whether the file is marked as reviewed. None for one that can't be, which has no checkbox.
  reviewed: boolean | undefined;
  onPress: () => void;
  theme: PluginTheme;
}

// Marks the file whose bar it's in as reviewed, or unmarks it, as V does, which shows under it once
// the pointer rests on it.
export function ReviewedBox({ reviewed, onPress, theme }: ReviewedBoxProps): ReactElement | null {
  const styles = useStyles(theme);

  return reviewed === undefined ? null : (
    <Hoverable
      accessibilityRole="checkbox"
      accessibilityLabel="Reviewed"
      aria-checked={reviewed}
      style={styles.button}
      onPress={onPress}
    >
      {({ hovered, pressed }) => (
        <>
          <View style={styles.face}>
            <TintLayer color={theme.colors.foreground} hovered={hovered} pressed={pressed} />
            <Check checked={reviewed} theme={theme} />
            <Text selectable={false} style={styles.label}>
              Reviewed
            </Text>
          </View>
          <ShortcutTip
            shortcut={shortcutText(chordOf("bar", "reviewed", onMac()), onMac())}
            resting={hovered && !pressed}
            theme={theme}
          />
        </>
      )}
    </Hoverable>
  );
}
