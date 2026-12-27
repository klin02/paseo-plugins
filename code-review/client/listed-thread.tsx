import type { ReactElement } from "react";
import { useId, useLayoutEffect, useRef } from "react";
import { Text, View } from "react-native";

import type { CommentKey } from "./focus-into";
import { followLink } from "./follow-link";
import { Hoverable } from "./hoverable";
import { IconButton } from "./icon-button";
import { hintsIn } from "./key-hints";
import { Hinted } from "./key-strip";
import { useBarFocus, useCommands } from "./keyboard";
import { chordOf } from "./keymap";
import { ListedReply } from "./listed-reply";
import type { ListingProps } from "./listed-reply";
import { paseoMonospace, useListedStyles } from "./listed-styles";
import { PendingReplies } from "./pending-replies";
import { threadKey } from "./pull-threads";
import type { ListedThread } from "./pull-threads";
import { replyKey } from "./replying";
import { SendListedThread } from "./send-threads";
import { shortcutText } from "./shortcuts";
import { ThreadComments } from "./thread-comments";
import { threadItemCommand } from "./thread-keys";
import { ThreadLink } from "./thread-link";
import { afterResolved, isWhole, lineSaid, showLabel, whereSaid } from "./thread-listing";
import {
  isGone,
  resolveIcon,
  resolveLabel,
  starterOf,
  threadLabel,
  threadStart,
} from "./thread-said";
import { onMac, useInsetFocusRing } from "./web";

interface ListedThreadProps extends ListingProps {
  listed: ListedThread;
}

interface ShownThreadProps extends Pick<ListedThreadProps, "listed" | "theme"> {
  // Shows it in its diff, where one can.
  onShowThread: (() => void) | undefined;
}

// Where a thread is: its line's number and text, or why it has none here, and that GitHub has it on
// none of the pull request's any more.
function Where({ listed, theme }: Pick<ListedThreadProps, "listed" | "theme">): ReactElement {
  const styles = useListedStyles(theme);

  return (
    <View dataSet={paseoMonospace} style={styles.line}>
      <Text style={styles.number}>{lineSaid(listed)}</Text>
      <Text numberOfLines={1} style={styles.code}>
        {whereSaid(listed)}
      </Text>
      {isGone(listed.thread) ? <Text style={styles.number}>Outdated</Text> : null}
    </View>
  );
}

// Where a thread is, and how it starts, which shows it in its diff, where one can.
function ThreadStart({ listed, onShowThread, theme }: ShownThreadProps): ReactElement {
  const { thread } = listed;
  const styles = useListedStyles(theme);

  return (
    <Hoverable
      accessibilityRole="button"
      accessibilityLabel={showLabel(listed)}
      disabled={onShowThread === undefined}
      style={styles.link}
      onPress={onShowThread}
    >
      {({ hovered }) => (
        <View style={[styles.content, hovered && styles.hovered]}>
          <Where listed={listed} theme={theme} />
          <Text numberOfLines={2} style={styles.body}>
            <Text style={styles.author}>{starterOf(thread)}</Text> {threadStart(thread)}
          </Text>
        </View>
      )}
    </Hoverable>
  );
}

// All of a thread no diff here shows: where it is, the lines GitHub shows with it, and its comments.
function WholeThread({ listed, theme }: Pick<ListedThreadProps, "listed" | "theme">): ReactElement {
  const { thread } = listed;
  const styles = useListedStyles(theme);

  return (
    <View style={styles.whole}>
      <Where listed={listed} theme={theme} />
      {thread.hunk === "" ? null : (
        <View dataSet={paseoMonospace}>
          <Text selectable style={styles.hunk}>
            {thread.hunk}
          </Text>
        </View>
      )}
      <ThreadComments thread={thread} theme={theme} />
    </View>
  );
}

interface ThreadButtonsProps extends Pick<ListedThreadProps, "listed" | "theme"> {
  // The ID of what the link to the thread is in.
  link: string;
  onReply: () => void;
  onResolve: () => void;
}

// What replies to a thread, and what resolves it, or unresolves it, where GitHub lets the viewer,
// what sends it to an agent, and a link to it there.
function ThreadButtons({
  listed: { thread },
  link,
  onReply,
  onResolve,
  theme,
}: ThreadButtonsProps): ReactElement {
  const styles = useListedStyles(theme);

  return (
    <View style={styles.buttons}>
      {thread.canReply ? (
        <IconButton
          label="Reply to thread"
          icon="Reply"
          shortcut={shortcutText(chordOf("threadItem", "reply", onMac()), onMac())}
          onPress={onReply}
          theme={theme}
        />
      ) : null}
      {thread.canResolve ? (
        <IconButton
          label={`${resolveLabel(thread)} thread`}
          icon={resolveIcon(thread)}
          shortcut={shortcutText(chordOf("threadItem", "resolve", onMac()), onMac())}
          onPress={onResolve}
          theme={theme}
        />
      ) : null}
      <SendListedThread thread={thread} theme={theme} />
      <ThreadLink id={link} thread={thread} theme={theme} />
    </View>
  );
}

interface RowProps extends ListedThreadProps {
  onShowThread: (() => void) | undefined;
}

// A thread the review lists. With focus on it, keys reply to it, there in the list, resolve it, open it
// on GitHub, show it in its diff, and move focus to what's listed after it and before it, and as they
// resolve it, on to what takes its place.
function ThreadRow({ listed, onShowThread, ...props }: RowProps): ReactElement {
  const { thread } = listed;
  const { canReply, canResolve, isResolved } = thread;
  const { order, focus, replies, theme } = props;
  const styles = useListedStyles(theme);
  const place = threadKey(thread);
  const id = useId();
  const link = useId();
  const element = useRef<View>(null);
  const { focused, handlers } = useBarFocus();

  useLayoutEffect(
    () =>
      focus.add(place, {
        focus: () => {
          element.current?.focus();
        },
      }),
    [focus, place],
  );

  function resolve(): void {
    focus.to(afterResolved(order, thread.id, replies.to));
    props.threads.onResolve(thread);
  }

  useInsetFocusRing(id);
  useCommands(id, "threadItem", (command, own) =>
    threadItemCommand(command, own, {
      place,
      order,
      focus,
      canReply,
      canResolve,
      onShow: onShowThread,
      onReply: () => {
        replies.onReply(thread.id, "list", true);
      },
      onResolve: resolve,
      onGitHub: () => {
        followLink(link);
      },
    }),
  );

  return (
    <View
      ref={element}
      nativeID={id}
      tabIndex={-1}
      role="group"
      accessibilityLabel={threadLabel(thread)}
      style={styles.row}
      {...handlers}
    >
      <Hinted
        focused={focused}
        hints={() =>
          hintsIn.threadItem(
            { canReply, canResolve, isResolved, shown: onShowThread !== undefined },
            onMac(),
          )
        }
      />
      {isWhole(listed) ? (
        <WholeThread listed={listed} theme={theme} />
      ) : (
        <ThreadStart listed={listed} onShowThread={onShowThread} theme={theme} />
      )}
      <ThreadButtons
        listed={listed}
        link={link}
        onReply={() => {
          replies.onReply(thread.id, "list");
        }}
        onResolve={resolve}
        theme={theme}
      />
    </View>
  );
}

// A thread the review lists, and under it, the replies pending to it, and one being written there.
export function ListedThreadItem(props: ListedThreadProps): ReactElement {
  const { listed, replies, focus, onShow, theme } = props;
  const { file, thread } = listed;
  const styles = useListedStyles(theme);

  // Shows the thread, or the reply, in its diff, where one can.
  function showing(reply?: CommentKey): (() => void) | undefined {
    return file === undefined
      ? undefined
      : () => {
          onShow(listed, reply);
        };
  }

  return (
    <View>
      <ThreadRow {...props} onShowThread={showing()} />
      <View style={styles.replies}>
        <PendingReplies
          thread={thread.id}
          where="list"
          replies={replies}
          focus={focus}
          onThread={() => {
            focus.to(threadKey(thread));
          }}
          theme={theme}
        >
          {(reply) => (
            <ListedReply
              key={reply.id}
              reply={reply}
              onShowReply={showing(replyKey(reply.id))}
              {...props}
            />
          )}
        </PendingReplies>
      </View>
    </View>
  );
}
