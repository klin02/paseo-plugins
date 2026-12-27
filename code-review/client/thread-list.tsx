import type { PluginTheme } from "@getpaseo/plugin";
import { ExternalLink } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { memo, useContext, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { FontSizesContext } from "./fonts";
import type { ListingProps } from "./listed-reply";
import { PullReadContext, PullThreadsContext } from "./pull-context";
import type { PullRead } from "./pull-context";
import { pullNotice, pullTitle } from "./pull-said";
import { RepliesContext } from "./replying";
import { SendUnresolved } from "./send-threads";
import { ThreadFiles } from "./thread-files";
import type { ResolvedShown } from "./thread-files";
import type { ThreadListing } from "./thread-listing";

function useStyles(theme: PluginTheme) {
  const fonts = useContext(FontSizesContext);

  return useMemo(
    () =>
      StyleSheet.create({
        list: { paddingVertical: 4, gap: 4 },
        heading: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12 },
        title: { fontSize: fonts.small, fontWeight: "600", color: theme.colors.foreground },
        notice: {
          paddingHorizontal: 12,
          fontSize: fonts.small,
          color: theme.colors.foregroundMuted,
        },
      }),
    [theme, fonts],
  );
}

interface TitleProps {
  pullRequest: NonNullable<PullRead["pullRequest"]>;
  read: PullRead["read"];
  theme: PluginTheme;
}

// What the pull request's called, with a link to it once its page is known.
function Title({ pullRequest, read, theme }: TitleProps): ReactElement {
  const styles = useStyles(theme);
  const title = <Text style={styles.title}>{pullTitle(pullRequest)}</Text>;

  return read === undefined ? title : <ExternalLink href={read.url}>{title}</ExternalLink>;
}

interface ThreadListProps
  extends
    Pick<ListingProps, "order" | "focus" | "questions" | "onShow" | "onDiscard" | "theme">,
    ResolvedShown {
  // What there is to list, once the pull request's read.
  listing: ThreadListing;
}

// The threads, in the panel that reads them.
function Threads(props: ThreadListProps): ReactElement | null {
  const threads = useContext(PullThreadsContext);
  const replies = useContext(RepliesContext);

  return threads === undefined || replies === undefined ? null : (
    <ThreadFiles threads={threads} replies={replies} {...props} />
  );
}

function PullAndThreads(props: ThreadListProps): ReactElement | null {
  const { theme } = props;
  const pull = useContext(PullReadContext);
  const styles = useStyles(theme);
  const notice = pullNotice(pull);

  if (pull.pullRequest === undefined) {
    return null;
  }

  return (
    <View role="group" accessibilityLabel={pullTitle(pull.pullRequest)} style={styles.list}>
      <View style={styles.heading}>
        <Title pullRequest={pull.pullRequest} read={pull.read} theme={theme} />
        <SendUnresolved theme={theme} />
      </View>
      {notice === undefined ? null : (
        <Text selectable style={styles.notice}>
          {notice}
        </Text>
      )}
      <Threads {...props} />
    </View>
  );
}

// The branch's pull request, in the review after the comments pending, while it has one, with its
// threads, what sends those that aren't resolved to an agent, and what keeps them from being read, or
// read again, and what to do about it. Rendered again only as what it shows changes, and not as the
// message is typed, since there can be hundreds of threads.
export const ThreadList = memo(PullAndThreads);
