import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { TextInput as NativeTextInput } from "react-native";

import { editorKey } from "./comments";
import { FontSizesContext } from "./fonts";
import { caretAtEnd, handled, heard } from "./key-events";
import { useKeys } from "./keyboard";
import { chordOf } from "./keymap";
import type { ListFocus } from "./list-focus";
import { discardLabel } from "./review-text";
import type { PendingContents } from "./review-text";
import { shortcutText } from "./shortcuts";
import { TextButton } from "./text-button";
import { onMac } from "./web";

function useStyles(theme: PluginTheme) {
  const fonts = useContext(FontSizesContext);

  return useMemo(
    () =>
      StyleSheet.create({
        message: {
          margin: 12,
          marginBottom: 4,
          padding: 8,
          borderWidth: 1,
          borderRadius: 6,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        },
        // The box, rather than the input in it, shows it has focus.
        focused: { borderColor: theme.colors.accent },
        input: {
          minHeight: Math.round(2.5 * fonts.text),
          padding: 0,
          fontSize: fonts.text,
          color: theme.colors.foreground,
          outlineWidth: 0,
        },
      }),
    [theme, fonts],
  );
}

interface MessageBoxProps {
  message: string;
  // Its accessible name, and what it says while it's empty.
  label: string;
  hint: string;
  onMessage: (text: string) => void;
  onSend: () => void;
  // Moves focus into the comments the review lists.
  onList: () => void;
  focus: Pick<ListFocus, "add">;
  theme: PluginTheme;
}

// What the agent's asked with the review, which Paseo's own diff asks where it's left empty, or the
// text the review has on the pull request it's posted to, with focus once the review opens. Enter does what Send feedback does, as Paseo's message box sends a
// message, and ↓ with the caret at its end moves focus on into the review's list.
export function MessageBox({
  message,
  label,
  hint,
  onMessage,
  onSend,
  onList,
  focus,
  theme,
}: MessageBoxProps): ReactElement {
  const styles = useStyles(theme);
  const id = useId();
  const input = useRef<NativeTextInput>(null);
  const [focused, setFocused] = useState(false);

  useLayoutEffect(
    () =>
      focus.add("message", {
        focus: () => {
          input.current?.focus();
        },
      }),
    [focus],
  );

  useKeys(id, (event) => {
    if (editorKey(event) !== "save") {
      return false;
    }

    onSend();

    return true;
  });
  useKeys(
    id,
    (event) =>
      caretAtEnd(event.target) &&
      !event.isComposing &&
      handled(heard("message", event, onMac()), () => {
        onList();

        return true;
      }),
  );

  return (
    <View nativeID={id} style={[styles.message, focused && styles.focused]}>
      <TextInput
        ref={input}
        accessibilityLabel={label}
        placeholder={hint}
        placeholderTextColor={theme.colors.foregroundMuted}
        multiline
        autoFocus
        value={message}
        onChangeText={onMessage}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        style={styles.input}
      />
    </View>
  );
}

interface DiscardReviewProps {
  // Whether it asks for confirmation now.
  armed: boolean;
  // What's pending, which it deletes.
  pending: PendingContents;
  // Asks for it, or once it's confirmed, discards the review.
  onDiscard: () => void;
  disabled: boolean;
  theme: PluginTheme;
}

// Discards the comments and replies pending, and the message, on a second press, as discarding changes
// does.
export function DiscardReview({
  armed,
  pending,
  onDiscard,
  disabled,
  theme,
}: DiscardReviewProps): ReactElement {
  const label = discardLabel(armed, pending);

  return (
    <TextButton
      label={label}
      accessibilityLabel={label}
      look={armed ? "armed" : "plain"}
      confirms
      disabled={disabled}
      onPress={onDiscard}
      shortcut={shortcutText(chordOf("reviewItem", "discardReview", onMac()), onMac())}
      theme={theme}
    />
  );
}
