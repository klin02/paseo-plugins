import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement, ReactNode } from "react";
import { useId, useLayoutEffect, useRef } from "react";
import { View } from "react-native";

import type { IconFace } from "./actions";
import { DeleteButton } from "./delete-button";
import type { CommentKey } from "./focus-into";
import { IconButton } from "./icon-button";
import { hintsIn } from "./key-hints";
import { Hinted } from "./key-strip";
import { useBarFocus, useCommands } from "./keyboard";
import { chordOf } from "./keymap";
import { afterDeleted, itemCommand } from "./list-focus";
import type { ItemKeys, ListFocus } from "./list-focus";
import { useListedStyles } from "./listed-styles";
import { deleteButton } from "./questions";
import type { Questions } from "./questions";
import { shortcutText } from "./shortcuts";
import { onMac, useInsetFocusRing } from "./web";

interface ListedPendingProps extends Pick<ItemKeys, "order" | "onShow" | "onDiscard"> {
  place: CommentKey;
  label: string;
  // What its buttons are called.
  edit: string;
  face: IconFace;
  focus: ListFocus;
  questions: Questions;
  // Edits it, with its key or its button.
  onEdit: (keyed?: boolean) => void;
  onDelete: () => void;
  // What it says, and where it is.
  children: ReactNode;
  theme: PluginTheme;
}

// What's not yet sent that the review lists, a comment or a reply, with buttons that edit it, there in
// the list, and delete it once confirmed. With focus on it, keys do as they do, show it in its diff,
// discard the review, and move focus to what's listed after it and before it, and as they delete it,
// on to what takes its place.
export function ListedPending({
  place,
  label,
  edit,
  face,
  order,
  focus,
  questions,
  onShow,
  onEdit,
  onDelete,
  onDiscard,
  children,
  theme,
}: ListedPendingProps): ReactElement {
  const styles = useListedStyles(theme);
  const id = useId();
  const element = useRef<View>(null);
  const { focused, handlers } = useBarFocus();
  const button = deleteButton("list", place);

  useLayoutEffect(
    () =>
      focus.add(place, {
        focus: () => {
          element.current?.focus();
        },
      }),
    [focus, place],
  );

  useInsetFocusRing(id);
  useCommands(id, "reviewItem", (command, own) =>
    itemCommand(command, own, {
      place,
      order,
      focus,
      onShow,
      onEdit: () => {
        onEdit(true);
      },
      onDelete: () => {
        questions.ask(button, () => {
          focus.to(afterDeleted(order, place));
          onDelete();
        });
      },
      onDiscard,
    }),
  );

  return (
    <View
      ref={element}
      nativeID={id}
      tabIndex={-1}
      role="group"
      accessibilityLabel={label}
      style={styles.row}
      {...handlers}
    >
      <Hinted focused={focused} hints={() => hintsIn.reviewItem(onMac())} />
      {children}
      <IconButton
        label={edit}
        icon="Pencil"
        shortcut={shortcutText(chordOf("reviewItem", "edit", onMac()), onMac())}
        onPress={() => {
          onEdit();
        }}
        theme={theme}
      />
      <DeleteButton
        button={button}
        face={face}
        shortcut={shortcutText(chordOf("reviewItem", "delete", onMac()), onMac())}
        onDelete={onDelete}
        questions={questions}
        theme={theme}
      />
    </View>
  );
}
