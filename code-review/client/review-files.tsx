import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useContext, useLayoutEffect, useRef } from "react";
import { Text, View } from "react-native";
import type { TextInput as NativeTextInput } from "react-native";

import type { CommentPlace } from "../shared/posting";
import { deleteComment } from "./actions";
import { CommentEditor } from "./comment-editor";
import { editedIn } from "./comments";
import type { ReviewComment } from "./comments";
import { Hoverable } from "./hoverable";
import type { ListFocus, ListPlace } from "./list-focus";
import { ListedPending } from "./listed-pending";
import { paseoMonospace, useListedStyles } from "./listed-styles";
import type { ListedStyles } from "./listed-styles";
import { placeNote } from "./posting-said";
import { ReviewContext } from "./review-context";
import type { Review } from "./review-context";
import { fileOf, lineLabel, lineNote, linkLabel } from "./review-list";
import type { ListedComment, ListedFile, ShownFile } from "./review-list";

interface Showing {
  // Opens the file's diff, and shows the comment in it, and whether it can open it.
  onShow: (comment: ReviewComment, file: ShownFile) => void;
  canShow: (file: ShownFile) => boolean;
}

interface CommentLinkProps extends Showing {
  listed: ListedComment;
  // Where each comment goes on the branch's pull request, by its id, as far as it's known.
  places: ReadonlyMap<number, CommentPlace> | undefined;
  styles: ListedStyles;
}

// The comment's line, its number, marked as removed or added, and as staged or committed, and its
// text, or what's said of it, and what the comment says, which shows the comment in the diff that
// has its line where it can, and what there is to say of where it goes on the pull request.
function CommentLink({ listed, places, onShow, canShow, styles }: CommentLinkProps): ReactElement {
  const { comment } = listed;
  const file = fileOf(listed);
  const note = placeNote(places?.get(comment.id));

  return (
    <Hoverable
      accessibilityRole="button"
      accessibilityLabel={linkLabel(listed)}
      disabled={file === undefined || !canShow(file)}
      style={styles.link}
      onPress={() => {
        if (file !== undefined) {
          onShow(comment, file);
        }
      }}
    >
      {({ hovered }) => (
        <View style={[styles.content, hovered && styles.hovered]}>
          <View dataSet={paseoMonospace} style={styles.line}>
            <Text style={styles.number}>{lineLabel(listed)}</Text>
            <Text numberOfLines={1} style={styles.code}>
              {lineNote(listed.placed)}
            </Text>
          </View>
          <Text numberOfLines={3} style={styles.body}>
            {comment.body}
          </Text>
          {note === undefined ? null : <Text style={styles.note}>{note}</Text>}
        </View>
      )}
    </Hoverable>
  );
}

interface Listing {
  // The places in the review after its message, in their order, and what moves focus among them.
  order: readonly ListPlace[];
  focus: ListFocus;
  // Discards the review, once confirmed.
  onDiscard: () => void;
}

interface ReviewedCommentProps extends CommentLinkProps, Listing {
  review: Review;
  theme: PluginTheme;
}

// Where a comment is edited, there in the list. Focus goes back to it from an edit its key started.
function ListedEditor({
  listed: { comment, target },
  review,
  focus,
  styles,
  theme,
}: ReviewedCommentProps): ReactElement {
  const input = useRef<NativeTextInput>(null);

  useLayoutEffect(
    () =>
      focus.add(comment.id, {
        focus: () => {
          input.current?.focus();
        },
      }),
    [focus, comment.id],
  );

  return (
    <View style={styles.editor}>
      <CommentEditor
        review={review}
        target={target}
        onLeave={() => {
          if (review.editing?.keyed === true) {
            focus.backTo(comment.id);
          }
        }}
        inputRef={input}
        theme={theme}
      />
    </View>
  );
}

// A comment pending, with keys and buttons that edit it, there in the list, and delete it.
function ListedRow({
  listed,
  review,
  styles,
  theme,
  ...props
}: ReviewedCommentProps): ReactElement {
  const { comment } = listed;
  const { order, focus, onDiscard, onShow, canShow } = props;
  const file = fileOf(listed);

  return (
    <ListedPending
      place={comment.id}
      label="Pending review comment"
      edit="Edit review comment"
      face={deleteComment}
      order={order}
      focus={focus}
      questions={review.questions}
      onShow={
        file !== undefined && canShow(file)
          ? () => {
              onShow(comment, file);
            }
          : undefined
      }
      onEdit={(keyed) => {
        review.onEdit(comment, "list", keyed);
      }}
      onDelete={() => {
        review.onDelete(comment.id);
      }}
      onDiscard={onDiscard}
      theme={theme}
    >
      <CommentLink
        listed={listed}
        places={props.places}
        onShow={onShow}
        canShow={canShow}
        styles={styles}
      />
    </ListedPending>
  );
}

// A comment pending, or where it's edited, while it is.
function ReviewedComment(props: ReviewedCommentProps): ReactElement {
  const { listed, review } = props;

  return editedIn(review.editing, listed.comment.id, "list") ? (
    <ListedEditor {...props} />
  ) : (
    <ListedRow {...props} />
  );
}

interface ReviewFilesProps extends Omit<CommentLinkProps, "listed" | "styles">, Listing {
  files: readonly ListedFile[];
  theme: PluginTheme;
}

// The comments pending, under the file each is on, those sent as of the branch apart from its others.
export function ReviewFiles({ files, theme, ...showing }: ReviewFilesProps): ReactElement | null {
  const review = useContext(ReviewContext);
  const styles = useListedStyles(theme);

  return review === undefined ? null : (
    <>
      {files.map(({ path, committed, comments }) => (
        <View
          key={`${String(committed)} ${path}`}
          role="list"
          accessibilityLabel={path}
          style={styles.file}
        >
          <Text style={styles.path}>{path}</Text>
          {comments.map((listed) => (
            <ReviewedComment
              key={listed.comment.id}
              listed={listed}
              review={review}
              styles={styles}
              theme={theme}
              {...showing}
            />
          ))}
        </View>
      ))}
    </>
  );
}
