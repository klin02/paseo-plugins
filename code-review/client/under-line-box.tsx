import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement, ReactNode, RefObject } from "react";
import { useContext, useId, useLayoutEffect } from "react";
import { View } from "react-native";

import { useCommentStyles } from "./comment-styles";
import { KeyboardFocusContext } from "./focus";
import type { CommentKey } from "./focus-into";
import type { Hint } from "./key-hints";
import { Hinted } from "./key-strip";
import { useBarFocus, useCommands } from "./keyboard";
import type { CommandIn } from "./keymap";
import type { Revealing } from "./visiting";
import { scrollIntoView } from "./web";

interface UnderLineBoxProps<In extends "comment" | "thread"> {
  // What it takes focus as, and is shown as.
  shown: CommentKey;
  label: string;
  // Its element.
  box: RefObject<View | null>;
  // What the view's been asked to show, if anything, and what hears that focus is on this.
  visits: { revealing: Revealing | undefined; onVisit: (key: CommentKey) => void };
  // Where its keys are, what does what one gives there, and says whether it did anything, and what
  // the strip of keys says of them.
  place: In;
  onCommand: (command: CommandIn<In>, own: boolean) => boolean;
  hints: () => Hint[];
  children: ReactNode;
  theme: PluginTheme;
}

// Around a comment, a reply or a thread, under its line, which keys move focus to, and which has keys
// of its own then. What the view's been asked to show stands out, and the views it's in scroll to
// show it.
export function UnderLineBox<In extends "comment" | "thread">({
  shown,
  label,
  box,
  visits: { revealing, onVisit },
  place,
  onCommand,
  hints,
  children,
  theme,
}: UnderLineBoxProps<In>): ReactElement {
  const styles = useCommentStyles(theme);
  const id = useId();
  const focus = useContext(KeyboardFocusContext);
  const { focused, handlers } = useBarFocus();
  const revealed = revealing?.key === shown;

  useLayoutEffect(
    () =>
      focus.addComment(shown, {
        focus: () => {
          box.current?.focus();
          scrollIntoView(id);
        },
      }),
    [focus, shown, box, id],
  );

  useLayoutEffect(() => {
    if (revealed) {
      scrollIntoView(id);
    }
  }, [revealed, id]);

  useCommands(id, place, onCommand);

  return (
    <View
      ref={box}
      nativeID={id}
      tabIndex={-1}
      role="group"
      accessibilityLabel={label}
      style={[styles.box, revealed && styles.focused]}
      onFocus={() => {
        handlers.onFocus();
        onVisit(shown);
      }}
      onBlur={handlers.onBlur}
    >
      <Hinted focused={focused} hints={hints} />
      {children}
    </View>
  );
}
