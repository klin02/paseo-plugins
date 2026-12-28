// Stryker disable all: this module imports react-native, which Vitest can't load.
import type { PluginTheme } from "@getpaseo/plugin";
import { createContext, useContext, useMemo } from "react";
import { processColor, StyleSheet } from "react-native";

import { viewSettings } from "../shared/settings";
import { FontSizesContext, textPadding } from "./fonts";
import type { FontSizes } from "./fonts";
import { schemeOf } from "./syntax";
import { tintOf } from "./tints";

export interface GitHubDiffPalette {
  addedBg: string;
  addedGutterBg: string;
  addedWordsBg: string;
  addedText: string;
  removedBg: string;
  removedGutterBg: string;
  removedWordsBg: string;
  removedText: string;
  neutralBlock: string;
  hunkBg: string;
  hunkText: string;
  modifiedText: string;
  renamedText: string;
  gutterBorder: string;
}

const hexColorPattern = /^#[0-9a-fA-F]{6}$/u;

export function githubDiffPaletteOf(theme: PluginTheme): GitHubDiffPalette {
  const isLight =
    hexColorPattern.test(theme.colors.surface0) && schemeOf(theme.colors.surface0) === "light";

  if (isLight) {
    return {
      addedBg: "#e6ffec",
      addedGutterBg: "#ccffd8",
      addedWordsBg: "#abf2bc",
      addedText: "#1a7f37",
      removedBg: "#ffebe9",
      removedGutterBg: "#ffd7d5",
      removedWordsBg: "rgba(255, 129, 130, 0.4)",
      removedText: "#cf222e",
      neutralBlock: "#d0d7de",
      hunkBg: "#ddf4ff",
      hunkText: "#57606a",
      modifiedText: "#9a6700",
      renamedText: "#0969da",
      gutterBorder: "rgba(31, 35, 40, 0.12)",
    };
  }

  return {
    addedBg: "rgba(46, 160, 67, 0.15)",
    addedGutterBg: "rgba(46, 160, 67, 0.3)",
    addedWordsBg: "rgba(46, 160, 67, 0.42)",
    addedText: "#3fb950",
    removedBg: "rgba(248, 81, 73, 0.15)",
    removedGutterBg: "rgba(248, 81, 73, 0.3)",
    removedWordsBg: "rgba(248, 81, 73, 0.42)",
    removedText: "#f85149",
    neutralBlock: "#30363d",
    hunkBg: "rgba(56, 139, 253, 0.15)",
    hunkText: "#8b949e",
    modifiedText: "#d29922",
    renamedText: "#58a6ff",
    gutterBorder: "rgba(240, 246, 252, 0.12)",
  };
}

declare module "react-native" {
  interface TextStyle {
    // CSS's, which React Native Web passes on.
    tabSize?: number;
  }
}

// How many columns apart a diff's lines' tab stops are, as the settings say.
export const TabSizeContext = createContext(viewSettings.schema.parse({}).tabSize);

// Paseo's own monospace fonts.
export const monospace =
  "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";

// What a diff's selection is highlighted in, behind both its text and its lines' numbers: a faint
// tint of the theme's text colour, which reads over the lines' red and green tints in every theme,
// as the accent doesn't. Any stronger, and it lifts a dark theme's background to the grey of its
// comments, which then vanish.
export function selectionColorOf(theme: PluginTheme): string | undefined {
  return tintOf(processColor(theme.colors.foreground), 0.12);
}

function stylesOf(theme: PluginTheme, fonts: FontSizes, tabSize: number) {
  const gh = githubDiffPaletteOf(theme);

  return StyleSheet.create({
    line: { flexDirection: "row" },
    // A line's tint as removed or added, as its own background: a translucent layer under it would
    // be one more element to render for each line.
    context: {},
    removed: { backgroundColor: tintOf(processColor(theme.colors.statusDanger), 0.15) },
    added: { backgroundColor: tintOf(processColor(theme.colors.statusSuccess), 0.15) },
    // GitHub Primer-matched diff colors (two-tone gutter + line + intraline words + +/- sign).
    githubContext: {},
    githubRemoved: { backgroundColor: gh.removedBg },
    githubAdded: { backgroundColor: gh.addedBg },
    githubContextWords: {},
    githubRemovedWords: { backgroundColor: gh.removedWordsBg },
    githubAddedWords: { backgroundColor: gh.addedWordsBg },
    githubContextNumber: {
      width: fonts.number,
      paddingRight: 8,
      textAlign: "right",
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: theme.colors.foregroundMuted,
    },
    githubRemovedNumber: {
      width: fonts.number,
      paddingRight: 8,
      textAlign: "right",
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: gh.removedText,
      backgroundColor: gh.removedGutterBg,
    },
    githubAddedNumber: {
      width: fonts.number,
      paddingRight: 8,
      textAlign: "right",
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: gh.addedText,
      backgroundColor: gh.addedGutterBg,
    },
    githubNumberEnd: {
      borderRightWidth: 1,
      borderRightColor: gh.gutterBorder,
    },
    githubSign: {
      width: 18,
      textAlign: "center",
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      fontWeight: "600",
    },
    githubContextSign: { color: "transparent" },
    githubRemovedSign: { color: gh.removedText },
    githubAddedSign: { color: gh.addedText },
    githubText: {
      flex: 1,
      paddingLeft: 4,
      paddingRight: textPadding,
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: theme.colors.foreground,
      tabSize,
    },
    // Over the tint, a removed or added line's changed words.
    contextWords: {},
    removedWords: { backgroundColor: tintOf(processColor(theme.colors.statusDanger), 0.3) },
    addedWords: { backgroundColor: tintOf(processColor(theme.colors.statusSuccess), 0.3) },
    // Over that, the spaces and tabs an added line ends with, in red, as Magit and git mark them.
    trailingWhitespace: { backgroundColor: theme.colors.statusDanger },
    // Over all of those, what the find bar found, in the theme's warning colour, and the current
    // match more strongly, and outlined, which takes no room from the text around it.
    found: { backgroundColor: tintOf(processColor(theme.colors.statusWarning), 0.3) },
    currentFound: {
      backgroundColor: tintOf(processColor(theme.colors.statusWarning), 0.5),
      outlineWidth: 1,
      outlineStyle: "solid",
      outlineColor: theme.colors.statusWarning,
    },
    number: {
      width: fonts.number,
      paddingRight: 8,
      textAlign: "right",
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: theme.colors.foregroundMuted,
    },
    selected: { color: theme.colors.foreground, backgroundColor: selectionColorOf(theme) },
    text: {
      flex: 1,
      paddingHorizontal: textPadding,
      fontFamily: monospace,
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: theme.colors.foreground,
      tabSize,
    },
    noNewline: {
      fontSize: fonts.code,
      lineHeight: fonts.codeLine,
      color: theme.colors.foregroundMuted,
    },
    // Each side of a side-by-side row, with a line between them.
    half: { flex: 1, minWidth: 0 },
    old: {},
    new: { borderLeftWidth: 1, borderColor: theme.colors.border },
    // Where a side has no line level with the other's.
    filler: { flex: 1, backgroundColor: theme.colors.surface1 },
    // What starts a comment on the line the pointer is over, at the start of its numbers, where they
    // leave room, and clear of its text, which a selection starts in. Like the numbers, it's no part
    // of the text a selection of lines has. As tall as the line, and no taller: the block of lines
    // it's in clips what's past its edges.
    comment: {
      position: "absolute",
      userSelect: "none",
      top: 0,
      left: 2,
      width: fonts.codeLine,
      height: fonts.codeLine,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 1,
      borderRadius: 4,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    // Its icon's colour, brighter while the pointer is over it.
    commentIcon: { color: theme.colors.foregroundMuted },
    commentHovered: { color: theme.colors.foreground },
  });
}

export type Styles = ReturnType<typeof stylesOf>;

// The styles of a diff's lines, inline or side by side.
export function useStyles(theme: PluginTheme): Styles {
  const fonts = useContext(FontSizesContext);
  const tabSize = useContext(TabSizeContext);

  return useMemo(() => stylesOf(theme, fonts, tabSize), [theme, fonts, tabSize]);
}
