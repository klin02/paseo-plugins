import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { SentReview } from "./comments";
import { useFocusReturn } from "./focus-return";
import { FontSizesContext } from "./fonts";
import { KeyHintsContext } from "./hint-store";
import { chordOf } from "./keymap";
import type { Rect } from "./menu";
import type { WrittenNowhere } from "./placing";
import { PostAttempts } from "./post-attempts";
import type { Attempts } from "./post-attempts";
import { PullReadContext } from "./pull-context";
import { isReviewable } from "./pull-said";
import type { ReviewKeys } from "./review-keys";
import { ReviewPanel } from "./review-panel";
import type { ReviewPanelProps } from "./review-panel";
import {
  barShows,
  isReviewing,
  pendingCount,
  reviewLabel,
  unresolvedLabel,
  writtenNowhereSaid,
} from "./review-text";
import { shortcutText } from "./shortcuts";
import { TextButton } from "./text-button";
import { onMac } from "./web";

type PanelProps = Omit<ReviewPanelProps, "anchor" | "onClose">;

type ButtonProps = PanelProps & {
  // What keys anywhere in the panel open the review with, and the panel's ID.
  keys: ReviewKeys;
  panel: string;
};

// The button that opens the review, as its key does, which says how many comments and replies are
// pending, and the review, above it, until it's closed. Focus then goes back where it was, but once the review
// shows a comment in its diff.
function ReviewButton({ keys, panel, ...props }: ButtonProps): ReactElement {
  const { theme } = props;
  const label = reviewLabel(pendingCount(props));
  const button = useRef<View>(null);
  const [anchor, setAnchor] = useState<Rect>();
  const { keep, leave } = useFocusReturn(anchor !== undefined, panel);

  const open = useCallback(() => {
    keep();
    button.current?.measureInWindow((x, y, width, height) => {
      setAnchor({ x, y, width, height });
    });
  }, [keep, setAnchor]);

  useLayoutEffect(() => keys.addOpener(open), [keys, open]);

  return (
    <>
      <TextButton
        buttonRef={button}
        label={label}
        accessibilityLabel={label}
        look="primary"
        disabled={false}
        onPress={open}
        shortcut={shortcutText(chordOf("panel", "review", onMac()), onMac())}
        theme={theme}
      />
      {anchor === undefined ? null : (
        <ReviewPanel
          anchor={anchor}
          onClose={() => {
            setAnchor(undefined);
          }}
          {...props}
          onShow={(comment, file) => {
            leave();
            props.onShow(comment, file);
          }}
          onShowThread={(thread, reply) => {
            leave();
            props.onShowThread(thread, reply);
          }}
        />
      )}
    </>
  );
}

type ReviewBarProps = Omit<ButtonProps, "attempts"> & {
  // How many of the pull request's threads aren't resolved.
  unresolved: number;
  // The review last sent, while it can be restored, and what restores it.
  restorable: SentReview | undefined;
  onRestore: () => void;
  // What's being written under a line, if anything, while it shows under none, as while its line is
  // changed, and what discards it.
  writtenNowhere: WrittenNowhere | undefined;
  onDiscardWritten: () => void;
};

type BarProps = ReviewBarProps & {
  // Whether the branch has a pull request that can be reviewed.
  reviewable: boolean;
  attempts: Attempts;
};

interface NowhereNoteProps {
  written: WrittenNowhere | undefined;
  onDiscard: () => void;
  theme: PluginTheme;
}

// While what's being written under a line shows under none, what says it's no longer in its diffs,
// and what discards it, as Cancel does: a new comment, or an edit of one saved, which stays pending
// as it was saved.
function NowhereNote({ written, onDiscard, theme }: NowhereNoteProps): ReactElement | null {
  const fonts = useContext(FontSizesContext);

  const style = useMemo(
    () => ({ flex: 1, fontSize: fonts.small, color: theme.colors.foregroundMuted }),
    [theme, fonts],
  );

  if (written === undefined) {
    return null;
  }

  const { note, discard } = writtenNowhereSaid(written);

  return (
    <>
      <Text style={style}>{note}</Text>
      <TextButton
        label={discard}
        accessibilityLabel={discard}
        look="plain"
        disabled={false}
        onPress={onDiscard}
        theme={theme}
      />
    </>
  );
}

interface UnresolvedProps {
  count: number;
  theme: PluginTheme;
}

// How many of the pull request's threads are unresolved, while any is.
function Unresolved({ count, theme }: UnresolvedProps): ReactElement | null {
  const fonts = useContext(FontSizesContext);

  const style = useMemo(
    () => ({ fontSize: fonts.small, color: theme.colors.foregroundMuted }),
    [theme, fonts],
  );

  const label = unresolvedLabel(count);

  return label === undefined ? null : <Text style={style}>{label}</Text>;
}

// The bar's buttons: while what's being written under a line shows under none, what says so, and
// what discards it, what restores the review last sent, while it can be, and while there's a review,
// what opens it, and how many of the pull request's threads are unresolved.
function Bar({
  reviewable,
  unresolved,
  restorable,
  onRestore,
  writtenNowhere,
  onDiscardWritten,
  ...props
}: BarProps): ReactElement {
  const { comments, replies, theme } = props;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        bar: {
          flexDirection: "row",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
      }),
    [theme],
  );

  return (
    <View style={styles.bar}>
      <NowhereNote written={writtenNowhere} onDiscard={onDiscardWritten} theme={theme} />
      {restorable === undefined ? null : (
        <TextButton
          label="Restore sent review"
          accessibilityLabel="Restore sent review"
          look="plain"
          disabled={false}
          onPress={onRestore}
          theme={theme}
        />
      )}
      {isReviewing({ comments, replies, reviewable }) ? <ReviewButton {...props} /> : null}
      <Unresolved count={unresolved} theme={theme} />
    </View>
  );
}

// Tells the strip of keys whether comments or replies are pending, and whether there's a review to
// open, which some keys act on.
function useReviewHints(props: Pick<BarProps, "comments" | "replies" | "reviewable">): void {
  const hints = useContext(KeyHintsContext);
  const pending = pendingCount(props) > 0;
  const review = isReviewing(props);

  useLayoutEffect(() => {
    hints.having({ comments: pending, review });
  }, [hints, pending, review]);
}

// While it has anything, as barShows has it, a bar under the diff whose button, which says how many
// comments are pending, opens the review, as GitHub's opens a review being written, whose other
// button restores the review sent, and which says what's being written under a line is no
// longer in its diffs, beside what discards it. The review is sent, or posted, once at a time, though
// it's closed and opened again while it is.
export function ReviewBar(props: ReviewBarProps): ReactElement {
  const bar = { ...props, reviewable: isReviewable(useContext(PullReadContext)) };

  useReviewHints(bar);

  return (
    <PostAttempts workspace={props.workspace}>
      {(attempts) => (barShows(bar) ? <Bar {...bar} attempts={attempts} /> : null)}
    </PostAttempts>
  );
}
