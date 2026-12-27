import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useRef } from "react";
import { Text, View } from "react-native";

import type { IconFace } from "./actions";
import { useCommentStyles } from "./comment-styles";
import { rangeLabel } from "./comments";
import type { CommentTarget } from "./comments";
import { DeleteButton } from "./delete-button";
import type { CommentKey } from "./focus-into";
import { IconButton } from "./icon-button";
import { hintsIn } from "./key-hints";
import { chordOf } from "./keymap";
import { deleteButton } from "./questions";
import type { Review } from "./review-context";
import { commentCommand } from "./review-keys";
import { shortcutText } from "./shortcuts";
import { UnderLineBox } from "./under-line-box";
import { onMac } from "./web";

interface RangeLabelProps {
  // Undefined for what has no lines of its own, as a reply hasn't.
  target: CommentTarget | undefined;
  theme: PluginTheme;
}

// Which lines a comment on several is on, as Linear says it, and nothing for one on one line.
export function RangeLabel({ target, theme }: RangeLabelProps): ReactElement | null {
  const styles = useCommentStyles(theme);
  const label = target === undefined ? undefined : rangeLabel(target);

  return label === undefined ? null : (
    <Text selectable={false} style={styles.range}>
      {label}
    </Text>
  );
}

interface PendingCardProps {
  // What it takes focus as, and is shown as.
  shown: CommentKey;
  label: string;
  // The lines it's on, where it has lines of its own, as a reply hasn't.
  target?: CommentTarget;
  body: string;
  // What its buttons are called.
  edit: string;
  face: IconFace;
  review: Pick<Review, "questions" | "onStep" | "onVisit" | "revealing">;
  onLines: () => void;
  // Edits it, with its key or its button.
  onEdit: (keyed?: boolean) => void;
  onDelete: () => void;
  // Moves focus on from it, as its key deletes it.
  onDeleted: () => void;
  theme: PluginTheme;
}

// What's not yet sent, a comment or a reply, marked as pending, with buttons that edit it, and delete
// it once confirmed. With focus on it, keys do as they do, and move focus to the comments after it and
// before it, and back to its lines.
export function PendingCard({
  shown,
  label,
  target,
  body,
  edit,
  face,
  review,
  onLines,
  onEdit,
  onDelete,
  onDeleted,
  theme,
}: PendingCardProps): ReactElement {
  const styles = useCommentStyles(theme);
  const box = useRef<View>(null);
  const button = deleteButton("line", shown);

  return (
    <UnderLineBox
      shown={shown}
      label={label}
      box={box}
      visits={review}
      place="comment"
      onCommand={(command, own) =>
        commentCommand(command, own, {
          onStep: review.onStep,
          onLines,
          onEdit: () => {
            onEdit(true);
          },
          onDelete: () => {
            review.questions.ask(button, () => {
              onDeleted();
              onDelete();
            });
          },
        })
      }
      hints={() => hintsIn.comment(onMac())}
      theme={theme}
    >
      <View style={styles.header}>
        <RangeLabel target={target} theme={theme} />
        <Text selectable={false} style={styles.pending}>
          Pending
        </Text>
        <IconButton
          label={edit}
          icon="Pencil"
          shortcut={shortcutText(chordOf("comment", "edit", onMac()), onMac())}
          onPress={() => {
            onEdit();
          }}
          theme={theme}
        />
        <DeleteButton
          button={button}
          face={face}
          shortcut={shortcutText(chordOf("comment", "delete", onMac()), onMac())}
          onDelete={onDelete}
          questions={review.questions}
          theme={theme}
        />
      </View>
      <Text selectable style={styles.body}>
        {body}
      </Text>
    </UnderLineBox>
  );
}
