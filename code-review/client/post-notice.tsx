import type { PluginTheme } from "@getpaseo/plugin";
import { ExternalLink } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useContext, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { FontSizesContext } from "./fonts";
import type { Notice } from "./posting-said";

interface PostNoticeProps {
  notice: Notice | undefined;
  theme: PluginTheme;
}

// What's said of posting the review to the pull request, over what sends it, while there's something
// to say, with a link to the page to go to for it, if there's one.
export function PostNotice({ notice, theme }: PostNoticeProps): ReactElement | null {
  const fonts = useContext(FontSizesContext);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        notice: {
          gap: 2,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
        },
        said: { fontSize: fonts.small, color: theme.colors.foreground },
        link: { fontSize: fonts.small, color: theme.colors.accent },
      }),
    [theme, fonts],
  );

  return notice === undefined ? null : (
    <View role="status" style={styles.notice}>
      <Text selectable style={styles.said}>
        {notice.said}
      </Text>
      {notice.url === undefined ? null : (
        <ExternalLink href={notice.url} accessibilityLabel="Open on GitHub">
          <Text style={styles.link}>Open on GitHub</Text>
        </ExternalLink>
      )}
    </View>
  );
}
