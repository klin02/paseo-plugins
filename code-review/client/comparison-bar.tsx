import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement, RefObject } from "react";
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ViewStyle } from "react-native";

import { BranchPicker } from "./branch-picker";
import type { BarShown } from "./compared-model";
import { barNames, swapped } from "./comparison";
import type { Comparison, Picked } from "./comparison";
import { useStartEllipsis } from "./ellipsis";
import { FetchedTip } from "./fetched-tip";
import { FontSizesContext } from "./fonts";
import { Hoverable, TintLayer } from "./hoverable";
import { IconButton } from "./icon-button";
import { restMark } from "./key-events";
import { menuPosition } from "./menu";
import { compareKeyText, pickedWith, pickerLabels } from "./picker";
import type { KeptBase, Picking } from "./picker";
import { Popup } from "./popup";
import { Failed } from "./queried";
import { nameTip } from "./shortcuts";
import { onMac, pointUnder } from "./web";

function useStyles(theme: PluginTheme) {
  const fonts = useContext(FontSizesContext);

  return useMemo(
    () =>
      StyleSheet.create({
        // As tall as the tabs' bar over it, with a line under it, as that has, which parts it from
        // what's listed under it, over which its names' tips show. The names' text starts where the
        // rows' does.
        band: {
          zIndex: 1,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        },
        bar: { gap: 2 },
        names: { flexDirection: "row", alignItems: "center", gap: 4 },
        // Half the bar's room, and what the other leaves of its half. The bar positions its tip,
        // rather than the name, so that the tip can be as wide as the bar.
        name: {
          position: "static",
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 0,
          minWidth: 0,
          borderRadius: 6,
        },
        // From the bar's left edge, where the base is, rather than from its right.
        baseTip: { left: 0, right: "auto" },
        face: {
          minHeight: fonts.button,
          justifyContent: "center",
          paddingHorizontal: 6,
          borderRadius: 6,
          overflow: "hidden",
        },
        text: { fontSize: fonts.text, fontWeight: "600", color: theme.colors.foreground },
        note: { paddingHorizontal: 6, fontSize: fonts.small, color: theme.colors.foregroundMuted },
      }),
    [theme, fonts],
  );
}

type Styles = ReturnType<typeof useStyles>;

interface NameProps {
  // What moves focus to it.
  buttonRef: RefObject<View | null>;
  // Which of the two it names, as "Base".
  label: string;
  name: string;
  directory: string;
  // What's compared, for the base's name, whose tip says more of it.
  comparison?: Comparison;
  // Where its tip shows from, where that's elsewhere than the bar's right edge.
  tipStyle?: ViewStyle;
  // How the key that opens its picker is written.
  shortcut: string | undefined;
  onPress: () => void;
  styles: Styles;
  theme: PluginTheme;
}

// One of the two names, which opens its picker. One too long for its room is cut short at its
// start, as it's their ends that tell branches apart, and shows whole once the pointer rests on it,
// the base's with what its tip says of it. With focus on it, as once its picker closes, the arrows
// move focus to what's open, as they do with focus nowhere keys act on.
function Name({
  buttonRef,
  label,
  name,
  directory,
  comparison,
  tipStyle,
  shortcut,
  onPress,
  styles,
  theme,
}: NameProps): ReactElement {
  const id = useId();
  const text = useId();

  useStartEllipsis(text, id);

  return (
    <Hoverable
      ref={buttonRef}
      nativeID={id}
      dataSet={restMark}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${name}`}
      style={styles.name}
      onPress={onPress}
    >
      {({ hovered, pressed }) => (
        <>
          <View style={styles.face}>
            <TintLayer color={theme.colors.foreground} hovered={hovered} pressed={pressed} filled />
            <Text nativeID={text} selectable={false} numberOfLines={1} style={styles.text}>
              {/* Read left to right, though it's cut short at its start. */}
              {`‎${name}`}
            </Text>
          </View>
          <FetchedTip
            directory={directory}
            text={nameTip(name, shortcut)}
            comparison={comparison}
            resting={hovered && !pressed}
            style={tipStyle}
            theme={theme}
          />
        </>
      )}
    </Hoverable>
  );
}

interface SwapProps {
  // What's picked once the two are swapped, if there's a base to swap with.
  swap: Picked | undefined;
  onPick: (picked: Picked) => void;
  theme: PluginTheme;
}

// The button between the two names, which swaps them, while there's a base to swap with.
function Swap({ swap, onPick, theme }: SwapProps): ReactElement | null {
  return swap === undefined ? null : (
    <IconButton
      label="Swap base and head"
      name="Swap base and head"
      icon="ArrowLeftRight"
      shortcut={compareKeyText("swap", onMac())}
      dataSet={restMark}
      onPress={() => {
        onPick(swap);
      }}
      theme={theme}
    />
  );
}

interface PickingProps {
  directory: string;
  comparison: Comparison;
  // Which of the two is being picked, if either is, and what hears a picker open or close.
  picking: Picking | undefined;
  onPicking: (picking?: Picking) => void;
  // What the tab picked of the two, and what hears it pick another.
  picked: Picked;
  onPick: (picked: Picked) => void;
  // Has the workspace keep a base for the branch checked out, or forget the one it keeps.
  onKeep: (kept: KeptBase) => void;
  // How wide the panel is, which a picker is no wider than.
  panelWidth: number;
  theme: PluginTheme;
}

interface PickerPopupProps extends PickingProps {
  // The id of the bar it opens under.
  bar: string;
}

// The picker of one of the two, while it's being picked, under the bar, over the file list and the
// diff, as wide as its longest row, up to the panel's width.
function PickerPopup({
  bar,
  directory,
  comparison,
  picking,
  onPicking,
  picked,
  onPick,
  onKeep,
  panelWidth,
  theme,
}: PickerPopupProps): ReactElement | null {
  return picking === undefined ? null : (
    <Popup
      role="dialog"
      label={pickerLabels[picking]}
      point={pointUnder(bar)}
      place={menuPosition}
      maxWidth={panelWidth}
      onClose={() => {
        onPicking();
      }}
      theme={theme}
    >
      <BranchPicker
        directory={directory}
        picking={picking}
        comparison={comparison}
        onPick={(pick) => {
          onPicking();
          onPick(pickedWith(picked, picking, pick));
        }}
        onKeep={(kept) => {
          onPicking();
          onKeep(kept);
        }}
        theme={theme}
      />
    </Popup>
  );
}

// Once the picker of one of the two closes, moves focus back to that one's name, so that keys still
// reach the panel.
function useFocusOnClose(
  picking: Picking | undefined,
  base: RefObject<View | null>,
  head: RefObject<View | null>,
): void {
  useEffect(() => {
    const name = picking === "head" ? head : base;

    if (picking === undefined) {
      return () => {};
    }

    return () => {
      setTimeout(() => {
        name.current?.focus();
      }, 0);
    };
  }, [picking, base, head]);
}

interface TwoNamesProps extends PickingProps {
  base: string;
  head: string;
  unrelated: boolean;
  styles: Styles;
}

// The two names, the base and then the head, as git writes a range. Each opens its picker, and the
// button between them swaps the two. After them, that the two have no common history, where they
// haven't. A picker opens once the bar is on the page to open it under, as it isn't yet where a key
// opens one while Files shows.
function TwoNames({ base, head, unrelated, styles, ...picking }: TwoNamesProps): ReactElement {
  const id = useId();
  const { directory, comparison, onPicking, onPick, theme } = picking;
  const baseRef = useRef<View>(null);
  const headRef = useRef<View>(null);
  const [onPage, setOnPage] = useState(false);

  useFocusOnClose(picking.picking, baseRef, headRef);

  return (
    <View style={styles.band}>
      <View
        nativeID={id}
        role="group"
        accessibilityLabel={`${base}...${head}`}
        style={styles.bar}
        onLayout={() => {
          setOnPage(true);
        }}
      >
        <View style={styles.names}>
          <Name
            buttonRef={baseRef}
            label="Base"
            name={base}
            directory={directory}
            comparison={comparison}
            tipStyle={styles.baseTip}
            shortcut={compareKeyText("base", onMac())}
            onPress={() => {
              onPicking("base");
            }}
            styles={styles}
            theme={theme}
          />
          <Swap swap={swapped(comparison)} onPick={onPick} theme={theme} />
          <Name
            buttonRef={headRef}
            label="Head"
            name={head}
            directory={directory}
            shortcut={compareKeyText("head", onMac())}
            onPress={() => {
              onPicking("head");
            }}
            styles={styles}
            theme={theme}
          />
        </View>
        {unrelated ? <Text style={styles.note}>No common history</Text> : null}
        {onPage ? <PickerPopup bar={id} {...picking} /> : null}
      </View>
    </View>
  );
}

// The bar that names what the panel compares, which Commits has under the sidebar's tabs. While
// there's nothing to compare, as while HEAD has no commit, the sidebar has no tabs, and has it at
// its top, naming the branch alone.
function ComparisonBar(picking: PickingProps): ReactElement {
  const styles = useStyles(picking.theme);
  const { base, head, unrelated } = barNames(picking.comparison);

  return base === undefined ? (
    <View style={styles.band}>
      <View role="group" accessibilityLabel={head} style={styles.bar}>
        <View style={styles.face}>
          <Text numberOfLines={1} style={styles.text}>
            {head}
          </Text>
        </View>
      </View>
    </View>
  ) : (
    <TwoNames base={base} head={head} unrelated={unrelated} styles={styles} {...picking} />
  );
}

interface SidebarBarProps extends Omit<PickingProps, "comparison"> {
  // What Commits has above its rows, and the sidebar above its filter while it has no tabs.
  shown: BarShown;
}

// What Commits has above its rows, and the sidebar above its filter while it has no tabs: the bar
// that names what's compared, or why the comparison can't be read, which leaves the worktree's
// groups, and nothing until it's read.
export function SidebarBar({ shown, ...picking }: SidebarBarProps): ReactElement | null {
  if (shown.kind === "bar") {
    return <ComparisonBar comparison={shown.comparison} {...picking} />;
  }

  return shown.kind === "failed" ? <Failed message={shown.message} theme={picking.theme} /> : null;
}
