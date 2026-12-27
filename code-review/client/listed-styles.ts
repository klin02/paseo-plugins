// Stryker disable all: this module imports react-native, which Vitest can't load.
import type { PluginTheme } from "@getpaseo/plugin";
import { useContext, useMemo } from "react";
import { StyleSheet } from "react-native";

import { FontSizesContext } from "./fonts";
import type { FontSizes } from "./fonts";

// Paseo sets its UI font on everything in the app but what's marked data-pmono.
export const paseoMonospace = { pmono: "" };

const monospace =
  "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";

function stylesOf(theme: PluginTheme, fonts: FontSizes) {
  return StyleSheet.create({
    file: { paddingVertical: 4 },
    path: {
      paddingHorizontal: 12,
      paddingVertical: 4,
      fontSize: fonts.small,
      fontWeight: "600",
      color: theme.colors.foreground,
    },
    row: { flexDirection: "row", alignItems: "flex-start", gap: 2, paddingRight: 8 },
    link: { flex: 1, borderRadius: 4, overflow: "hidden" },
    content: { gap: 2, paddingLeft: 12, paddingRight: 4, paddingVertical: 4 },
    hovered: { backgroundColor: theme.colors.surface2 },
    line: { flexDirection: "row", gap: 8 },
    number: {
      minWidth: fonts.number - 8,
      fontFamily: monospace,
      fontSize: fonts.code,
      color: theme.colors.foregroundMuted,
    },
    code: {
      flex: 1,
      fontFamily: monospace,
      fontSize: fonts.code,
      color: theme.colors.foregroundMuted,
    },
    body: { fontSize: fonts.commentText, color: theme.colors.foreground },
    // What there is to say of where a comment goes on the pull request.
    note: { fontSize: fonts.small, color: theme.colors.statusWarning },
    editor: { paddingHorizontal: 8, paddingVertical: 4 },
    // Of a thread of the pull request, who started it, the lines GitHub shows with it, all of one that
    // no diff shows, and its buttons.
    author: { fontWeight: "600" },
    hunk: {
      padding: 8,
      borderRadius: 4,
      fontFamily: monospace,
      fontSize: fonts.code,
      color: theme.colors.foregroundMuted,
      backgroundColor: theme.colors.surface2,
    },
    whole: { flex: 1, gap: 6, paddingLeft: 12, paddingRight: 4, paddingVertical: 4 },
    buttons: { flexDirection: "row", alignItems: "center", gap: 2 },
    // The replies pending to a thread, under it, each marked as one is under its line.
    replies: { paddingLeft: 16 },
    pending: { fontSize: fonts.small, fontWeight: "600", color: theme.colors.statusWarning },
    // How many threads are resolved, which shows them.
    resolved: { alignSelf: "flex-start", marginHorizontal: 8, borderRadius: 4 },
    toggle: { flexDirection: "row", alignItems: "center", gap: 4, padding: 4, borderRadius: 4 },
    count: { fontSize: fonts.small, color: theme.colors.foregroundMuted },
  });
}

export type ListedStyles = ReturnType<typeof stylesOf>;

// What the review lists looks like: comments pending, and the pull request's threads.
export function useListedStyles(theme: PluginTheme): ListedStyles {
  const fonts = useContext(FontSizesContext);

  return useMemo(() => stylesOf(theme, fonts), [theme, fonts]);
}
