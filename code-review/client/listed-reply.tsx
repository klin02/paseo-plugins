import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { Text, View } from "react-native";

import type { Reply } from "../shared/replies";
import { deleteReply } from "./actions";
import { Hoverable } from "./hoverable";
import type { ItemKeys, ListFocus } from "./list-focus";
import { ListedPending } from "./listed-pending";
import { useListedStyles } from "./listed-styles";
import type { PullThreads } from "./pull-context";
import type { Questions } from "./questions";
import { replyKey } from "./replying";
import type { Replies } from "./replying";

// What lists the pull request's threads in the review.
export interface ListingProps extends Pick<ItemKeys, "order" | "onDiscard"> {
  threads: PullThreads;
  replies: Replies;
  questions: Questions;
  focus: ListFocus;
  // Shows a thread, or a reply to one, in the diff that has its line.
  onShow: PullThreads["onShow"];
  theme: PluginTheme;
}

interface ListedReplyProps extends Omit<ListingProps, "threads"> {
  reply: Reply;
  // Shows it in its diff, where one can.
  onShowReply: (() => void) | undefined;
}

// A reply pending, under its thread.
export function ListedReply({
  reply,
  replies,
  onShowReply,
  theme,
  ...props
}: ListedReplyProps): ReactElement {
  const styles = useListedStyles(theme);

  return (
    <ListedPending
      place={replyKey(reply.id)}
      label="Pending reply"
      edit="Edit reply"
      face={deleteReply}
      order={props.order}
      focus={props.focus}
      questions={props.questions}
      onShow={onShowReply}
      onEdit={(keyed) => {
        replies.onEdit(reply, "list", keyed);
      }}
      onDelete={() => {
        replies.onDelete(reply.id);
      }}
      onDiscard={props.onDiscard}
      theme={theme}
    >
      <Hoverable
        accessibilityRole="button"
        accessibilityLabel="Show reply"
        disabled={onShowReply === undefined}
        style={styles.link}
        onPress={onShowReply}
      >
        {({ hovered }) => (
          <View style={[styles.content, hovered && styles.hovered]}>
            <Text style={styles.pending}>Pending</Text>
            <Text numberOfLines={3} style={styles.body}>
              {reply.body}
            </Text>
          </View>
        )}
      </Hoverable>
    </ListedPending>
  );
}
