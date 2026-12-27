// Stryker disable all: this module imports react-native, which Vitest can't load.
import type { PluginTheme } from "@getpaseo/plugin";
import { useContext, useMemo } from "react";
import { StyleSheet } from "react-native";

import { FontSizesContext } from "./fonts";
import type { FontSizes } from "./fonts";

// The styles of the sidebar's groups: their headings and their files' rows.
function stylesOf(theme: PluginTheme, fonts: FontSizes) {
  return {
    ...StyleSheet.create({
      group: { marginBottom: 12 },
      // Hovering it reveals its buttons, though it does nothing pressed, but for its triangle and
      // its heading, which fill it.
      headingRow: {
        flexDirection: "row",
        alignItems: "center",
        minHeight: fonts.row,
        paddingRight: 12,
        cursor: "auto",
      },
      // In the gutter left of the heading, which lines the heading up with the files under it.
      toggle: { width: 16, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
      // Drawn by its left border between transparent top and bottom ones, so it points right, and
      // down once turned.
      triangle: {
        borderTopWidth: 4,
        borderBottomWidth: 4,
        borderLeftWidth: 6,
        borderTopColor: "transparent",
        borderBottomColor: "transparent",
        borderLeftColor: theme.colors.foregroundMuted,
      },
      hoveredTriangle: { borderLeftColor: theme.colors.foreground },
      turned: { transform: [{ rotate: "90deg" }] },
      // As tall as its row, so a press anywhere beside the triangle opens the group, rather than
      // only one on the heading's text.
      headingButton: {
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "stretch",
        gap: 8,
      },
      heading: {
        fontSize: fonts.label,
        fontWeight: "600",
        letterSpacing: 0.5,
        color: theme.colors.foreground,
      },
      // After the heading, of how many of the files under it are marked as reviewed.
      reviewed: { fontSize: fonts.label, color: theme.colors.foregroundMuted },
      row: { minHeight: fonts.row, justifyContent: "center", paddingLeft: 16, paddingRight: 12 },
      path: { fontSize: fonts.text, color: theme.colors.foreground },
      // As Paseo's Changes tab dims a file's name while it isn't hovered or selected.
      dimmedPath: { opacity: 0.76 },
      pending: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
      pendingCount: { fontSize: fonts.text, color: theme.colors.foregroundMuted },
      plain: {},
      revealed: { backgroundColor: theme.colors.surface1 },
      open: { backgroundColor: theme.colors.surface2 },
      selected: { backgroundColor: theme.colors.surface2 },
    }),
    pendingIcon: fonts.buttonIcon,
  };
}

export type SidebarStyles = ReturnType<typeof stylesOf>;

export function useStyles(theme: PluginTheme): SidebarStyles {
  const fonts = useContext(FontSizesContext);

  return useMemo(() => stylesOf(theme, fonts), [theme, fonts]);
}
