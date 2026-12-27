// Stryker disable all: this module imports react-native, which Vitest can't load.
import type { PluginTheme } from "@getpaseo/plugin";
import { useContext, useMemo } from "react";
import { StyleSheet } from "react-native";

import { monospace } from "./diff-styles";
import { FontSizesContext } from "./fonts";
import type { FontSizes } from "./fonts";
import { ButtonRoomContext } from "./sidebar-look";

// The styles of the bars above the committed files' diffs, which say what they're the files of.
function stylesOf(theme: PluginTheme, fonts: FontSizes, room: number) {
  // The height of a fact's row, which the copy button's overhangs, rather than making its row
  // taller than the others.
  const factLine = Math.round(1.5 * fonts.small);

  return StyleSheet.create({
    bar: {
      gap: 8,
      paddingLeft: 12 + room,
      paddingRight: 12,
      paddingVertical: 8,
      backgroundColor: theme.colors.surface1,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    message: {
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: theme.colors.foreground,
    },
    range: { fontSize: fonts.text, color: theme.colors.foreground },
    subject: { fontWeight: "600" },
    trailers: { color: theme.colors.foregroundMuted },
    // A range's commits, one to a line.
    commits: { gap: 2 },
    commit: {
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: theme.colors.foreground,
    },
    facts: { gap: 4 },
    fact: { flexDirection: "row", alignItems: "center", gap: 8 },
    // As wide as the longest label, Committed, at any size.
    label: {
      width: 6 * fonts.small,
      fontSize: fonts.small,
      lineHeight: factLine,
      color: theme.colors.foregroundMuted,
    },
    value: {
      flexShrink: 1,
      fontSize: fonts.small,
      lineHeight: factLine,
      color: theme.colors.foreground,
    },
    copy: { marginVertical: (factLine - fonts.button) / 2 },
    copied: {
      fontSize: fonts.small,
      lineHeight: factLine,
      color: theme.colors.foregroundMuted,
    },
    lines: { fontWeight: "600" },
    added: { color: theme.colors.statusSuccess },
    removed: { color: theme.colors.statusDanger },
  });
}

export type BarStyles = ReturnType<typeof stylesOf>;

export function useBarStyles(theme: PluginTheme): BarStyles {
  const fonts = useContext(FontSizesContext);
  const room = useContext(ButtonRoomContext);

  return useMemo(() => stylesOf(theme, fonts, room), [theme, fonts, room]);
}
