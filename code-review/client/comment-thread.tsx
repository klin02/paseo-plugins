import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useContext, useId, useLayoutEffect, useRef } from "react";
import { View } from "react-native";
import type { TextInput as NativeTextInput } from "react-native";

import { CommentEditor } from "./comment-editor";
import type { CommentEditorProps } from "./comment-editor";
import { useCommentStyles } from "./comment-styles";
import type { CommentTarget, Editing, ReviewComment } from "./comments";
import { KeyboardFocusContext } from "./focus";
import { commentsMark, usePageMenu } from "./keyboard";
import { PendingComment } from "./pending-comment";
import { PullThreadCard } from "./pull-thread";
import { ReviewContext } from "./review-context";
import type { Review } from "./review-context";
import type { Thread } from "./under-line";

interface EditedCommentProps {
  comment: number;
  editing: Editing;
  review: Review;
  theme: PluginTheme;
}

// Where the comment with the ID is edited, under its line, which keys that move focus to it move
// focus into. Focus goes back to the comment from an edit its key started.
function EditedComment({ comment, editing, review, theme }: EditedCommentProps): ReactElement {
  const input = useRef<NativeTextInput>(null);
  const focus = useContext(KeyboardFocusContext);

  useLayoutEffect(
    () =>
      focus.addComment(comment, {
        focus: () => {
          input.current?.focus();
        },
      }),
    [focus, comment],
  );

  return (
    <CommentEditor
      review={review}
      target={editing.target}
      onLeave={() => {
        if (editing.keyed === true) {
          focus.backToComment(comment);
        }
      }}
      inputRef={input}
      theme={theme}
    />
  );
}

interface ThreadCommentProps {
  comment: ReviewComment;
  // The comment being written on its line, if any, which may be an edit of it.
  editing: Editing | undefined;
  review: Review;
  // Moves focus back to the lines the comment's on.
  onLines: ((comment: CommentTarget) => void) | undefined;
  theme: PluginTheme;
}

// The comment, or where it's edited, while it is.
function ThreadComment({ comment, editing, onLines, ...shown }: ThreadCommentProps): ReactElement {
  return editing?.id === comment.id ? (
    <EditedComment
      comment={comment.id}
      editing={editing}
      review={shown.review}
      theme={shown.theme}
    />
  ) : (
    <PendingComment comment={comment} onLines={onLines} {...shown} />
  );
}

interface NewCommentProps extends Pick<CommentEditorProps, "review" | "theme"> {
  editing: Editing | undefined;
  // Moves focus back to the lines the comment's on.
  onLines: ((comment: CommentTarget) => void) | undefined;
}

// Where a new comment is written on the line, while one is. Focus goes back to its lines from one
// their key started.
function NewComment({ editing, onLines, ...shown }: NewCommentProps): ReactElement | null {
  return editing === undefined || editing.id !== undefined ? null : (
    <CommentEditor
      target={editing.target}
      onLeave={() => {
        if (editing.keyed === true) {
          onLines?.(editing.target);
        }
      }}
      {...shown}
    />
  );
}

interface CommentThreadProps {
  // Undefined under a line that has none.
  thread: Thread | undefined;
  // Moves focus back to the lines a comment's on.
  onLines: ((comment: CommentTarget) => void) | undefined;
  // How far from the left of the line its text starts.
  indent: number;
  theme: PluginTheme;
}

interface ShownThreadProps extends CommentThreadProps {
  thread: Thread;
  review: Review;
}

// The pull request's threads, the comments, and a new one being written. Pressing the pointer in them,
// or a right click, is theirs, rather than the lines'.
function ShownThread({ thread, onLines, review, indent, theme }: ShownThreadProps): ReactElement {
  const styles = useCommentStyles(theme);
  const id = useId();
  const shown = { review, onLines, theme };

  usePageMenu(id);

  return (
    <View nativeID={id} dataSet={commentsMark} style={[styles.thread, { paddingLeft: indent }]}>
      {thread.pullThreads.map((on) => (
        <PullThreadCard key={on.thread.id} on={on} {...shown} />
      ))}
      {thread.comments.map((comment) => (
        <ThreadComment key={comment.id} comment={comment} editing={thread.editing} {...shown} />
      ))}
      <NewComment editing={thread.editing} onLines={onLines} review={review} theme={theme} />
    </View>
  );
}

// Under a line, the pull request's threads on it, in the order they were started, then the comments
// pending on it, in the order they were made, with the one being edited in its place, and after them
// a new one being written.
export function CommentThread({ thread, ...shown }: CommentThreadProps): ReactElement | null {
  const review = useContext(ReviewContext);

  return review === undefined || thread === undefined ? null : (
    <ShownThread thread={thread} review={review} {...shown} />
  );
}
