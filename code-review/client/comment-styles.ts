// Stryker disable all: this module imports react-native, which Vitest can't load.
import type { PluginTheme } from "@getpaseo/plugin";
import { useContext, useMemo } from "react";
import { StyleSheet } from "react-native";

import { FontSizesContext } from "./fonts";
import type { FontSizes } from "./fonts";

function stylesOf(theme: PluginTheme, fonts: FontSizes) {
  return StyleSheet.create({
    // Under the line, from where its text starts.
    thread: { gap: 6, maxWidth: 760, paddingTop: 4, paddingBottom: 8, paddingRight: 12 },
    box: {
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderWidth: 1,
      borderRadius: 6,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    // The box, rather than the input in it, shows it has focus.
    focused: { borderColor: theme.colors.accent },
    header: { flexDirection: "row", alignItems: "center", gap: 4 },
    // As GitHub marks a comment of a review not yet submitted, in a pill as large to its text.
    pending: {
      marginRight: "auto",
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderWidth: 1,
      borderRadius: fonts.button,
      borderColor: theme.colors.statusWarning,
      fontSize: fonts.small,
      fontWeight: "600",
      color: theme.colors.statusWarning,
    },
    // Which lines a comment on several is on.
    range: { fontSize: fonts.small, color: theme.colors.foregroundMuted },
    // The comments of a thread on GitHub, each of them, and who wrote it.
    comments: { gap: 10 },
    said: { gap: 2 },
    saidBy: { flexDirection: "row", alignItems: "center", gap: 8 },
    author: { fontSize: fonts.small, fontWeight: "600", color: theme.colors.foreground },
    hidden: { fontSize: fonts.commentText, color: theme.colors.foregroundMuted },
    // As a pending one's marked, but that nothing's to be done about it.
    outdated: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderWidth: 1,
      borderRadius: fonts.button,
      borderColor: theme.colors.border,
      fontSize: fonts.small,
      color: theme.colors.foregroundMuted,
    },
    // Over a thread that's resolved, and all there is of one that's folded.
    fold: { flex: 1, borderRadius: 4 },
    foldRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    hovered: { opacity: 0.8 },
    resolved: { flexShrink: 0, fontSize: fonts.small, color: theme.colors.foregroundMuted },
    start: { flexShrink: 1, fontSize: fonts.small, color: theme.colors.foregroundMuted },
    // The replies pending to a thread.
    replies: { gap: 6 },
    // What replies to a thread, and resolves it, at its end.
    actions: { flexDirection: "row", gap: 6 },
    body: { fontSize: fonts.commentText, color: theme.colors.foreground },
    input: {
      minHeight: Math.round(3.5 * fonts.commentText),
      padding: 0,
      fontSize: fonts.commentText,
      color: theme.colors.foreground,
      outlineWidth: 0,
    },
    buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 6 },
  });
}

// What a comment looks like under its line, and where one's written.
export function useCommentStyles(theme: PluginTheme): ReturnType<typeof stylesOf> {
  const fonts = useContext(FontSizesContext);

  return useMemo(() => stylesOf(theme, fonts), [theme, fonts]);
}
