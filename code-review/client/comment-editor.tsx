import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { ReactElement, Ref } from "react";
import { useId, useState } from "react";
import { View } from "react-native";
import type { TextInput as NativeTextInput } from "react-native";

import { bodyOf } from "../shared/review";
import { useCommentStyles } from "./comment-styles";
import { editorKey, editorKeyUp } from "./comments";
import type { CommentTarget } from "./comments";
import { useKeyUp, useKeys } from "./keyboard";
import { RangeLabel } from "./pending-card";
import type { Review } from "./review-context";
import { editorSaid } from "./review-text";
import type { EditorSaid } from "./review-text";
import { TextButton } from "./text-button";

export interface CommentEditorProps {
  // What's written of it, and what keeps, saves and leaves it.
  review: Pick<Review, "written" | "onWrite" | "onSave" | "onCancel">;
  // The lines the comment written is on now, where it's written: a reply has its thread's.
  target?: CommentTarget;
  // What it's called, and its buttons.
  said?: EditorSaid;
  // Called once it's saved or left.
  onLeave?: (() => void) | undefined;
  inputRef?: Ref<NativeTextInput> | undefined;
  theme: PluginTheme;
}

// Where a comment, or a reply, is written, with focus once it shows: Comment, or Enter, as in Paseo's message
// box, saves it, unless it's only whitespace, and Cancel, or Escape, as in Paseo's own diff, leaves
// it. It starts with what's written of the comment, which is what the comment edited says, or
// nothing for a new one, until something else is written.
export function CommentEditor({
  review,
  target,
  said = editorSaid.comment,
  onLeave,
  inputRef,
  theme,
}: CommentEditorProps): ReactElement {
  const styles = useCommentStyles(theme);
  const [text, setText] = useState(review.written);
  const [focused, setFocused] = useState(false);
  const id = useId();
  const saveable = bodyOf(text) !== undefined;

  function save(): void {
    review.onSave(text);
    onLeave?.();
  }

  function cancel(): void {
    review.onCancel();
    onLeave?.();
  }

  useKeys(id, (event) => {
    if (editorKey(event) !== "save") {
      return false;
    }

    if (saveable) {
      save();
    }

    return true;
  });

  // Kept from the review the comment may be edited in, which closes once Escape is released.
  useKeyUp(id, (event) => {
    if (editorKeyUp(event) === "cancel") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  });

  return (
    <View nativeID={id} style={[styles.box, focused && styles.focused]}>
      <RangeLabel target={target} theme={theme} />
      <TextInput
        ref={inputRef}
        accessibilityLabel={said.label}
        placeholder={said.placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        multiline
        autoFocus
        value={text}
        onChangeText={(changed) => {
          setText(changed);
          review.onWrite(changed);
        }}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        style={styles.input}
      />
      <View style={styles.buttons}>
        <TextButton
          label="Cancel"
          accessibilityLabel={said.cancel}
          onPress={cancel}
          look="plain"
          disabled={false}
          theme={theme}
        />
        <TextButton
          label={said.button}
          accessibilityLabel={said.save}
          look="primary"
          disabled={!saveable}
          onPress={save}
          theme={theme}
        />
      </View>
    </View>
  );
}
