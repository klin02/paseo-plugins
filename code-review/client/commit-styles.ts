// Stryker disable all: this module imports react-native, which Vitest can't load.
import type { PluginTheme } from "@getpaseo/plugin";
import { useContext, useMemo } from "react";
import { StyleSheet } from "react-native";

import { FontSizesContext } from "./fonts";
import type { FontSizes } from "./fonts";

// The styles of the rows of the sidebar's groups of commits.
function stylesOf(theme: PluginTheme, fonts: FontSizes) {
  return StyleSheet.create({
    line: { flexDirection: "row", alignItems: "center", gap: 8 },
    // A commit's row: its subject over a line of its author and when it was written, taller than a
    // file's row by the second line.
    commit: { paddingVertical: 6, gap: 3 },
    subject: { flexGrow: 1, flexShrink: 1 },
    // Weightier than the line under it, which is smaller, so it reads first.
    commitSubject: { fontWeight: "500" },
    // How many files it changes, at the end of the subject's line, on a fill that marks it out from
    // the row's, whichever it is.
    badge: {
      flexShrink: 0,
      paddingHorizontal: 5,
      borderRadius: 3,
      fontSize: fonts.small,
      fontVariant: ["tabular-nums"],
      color: theme.colors.foregroundMuted,
      backgroundColor: theme.colors.surface2,
    },
    // On a selected row, filled as the badge is elsewhere.
    raisedBadge: { backgroundColor: theme.colors.surface0 },
    // Cut short at its end, where its line has no room for all of it.
    author: {
      flexGrow: 1,
      flexShrink: 1,
      fontSize: fonts.small,
      fontStyle: "italic",
      color: theme.colors.foregroundMuted,
    },
    written: {
      flexShrink: 0,
      fontSize: fonts.small,
      fontStyle: "italic",
      fontVariant: ["tabular-nums"],
      color: theme.colors.foregroundMuted,
    },
    detail: { flexShrink: 0, fontSize: fonts.small, color: theme.colors.foregroundMuted },
    more: { fontSize: fonts.text, color: theme.colors.foregroundMuted },
    // All the room under the bar.
    pane: { flex: 1 },
    groups: { paddingVertical: 8 },
    // Apart from the groups under it, as they're apart from each other.
    changes: { marginBottom: 12 },
  });
}

export type CommitStyles = ReturnType<typeof stylesOf>;

export function useCommitStyles(theme: PluginTheme): CommitStyles {
  const fonts = useContext(FontSizesContext);

  return useMemo(() => stylesOf(theme, fonts), [theme, fonts]);
}
