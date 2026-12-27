import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useContext, useMemo, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import { ActionFace } from "./action-face";
import { buttonLook, buttonText } from "./actions";
import type { IconFace } from "./actions";
import { FontSizesContext } from "./fonts";
import { Hoverable } from "./hoverable";
import type { Questions } from "./questions";
import { ShortcutTip } from "./shortcut-tip";

function useStyles(theme: PluginTheme) {
  const fonts = useContext(FontSizesContext);

  return useMemo(
    () => ({
      ...StyleSheet.create({
        // Rounded as its face is, for its focus ring.
        button: { alignSelf: "center", borderRadius: 6 },
        // As an icon button's face is, which clips its tint to its corners.
        icon: {
          width: fonts.button,
          height: fonts.button,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 6,
          overflow: "hidden",
        },
        armed: {
          height: fonts.button,
          justifyContent: "center",
          paddingHorizontal: fonts.buttonPadding,
          borderRadius: 6,
          overflow: "hidden",
          backgroundColor: theme.colors.statusDanger,
        },
      }),
      iconSize: fonts.buttonIcon,
    }),
    [theme, fonts],
  );
}

interface DeleteButtonProps {
  // What tells it apart from the panel's other buttons.
  button: string;
  // What it says and shows.
  face: IconFace;
  // How its key is written, which shows under it once the pointer rests on it.
  shortcut?: string | undefined;
  onDelete: () => void;
  questions: Questions;
  theme: PluginTheme;
}

// Deletes what it's on, a comment pending or a reply, on a second press, as discarding changes does.
export function DeleteButton({
  button,
  face,
  shortcut,
  onDelete,
  questions,
  theme,
}: DeleteButtonProps): ReactElement {
  const styles = useStyles(theme);
  // Only arming it or disarming it, or an action starting or ending, renders it again.
  const armed = useSyncExternalStore(questions.subscribe, () => questions.state().armed === button);
  const busy = useSyncExternalStore(questions.subscribe, () => questions.state().busy);

  return (
    <Hoverable
      accessibilityRole="button"
      accessibilityLabel={buttonText(face, armed)}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      style={styles.button}
      onPress={() => {
        questions.ask(button, onDelete);
      }}
    >
      {({ hovered, pressed }) => (
        <>
          <View style={armed ? styles.armed : styles.icon}>
            <ActionFace
              action={face}
              look={buttonLook(face, armed, hovered)}
              hovered={hovered}
              pressed={pressed}
              size={styles.iconSize}
              theme={theme}
            />
          </View>
          <ShortcutTip shortcut={shortcut} resting={hovered && !pressed} theme={theme} />
        </>
      )}
    </Hoverable>
  );
}
