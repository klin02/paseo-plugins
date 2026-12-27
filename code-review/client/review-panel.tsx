import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useContext, useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";

import type { diffRpc } from "../shared/diff";
import { discarded, editorKeyUp } from "./comments";
import type { ReviewComment } from "./comments";
import { FeedbackSending } from "./feedback-sending";
import type { Sending } from "./feedback-sending";
import { useContextMenu, useKeyUp } from "./keyboard";
import { listFocus } from "./list-focus";
import type { ListingProps } from "./listed-reply";
import { panelPosition } from "./menu";
import type { Rect } from "./menu";
import type { CommentedFile } from "./numbering";
import { PostNotice } from "./post-notice";
import { messageText } from "./posting-said";
import { PullThreadsContext } from "./pull-context";
import type { PullThreads } from "./pull-context";
import type { Questions } from "./questions";
import { RepliesContext } from "./replying";
import { DiscardReview, MessageBox } from "./review-controls";
import { ReviewFiles } from "./review-files";
import { reviewList } from "./review-list";
import type { ShownFile } from "./review-list";
import { ReviewPosting } from "./review-posting";
import type { Posting, PostingProps } from "./review-posting";
import { useReviewStyles } from "./review-styles";
import { isDiscardable, pendingCount, reviewTitle } from "./review-text";
import { SendFeedback } from "./send-feedback";
import { ThreadList } from "./thread-list";
import { listingShown } from "./thread-listing";
import type { ListingShown } from "./thread-listing";
import { useLatest } from "./web";

type Diff = RpcOutput<typeof diffRpc>;

export interface ReviewPanelProps extends PostingProps {
  // The button it's opened from, above which it goes.
  anchor: Rect;
  // Both diffs of each file comments are on, as read now, if they are.
  diffOf: (file: CommentedFile) => Diff | undefined;
  // Opens the file's diff, and shows the comment in it, and whether it can open it.
  onShow: (comment: ReviewComment, file: ShownFile) => void;
  canShow: (file: ShownFile) => boolean;
  // Opens a file whose diff has a thread's line, and shows the thread in it, or a reply to it.
  onShowThread: PullThreads["onShow"];
  theme: PluginTheme;
}

// What tells Discard review apart from the panel's other buttons.
const discardButton = "review:discard";

// Whether Discard review asks for confirmation now.
function useDiscardArmed({ subscribe, state }: Questions): boolean {
  return useSyncExternalStore(subscribe, () => state().armed === discardButton);
}

// Has Escape in the review with the id take back the question one of its buttons asks, if one does,
// rather than close the review, as the panel's does, and closing the review take it back.
function useReviewQuestions(id: string, { cancel }: Questions): void {
  useKeyUp(id, (event) => {
    if (editorKeyUp(event) === "cancel" && cancel()) {
      event.stopPropagation();
    }
  });

  useEffect(
    () => () => {
      cancel();
    },
    [cancel],
  );
}

// What the review lists of the pull request, and where in it.
function useThreadListing(showsResolved: boolean): ListingShown {
  const threads = useContext(PullThreadsContext);
  const replies = useContext(RepliesContext);

  return useMemo(
    () => listingShown(threads, replies, showsResolved),
    [threads, replies, showsResolved],
  );
}

// The review, with what sends it, and what posts it.
function ReviewDialog(props: ReviewPanelProps & { sent: Sending; posting: Posting }): ReactElement {
  const { anchor, onClose, comments, onChange, sent, posting, theme } = props;
  const styles = useReviewStyles(theme);
  const window = useWindowDimensions();
  const dialog = useId();
  const backdrop = useId();
  const { attempts, questions } = props;
  const { sending } = attempts;
  const focus = useMemo(() => listFocus(), []);
  const armed = useDiscardArmed(questions);
  const replies = useContext(RepliesContext);
  const { diffOf, branch } = props;
  const files = useMemo(() => reviewList(comments, diffOf, branch), [comments, diffOf, branch]);
  const [showsResolved, setShowsResolved] = useState(false);
  const { listing, places } = useThreadListing(showsResolved);

  const order = useMemo(
    () => [...files.flatMap((file) => file.comments.map(({ comment }) => comment.id)), ...places],
    [files, places],
  );

  useContextMenu(backdrop, onClose);
  useReviewQuestions(dialog, questions);

  function discard(): void {
    if (!sending) {
      questions.ask(discardButton, () => {
        onChange(...discarded(comments));
        replies?.onDiscard();
        onClose();
      });
    }
  }

  const latest = useLatest({ discard, onClose, onShowThread: props.onShowThread });

  // The same each time, so that the threads aren't rendered again for them.
  const forThreads = useMemo<Pick<ListingProps, "onShow" | "onDiscard">>(
    () => ({
      onShow: (listed, reply) => {
        latest.current.onClose();
        latest.current.onShowThread(listed, reply);
      },
      onDiscard: () => {
        latest.current.discard();
      },
    }),
    [latest],
  );

  return (
    <Modal transparent visible onRequestClose={onClose}>
      <View
        nativeID={dialog}
        role="dialog"
        accessibilityLabel="Review"
        style={[styles.panel, panelPosition(anchor, window, 560)]}
      >
        <Text style={styles.title}>{reviewTitle(pendingCount(props))}</Text>
        <MessageBox
          {...messageText(posting.pullRequest, comments.length > 0)}
          message={props.message}
          onMessage={(text) => {
            onChange({ kind: "message", text });
          }}
          onSend={sent.onChoose}
          onList={() => {
            focus.to(order[0] ?? "message");
          }}
          focus={focus}
          theme={theme}
        />
        <ScrollView style={styles.list}>
          <ReviewFiles
            files={files}
            order={order}
            focus={focus}
            onDiscard={discard}
            onShow={(comment, file) => {
              onClose();
              props.onShow(comment, file);
            }}
            canShow={props.canShow}
            places={posting.places}
            theme={theme}
          />
          <ThreadList
            listing={listing}
            showsResolved={showsResolved}
            onShowResolved={setShowsResolved}
            order={order}
            focus={focus}
            questions={questions}
            theme={theme}
            {...forThreads}
          />
        </ScrollView>
        <PostNotice notice={posting.notice} theme={theme} />
        <View style={styles.footer}>
          <DiscardReview
            armed={armed}
            pending={props}
            onDiscard={discard}
            disabled={sending || !isDiscardable(props, props.message)}
            theme={theme}
          />
          <View style={styles.spacer} />
          <SendFeedback
            {...sent}
            sendable={comments.length > 0}
            posting={posting}
            attempts={attempts}
            questions={questions}
            theme={theme}
          />
        </View>
      </View>
      <Pressable
        nativeID={backdrop}
        accessibilityRole="button"
        accessibilityLabel="Close review"
        focusable={false}
        style={StyleSheet.absoluteFill}
        onPress={onClose}
      />
    </Modal>
  );
}

// The review of the comments pending, over the page above the button it's opened from, until it's
// closed, with Escape or a click outside it, or once it's sent or discarded: what the agent's asked,
// the comments under their files, each of which shows it in its file's diff, and what sends it, to an
// agent chosen from those in the workspace as they are then, or posts it to the branch's pull request,
// or discards it.
export function ReviewPanel(props: ReviewPanelProps): ReactElement {
  return (
    <ReviewPosting {...props}>
      {(posting, postable) => (
        <FeedbackSending {...props} postable={postable}>
          {(sent) => <ReviewDialog {...props} sent={sent} posting={posting} />}
        </FeedbackSending>
      )}
    </ReviewPosting>
  );
}
