import type { PluginTheme } from "@getpaseo/plugin";
import { Markdown } from "@getpaseo/plugin/client/ui";
import type { ReactElement, ReactNode } from "react";
import { Text, View } from "react-native";

import type { PullThread, ThreadComment } from "../shared/pull-threads";
import { Ago } from "./ago-label";
import { useCommentStyles } from "./comment-styles";
import { withoutImages } from "./markdown";
import { authorOf, hiddenSaid } from "./thread-said";

interface BodyProps {
  comment: ThreadComment;
  theme: PluginTheme;
}

// What the comment says, as Markdown, its images as links to them, as one shown would tell whoever
// wrote it who's reading it. Of one hidden on GitHub, only that it is, and why.
function Body({ comment: { hidden, body }, theme }: BodyProps): ReactElement {
  const styles = useCommentStyles(theme);

  return hidden === null ? (
    <Markdown>{withoutImages(body)}</Markdown>
  ) : (
    <Text style={styles.hidden}>{hiddenSaid(hidden)}</Text>
  );
}

interface SaidProps extends BodyProps {
  // What's beside who wrote it, if anything.
  children?: ReactNode;
}

// A comment of a thread on GitHub: who wrote it, how long ago, and what it says.
function Said({ comment, children, theme }: SaidProps): ReactElement {
  const styles = useCommentStyles(theme);

  return (
    <View style={styles.said}>
      <View style={styles.saidBy}>
        <Text style={styles.author}>{authorOf(comment)}</Text>
        <Ago since={comment.written} theme={theme} />
        {children}
      </View>
      <Body comment={comment} theme={theme} />
    </View>
  );
}

interface ThreadCommentsProps {
  thread: PullThread;
  // What's beside who started the thread.
  children?: ReactNode;
  theme: PluginTheme;
}

// The thread's comments on GitHub, from the first.
export function ThreadComments({
  thread: { comments },
  children,
  theme,
}: ThreadCommentsProps): ReactElement {
  const styles = useCommentStyles(theme);
  const [first, ...answers] = comments;

  return (
    <View style={styles.comments}>
      {first === undefined ? null : (
        <Said comment={first} theme={theme}>
          {children}
        </Said>
      )}
      {answers.map((comment) => (
        <Said key={comment.id} comment={comment} theme={theme} />
      ))}
    </View>
  );
}
