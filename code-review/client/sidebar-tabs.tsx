import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactElement, RefObject } from "react";
import { useContext, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { FontSizesContext } from "./fonts";
import { Hoverable, TintLayer } from "./hoverable";
import { restMark } from "./key-events";
import { chordOf } from "./keymap";
import { tabDot, tabLabel, tabNames, tabTip } from "./selecting";
import { ShortcutTip } from "./shortcut-tip";
import { nameTip, shortcutText } from "./shortcuts";
import type { SidebarButton } from "./sidebar-look";
import type { SidebarTab } from "./tab-state";
import { onMac } from "./web";

function useStyles(theme: PluginTheme) {
  const fonts = useContext(FontSizesContext);

  return useMemo(
    () =>
      StyleSheet.create({
        // As tall as a file's bar in the diff beside it, and filled as it is. Over what follows it,
        // so the tabs' keys show over that.
        bar: {
          zIndex: 1,
          flexDirection: "row",
          minHeight: fonts.button + 12,
          backgroundColor: theme.colors.surface2,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        },
        tabs: { flexShrink: 1, minWidth: 0, flexDirection: "row" },
        // Its button with room either side as wide as above and below it, and a line after it, as
        // each tab has.
        cell: {
          justifyContent: "center",
          paddingHorizontal: 6,
          borderRightWidth: 1,
          borderRightColor: theme.colors.border,
        },
        // While the sidebar is hidden, the bar at the diff's top shows through its own, whose lines
        // still take their room, so that the button stays where it was.
        overDiff: {
          backgroundColor: "transparent",
          borderBottomColor: "transparent",
          borderRightColor: "transparent",
        },
        // Rounded as its face is, for its focus ring.
        button: { borderRadius: 6 },
        face: {
          width: fonts.button,
          height: fonts.button,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 6,
          overflow: "hidden",
        },
        // Over the line under the bar, so the one that shows has none under it.
        tab: {
          flexShrink: 1,
          minWidth: 0,
          marginBottom: -1,
          borderRightWidth: 1,
          borderRightColor: theme.colors.border,
        },
        tabFace: {
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 12,
        },
        // As what it lists is.
        shown: { backgroundColor: theme.colors.surface0 },
        name: { fontSize: fonts.text, fontWeight: "600", color: theme.colors.foregroundMuted },
        shownName: { color: theme.colors.foreground },
        dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.accent },
        // From the tab's left edge, as the tabs are at the sidebar's left, which would cut off a
        // tip that showed from the tab's right.
        tip: { left: 0, right: "auto" },
      }),
    [theme, fonts],
  );
}

type Styles = ReturnType<typeof useStyles>;

interface TabNameProps {
  name: string;
  shown: boolean;
  dot: boolean;
  styles: Styles;
}

// A tab's name, brighter while it shows, and the dot after it, while it has one.
function TabName({ name, shown, dot, styles }: TabNameProps): ReactElement {
  return (
    <>
      <Text selectable={false} numberOfLines={1} style={[styles.name, shown && styles.shownName]}>
        {name}
      </Text>
      {dot ? <View style={styles.dot} /> : null}
    </>
  );
}

interface TabProps {
  tab: SidebarTab;
  // What moves focus to it, while it shows.
  tabRef: RefObject<View | null> | undefined;
  shown: boolean;
  // Whether a dot follows its name.
  dot: boolean;
  onShow: () => void;
  styles: Styles;
  theme: PluginTheme;
}

// One of the tabs, named, which shows what it lists, and unless it shows, tinted while the pointer
// is over it, with the key that shows it, and what its dot tells, once the pointer rests on it.
function Tab({ tab, tabRef, shown, dot, onShow, styles, theme }: TabProps): ReactElement {
  return (
    <Hoverable
      ref={tabRef}
      dataSet={restMark}
      accessibilityRole="tab"
      accessibilityLabel={tabLabel(tab, dot)}
      aria-selected={shown}
      style={[styles.tab, shown && styles.shown]}
      onPress={onShow}
    >
      {({ hovered, pressed }) => (
        <View style={styles.tabFace}>
          {shown ? null : (
            <TintLayer color={theme.colors.foreground} hovered={hovered} pressed={pressed} />
          )}
          <TabName name={tabNames[tab]} shown={shown} dot={dot} styles={styles} />
          <ShortcutTip
            shortcut={tabTip(shortcutText(chordOf("panel", tab, onMac()), onMac()), dot, shown)}
            resting={hovered && !pressed}
            style={styles.tip}
            theme={theme}
          />
        </View>
      )}
    </Hoverable>
  );
}

interface ToggleProps {
  // Its name, and its icon, which say what it does.
  button: SidebarButton;
  // What moves focus to it.
  buttonRef: RefObject<View | null>;
  onToggle: () => void;
  styles: Styles;
  theme: PluginTheme;
}

// The button that hides the sidebar, or shows it again: an icon that brightens while the pointer is
// over it, with its name and its key under it once the pointer rests on it, from its left edge, as
// the tabs' keys are, since a name above it would be cut off at the panel's top. Focus on it, as
// after a click, is on nothing keys act on.
function Toggle({ button, buttonRef, onToggle, styles, theme }: ToggleProps): ReactElement {
  const fonts = useContext(FontSizesContext);
  const { name, icon } = button;
  const shortcut = shortcutText(chordOf("panel", "sidebar", onMac()), onMac());

  return (
    <Hoverable
      ref={buttonRef}
      dataSet={restMark}
      accessibilityRole="button"
      accessibilityLabel={name}
      style={styles.button}
      onPress={onToggle}
    >
      {({ hovered, pressed }) => {
        const color = hovered ? theme.colors.foreground : theme.colors.foregroundMuted;

        return (
          <>
            <View style={styles.face}>
              <TintLayer color={color} hovered={hovered} pressed={pressed} />
              <Icon name={icon} size={fonts.buttonIcon} color={color} />
            </View>
            <ShortcutTip
              shortcut={nameTip(name, shortcut)}
              resting={hovered && !pressed}
              style={styles.tip}
              theme={theme}
            />
          </>
        );
      }}
    </Hoverable>
  );
}

interface SidebarTabsProps {
  // Whether the sidebar is hidden, and its button over the diff.
  hidden: boolean;
  // The one that shows, while the sidebar shows and has them, and what shows the other.
  tab: SidebarTab | undefined;
  // What moves focus to the one that shows, where keys reach the panel as they do with focus
  // nowhere in it that they act on.
  shownRef: RefObject<View | null>;
  onTab: (tab: SidebarTab) => void;
  // Whether there are uncommitted changes that Files doesn't list, as while something else is
  // selected in Commits.
  unlisted: boolean;
  // The button that hides the sidebar, or shows it again, what moves focus to it, and what hides
  // the sidebar or shows it.
  button: SidebarButton;
  buttonRef: RefObject<View | null>;
  onToggle: () => void;
  theme: PluginTheme;
}

// The bar at the sidebar's top, as tall as a file's bar in the diff beside it, and filled as it is,
// with a line under it: the button that hides the sidebar, or shows it again, with a line after it,
// and while the sidebar shows and has them, its tabs, Commits and then Files, as an editor's tabs
// are, each as wide as its name, with a line after it. The one that shows is in the sidebar's own
// background, with no line under it, so it's open to what it lists. While Files shows and there are
// uncommitted changes it doesn't list, Commits has a dot after its name, in the accent colour, so
// that work an agent goes on with isn't missed while what's committed is read. While the sidebar is
// hidden, the bar is the button alone, over the one at the diff's top, which shows through it.
export function SidebarTabs({
  hidden,
  tab,
  shownRef,
  onTab,
  unlisted,
  button,
  buttonRef,
  onToggle,
  theme,
}: SidebarTabsProps): ReactElement {
  const styles = useStyles(theme);
  const over = hidden ? styles.overDiff : undefined;

  return (
    <View style={[styles.bar, over]}>
      <View style={[styles.cell, over]}>
        <Toggle
          button={button}
          buttonRef={buttonRef}
          onToggle={onToggle}
          styles={styles}
          theme={theme}
        />
      </View>
      {tab === undefined ? null : (
        <View accessibilityRole="tablist" accessibilityLabel="Sidebar" style={styles.tabs}>
          {(["commits", "files"] as const).map((each) => (
            <Tab
              key={each}
              tab={each}
              tabRef={each === tab ? shownRef : undefined}
              shown={each === tab}
              dot={tabDot(each, tab, unlisted)}
              onShow={() => {
                onTab(each);
              }}
              styles={styles}
              theme={theme}
            />
          ))}
        </View>
      )}
    </View>
  );
}
