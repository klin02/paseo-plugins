import type { PluginTheme } from "@getpaseo/plugin";
import { ExternalLink } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useContext, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { PullThread } from "../shared/pull-threads";
import { FontSizesContext } from "./fonts";
import { chordOf } from "./keymap";
import { ShortcutTip } from "./shortcut-tip";
import { shortcutText } from "./shortcuts";
import { pageOf } from "./thread-said";
import { onMac } from "./web";

interface ThreadLinkProps {
  // The ID of the element it's in, by which its key follows it.
  id: string;
  thread: PullThread;
  theme: PluginTheme;
}

// Opens the thread on GitHub, at the end of the row it's in, as its key does, which shows under it
// once the pointer rests on it.
export function ThreadLink({ id, thread, theme }: ThreadLinkProps): ReactElement {
  const fonts = useContext(FontSizesContext);
  const [resting, setResting] = useState(false);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        link: { marginLeft: "auto" },
        text: { fontSize: fonts.small, color: theme.colors.foregroundMuted },
      }),
    [theme, fonts],
  );

  return (
    <View
      nativeID={id}
      style={styles.link}
      onPointerEnter={() => {
        setResting(true);
      }}
      onPointerLeave={() => {
        setResting(false);
      }}
    >
      <ExternalLink href={pageOf(thread)} accessibilityLabel="Open thread on GitHub">
        <Text style={styles.text}>GitHub</Text>
      </ExternalLink>
      <ShortcutTip
        shortcut={shortcutText(chordOf("thread", "onGitHub", onMac()), onMac())}
        resting={resting}
        theme={theme}
      />
    </View>
  );
}
