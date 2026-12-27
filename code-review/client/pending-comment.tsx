import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";

import { deleteComment } from "./actions";
import type { CommentTarget, ReviewComment } from "./comments";
import { PendingCard } from "./pending-card";
import type { Review } from "./review-context";

interface PendingCommentProps {
  comment: ReviewComment;
  review: Review;
  // Moves focus back to the lines the comment's on.
  onLines: ((comment: CommentTarget) => void) | undefined;
  theme: PluginTheme;
}

// A comment not yet sent, whose key that deletes it moves focus back to its lines.
export function PendingComment({
  comment,
  review,
  onLines,
  theme,
}: PendingCommentProps): ReactElement {
  function toLines(): void {
    onLines?.(comment);
  }

  return (
    <PendingCard
      shown={comment.id}
      label="Pending review comment"
      target={comment}
      body={comment.body}
      edit="Edit review comment"
      face={deleteComment}
      review={review}
      onLines={toLines}
      onEdit={(keyed) => {
        review.onEdit(comment, "line", keyed);
      }}
      onDelete={() => {
        review.onDelete(comment.id);
      }}
      onDeleted={toLines}
      theme={theme}
    />
  );
}
