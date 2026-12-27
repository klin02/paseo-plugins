import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactElement, ReactNode } from "react";
import { useContext } from "react";
import { Text, View } from "react-native";

import type { PullThread } from "../shared/pull-threads";
import { useCommentStyles } from "./comment-styles";
import { FontSizesContext } from "./fonts";
import { Hoverable } from "./hoverable";
import { resolvedSaid, starterOf, threadStart } from "./thread-said";

interface FoldedProps {
  thread: PullThread;
  // How many replies are pending to it.
  replies: number;
  theme: PluginTheme;
}

// Of a thread that's folded, who started it and how, and whether a reply's pending to it.
function Folded({ thread, replies, theme }: FoldedProps): ReactElement {
  const styles = useCommentStyles(theme);

  return (
    <>
      <Text numberOfLines={1} style={styles.start}>
        <Text style={styles.author}>{starterOf(thread)}</Text> {threadStart(thread)}
      </Text>
      {replies === 0 ? null : (
        <Text selectable={false} style={styles.pending}>
          Pending
        </Text>
      )}
    </>
  );
}

interface ThreadFoldProps extends FoldedProps {
  isFolded: boolean;
  onFold: (isFolded: boolean) => void;
  // What's at the row's end while it's folded.
  children: ReactNode;
}

// The row over a resolved thread.
function Fold({ isFolded, onFold, children, ...folded }: ThreadFoldProps): ReactElement {
  const { thread, theme } = folded;
  const styles = useCommentStyles(theme);
  const { buttonIcon } = useContext(FontSizesContext);
  const said = resolvedSaid(thread);
  const chevron = isFolded ? "ChevronRight" : "ChevronDown";

  return (
    <View style={styles.header}>
      <Hoverable
        accessibilityRole="button"
        accessibilityLabel={said}
        aria-expanded={!isFolded}
        style={styles.fold}
        onPress={() => {
          onFold(!isFolded);
        }}
      >
        {({ hovered }) => (
          <View style={[styles.foldRow, hovered && styles.hovered]}>
            <Icon name={chevron} size={buttonIcon} color={theme.colors.foregroundMuted} />
            <Text selectable={false} style={styles.resolved}>
              {said}
            </Text>
            {isFolded ? <Folded {...folded} /> : null}
          </View>
        )}
      </Hoverable>
      {isFolded ? children : null}
    </View>
  );
}

// Over a thread that's resolved, that it is, and by whom, which folds it to this one line once
// pressed, with who started it and how, and unfolds it.
export function ThreadFold(props: ThreadFoldProps): ReactElement | null {
  return props.thread.isResolved ? <Fold {...props} /> : null;
}
