import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useContext, useId, useLayoutEffect, useRef } from "react";
import { Text, View } from "react-native";

import { FontSizesContext } from "./fonts";
import { Hoverable } from "./hoverable";
import { useCommands } from "./keyboard";
import { ListedReply } from "./listed-reply";
import type { ListingProps } from "./listed-reply";
import { useListedStyles } from "./listed-styles";
import { ListedThreadItem } from "./listed-thread";
import { resolvedCommand } from "./thread-keys";
import { resolvedLabel } from "./thread-listing";
import type { FileThreads, ThreadListing } from "./thread-listing";

interface FilesProps extends ListingProps {
  files: readonly FileThreads[];
}

// Threads, under the file each is of.
function Files({ files, ...props }: FilesProps): ReactElement {
  const styles = useListedStyles(props.theme);

  return (
    <>
      {files.map(({ path, threads }) => (
        <View key={path} role="list" accessibilityLabel={path} style={styles.file}>
          <Text style={styles.path}>{path}</Text>
          {threads.map((listed) => (
            <ListedThreadItem key={listed.thread.id} listed={listed} {...props} />
          ))}
        </View>
      ))}
    </>
  );
}

// What the review calls the replies to threads the pull request no longer has.
const gone = "Its thread is gone";

interface StraysProps extends ListingProps {
  strays: ThreadListing["strays"];
}

// The replies pending to threads the pull request no longer has, which can still be edited and
// deleted.
function Strays({ strays, ...props }: StraysProps): ReactElement | null {
  const styles = useListedStyles(props.theme);

  return strays.length === 0 ? null : (
    <View role="list" accessibilityLabel={gone} style={styles.file}>
      <Text style={styles.path}>{gone}</Text>
      {strays.map((reply) => (
        <ListedReply key={reply.id} reply={reply} onShowReply={undefined} {...props} />
      ))}
    </View>
  );
}

// Whether the resolved threads show in the review, and what shows them, or hides them.
export interface ResolvedShown {
  showsResolved: boolean;
  onShowResolved: (shows: boolean) => void;
}

interface ToggleProps extends ResolvedShown, ListingProps {
  count: number;
}

// How many threads are resolved, which shows them once pressed, and hides them again. Keys move focus
// to it as to what the review lists, and → shows them too.
function ResolvedToggle({
  count,
  showsResolved,
  onShowResolved,
  order,
  focus,
  theme,
}: ToggleProps): ReactElement {
  const styles = useListedStyles(theme);
  const { buttonIcon } = useContext(FontSizesContext);
  const id = useId();
  const element = useRef<View>(null);

  useLayoutEffect(
    () =>
      focus.add("resolved", {
        focus: () => {
          element.current?.focus();
        },
      }),
    [focus],
  );

  useCommands(id, "threadItem", (command) =>
    resolvedCommand(command, {
      place: "resolved",
      order,
      focus,
      onShow: () => {
        onShowResolved(true);
      },
    }),
  );

  return (
    <Hoverable
      ref={element}
      nativeID={id}
      accessibilityRole="button"
      accessibilityLabel={resolvedLabel(count)}
      aria-expanded={showsResolved}
      style={styles.resolved}
      onPress={() => {
        onShowResolved(!showsResolved);
      }}
    >
      {({ hovered }) => (
        <View style={[styles.toggle, hovered && styles.hovered]}>
          <Icon
            name={showsResolved ? "ChevronDown" : "ChevronRight"}
            size={buttonIcon}
            color={theme.colors.foregroundMuted}
          />
          <Text selectable={false} style={styles.count}>
            {resolvedLabel(count)}
          </Text>
        </View>
      )}
    </Hoverable>
  );
}

interface ThreadFilesProps extends ListingProps, ResolvedShown {
  listing: ThreadListing;
}

// The pull request's threads, by file: those that aren't resolved, then how many are, and those once
// they're to show.
export function ThreadFiles({
  listing: { unresolved, resolved, resolvedCount, strays },
  showsResolved,
  onShowResolved,
  ...props
}: ThreadFilesProps): ReactElement {
  return (
    <>
      <Files files={unresolved} {...props} />
      <Strays strays={strays} {...props} />
      {resolvedCount === 0 ? null : (
        <ResolvedToggle
          count={resolvedCount}
          showsResolved={showsResolved}
          onShowResolved={onShowResolved}
          {...props}
        />
      )}
      {showsResolved ? <Files files={resolved} {...props} /> : null}
    </>
  );
}
