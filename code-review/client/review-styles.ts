// Stryker disable all: this module imports react-native, which Vitest can't load.
import type { PluginTheme } from "@getpaseo/plugin";
import { useContext, useMemo } from "react";
import { StyleSheet } from "react-native";

import { FontSizesContext } from "./fonts";
import type { FontSizes } from "./fonts";

function stylesOf(theme: PluginTheme, fonts: FontSizes) {
  return StyleSheet.create({
    // Over the backdrop, which comes after it so that the modal's focus goes into it.
    panel: {
      position: "absolute",
      zIndex: 1,
      borderWidth: 1,
      borderRadius: 8,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.3)",
    },
    title: {
      paddingHorizontal: 12,
      paddingTop: 10,
      fontSize: fonts.label,
      fontWeight: "700",
      color: theme.colors.foregroundMuted,
    },
    list: { flexShrink: 1 },
    footer: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      padding: 8,
      paddingLeft: 12,
      borderTopWidth: 1,
      borderColor: theme.colors.border,
    },
    spacer: { flex: 1 },
  });
}

type ReviewStyles = ReturnType<typeof stylesOf>;

export function useReviewStyles(theme: PluginTheme): ReviewStyles {
  const fonts = useContext(FontSizesContext);

  return useMemo(() => stylesOf(theme, fonts), [theme, fonts]);
}
