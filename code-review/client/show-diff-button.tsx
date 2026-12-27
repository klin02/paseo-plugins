import type { PluginTheme } from "@getpaseo/plugin";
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
    () =>
      StyleSheet.create({
        // Rounded as its box is, for its focus ring.
        button: { borderRadius: 6 },
        box: {
          height: fonts.button,
          justifyContent: "center",
          paddingHorizontal: fonts.buttonPadding,
          borderRadius: 6,
          overflow: "hidden",
        },
        text: { fontSize: fonts.small, color: theme.colors.foreground },
      }),
    [theme, fonts],
  );
}

interface ShowDiffButtonProps {
  // Whether the diff shows.
  shown?: boolean;
  onPress: () => void;
  theme: PluginTheme;
}

// Shows a file's diff where its view doesn't, or hides it again, as E in the file's bar does, which
// shows under it once the pointer rests on it.
export function ShowDiffButton({
  shown = false,
  onPress,
  theme,
}: ShowDiffButtonProps): ReactElement {
  const styles = useStyles(theme);
  const label = shown ? "Hide diff" : "Show diff";

  return (
    <Hoverable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.button}
      onPress={onPress}
    >
      {({ hovered, pressed }) => (
        <>
          <View style={styles.box}>
            <TintLayer color={theme.colors.foreground} hovered={hovered} pressed={pressed} filled />
            <Text selectable={false} style={styles.text}>
              {label}
            </Text>
          </View>
          <ShortcutTip
            shortcut={shortcutText(chordOf("bar", "more", onMac()), onMac())}
            resting={hovered && !pressed}
            theme={theme}
          />
        </>
      )}
    </Hoverable>
  );
}
