import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useContext, useEffect, useMemo, useState } from "react";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";
import { StyleSheet, Text, View } from "react-native";

import { FontSizesContext } from "./fonts";

// How long the pointer rests on a button before its shortcut shows.
const delay = 1000;

function useStyles(theme: PluginTheme) {
  const fonts = useContext(FontSizesContext);

  return useMemo(
    () =>
      StyleSheet.create({
        // Under the button, from its right edge, as its bar's buttons are at the bar's end.
        tip: {
          position: "absolute",
          top: "100%",
          right: 0,
          marginTop: 4,
          paddingHorizontal: 6,
          paddingVertical: 2,
          borderWidth: 1,
          borderRadius: 4,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          boxShadow: "0 2px 6px rgba(0, 0, 0, 0.2)",
        },
        // Larger than the button's label, as a key's symbol is hard to read small.
        text: { fontSize: fonts.text, color: theme.colors.foreground },
        // Over as many lines as it takes to be no wider than what it's under.
        whole: { maxWidth: "100%" },
        detail: { fontSize: fonts.small, color: theme.colors.foregroundMuted },
        // Above the button, centred on it, however wide the name.
        above: {
          position: "absolute",
          bottom: "100%",
          left: -100,
          right: -100,
          alignItems: "center",
          marginBottom: 8,
        },
        name: {
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderWidth: 1,
          borderRadius: 6,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          boxShadow: "0 2px 6px rgba(0, 0, 0, 0.2)",
        },
      }),
    [theme, fonts],
  );
}

// Whether `on` has stayed true for the delay since it last turned true.
function useAfterDelay(on: boolean): boolean {
  const [late, setLate] = useState(false);

  useEffect(() => {
    // Until `on` changes again.
    let latest = true;

    if (on) {
      setTimeout(() => {
        setLate(latest);
      }, delay);
    }

    return () => {
      latest = false;
      setLate(false);
    };
  }, [on]);

  return on && late;
}

interface ShortcutTipProps {
  // How the shortcut is written, if the button has one.
  shortcut: string | undefined;
  // Whether the pointer is over the button, and not pressing it.
  resting: boolean;
  // Where it shows from, where that's elsewhere than the button's right edge.
  style?: StyleProp<ViewStyle>;
  theme: PluginTheme;
}

// The button's shortcut, which shows under it once the pointer rests on it, to teach it. The pointer
// passes through it to what's under it.
export function ShortcutTip({
  shortcut,
  resting,
  style,
  theme,
}: ShortcutTipProps): ReactElement | null {
  const styles = useStyles(theme);
  const shown = useAfterDelay(resting);

  return shown && shortcut !== undefined ? (
    <View role="tooltip" pointerEvents="none" style={[styles.tip, style]}>
      <Text selectable={false} numberOfLines={1} style={styles.text}>
        {shortcut}
      </Text>
    </View>
  ) : null;
}

interface DetailProps {
  detail: string | undefined;
  style: TextStyle;
}

// What a tip says under what it says first, if anything.
function Detail({ detail, style }: DetailProps): ReactElement | null {
  return detail === undefined ? null : (
    <Text selectable={false} style={style}>
      {detail}
    </Text>
  );
}

interface WholeTipProps extends Omit<ShortcutTipProps, "shortcut"> {
  // What the button says, whole, with its shortcut.
  text: string;
  detail: string | undefined;
}

// The whole of what a button cuts short, with its shortcut, and on a line after that, dimmed, what
// else there is to say of it. It shows once the pointer rests on the button, under what positions
// the tip, and no wider than that: what the button is in, where the button's own position is static.
// The pointer passes through it to what's under it.
export function WholeTip({
  text,
  detail,
  resting,
  style,
  theme,
}: WholeTipProps): ReactElement | null {
  const styles = useStyles(theme);
  const shown = useAfterDelay(resting);

  return shown ? (
    <View role="tooltip" pointerEvents="none" style={[styles.tip, styles.whole, style]}>
      <Text selectable={false} style={styles.text}>
        {text}
      </Text>
      <Detail detail={detail} style={styles.detail} />
    </View>
  ) : null;
}

interface NameTipProps {
  // Undefined for a button whose name doesn't show.
  name: string | undefined;
  // Whether the pointer is over the button, and not pressing it.
  resting: boolean;
  theme: PluginTheme;
}

// The name of a button that shows only an icon, which shows above it once the pointer rests on it.
// The pointer passes through it to what's under it.
export function NameTip({ name, resting, theme }: NameTipProps): ReactElement | null {
  const styles = useStyles(theme);
  const shown = useAfterDelay(resting);

  return shown && name !== undefined ? (
    <View pointerEvents="none" style={styles.above}>
      <View role="tooltip" style={styles.name}>
        <Text selectable={false} numberOfLines={1} style={styles.text}>
          {name}
        </Text>
      </View>
    </View>
  ) : null;
}
