import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement, RefObject } from "react";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";

import type { changesRpc } from "../shared/changes";
import type { Controls } from "./actions";
import { groupsOf, sinceReviewListed, tabShown, uncommittedListed } from "./compared-model";
import type { CommitsRead, Compared } from "./compared-model";
import type { Picked } from "./comparison";
import { KeyboardFocusContext } from "./focus";
import { listedBy } from "./groups";
import type { Open, OpenFile, SectionName, SidebarGroup } from "./groups";
import type { ListedPages } from "./listed-commits";
import { toOpenFile } from "./panel-keys";
import type { KeptBase, Picking } from "./picker";
import { fileListWidth, fittedWidth } from "./resize";
import { uncommittedUnlisted } from "./selecting";
import { Separator } from "./separator";
import { SidebarList } from "./sidebar-list";
import { sidebarLook } from "./sidebar-look";
import { selectedStop } from "./sidebar-stops";
import { SidebarTabs } from "./sidebar-tabs";
import { landingIn } from "./tab-focus";
import type { Selected, SidebarTab } from "./tab-state";
import { fittingWidth, useLatest } from "./web";

type Listed = RpcOutput<typeof changesRpc>;

// What the sidebar shows, which the panel keeps in its tab.
export interface SidebarState extends ListedPages {
  open: Open | undefined;
  onOpen: (open: Open) => void;
  // What the files are filtered by.
  filter: string;
  onFilter: (filter: string) => void;
  // The groups whose files are hidden, and what collapses a group, or expands it if it's collapsed.
  collapsed: readonly SectionName[];
  onToggle: (group: SectionName) => void;
  // The file list's width as it was last let go of, and what hears it each time it's let go.
  width: number;
  onWidth: (width: number) => void;
  // What's selected in Commits, once what's compared is read, or the tab has started with
  // something, and what selects something else there, and opens what it shows.
  selected: Selected | undefined;
  onSelect: (selected: Selected) => void;
  // Selects what lists the file in Commits, the uncommitted changes, or for a committed file,
  // COMMITS's heading, and opens the file.
  onShowFile: (file: OpenFile) => void;
  // Which of the sidebar's tabs shows, while it has them, and what shows the other.
  sidebarTab: SidebarTab;
  onSidebarTab: (tab: SidebarTab) => void;
  // Whether the sidebar is hidden, but for the button that shows it, and what hides it or shows it.
  sidebarHidden: boolean;
  onSidebarHidden: (hidden: boolean) => void;
  // What the tab picked of the base and the head, and what hears it pick another.
  picked: Picked;
  onPick: (picked: Picked) => void;
  // Has the workspace keep a base for the branch checked out, or forget the one it keeps.
  onKeep: (kept: KeptBase) => void;
  // Which of the two is being picked, if either is, and what hears a picker open or close.
  picking: Picking | undefined;
  onPicking: (picking?: Picking) => void;
}

// The file list's width, from the one kept, as its separator is dragged, or fit to what the list
// with the id shows, in the sidebar's tab that shows, kept once it's let go, and no wider than the
// panel's width leaves room for.
function useFileListWidth(
  kept: number,
  onKept: (width: number) => void,
  { id, tab }: { id: string; tab: SidebarTab | undefined },
  panel: number,
) {
  const [wanted, setWanted] = useState(kept);

  function onResized(width: number): void {
    setWanted(fileListWidth(width, panel));
    onKept(fileListWidth(width, panel));
  }

  return {
    width: fileListWidth(wanted, panel),
    onResize: setWanted,
    onResized,
    onFit: () => {
      const fitting = fittingWidth(id);

      onResized(fitting === null ? wanted : fittedWidth(fitting, panel, tab));
    },
  };
}

interface SidebarProps extends SidebarState {
  directory: string;
  changes: UseQueryResult<Listed>;
  // What the tab compares, as read, once it is, and its commits, as read.
  compared: Compared | undefined;
  commits: CommitsRead | undefined;
  // How many review comments are pending on each file's diff, by its key.
  pending: ReadonlyMap<string, number>;
  controls: Controls;
  // Shows the changes as they are now, as once a file's ignored.
  refresh: () => Promise<void>;
  // How wide the panel it's in is.
  panelWidth: number;
  theme: PluginTheme;
}

// The sidebar, as keys move focus into it: what it lists, and what's open and selected in it, which
// of its tabs shows, while it has them, and what moves focus to it, and whether it's hidden, what
// moves focus to its button, and what shows it.
interface SidebarFocus {
  groups: SidebarGroup[];
  collapsed: readonly SectionName[];
  open: Open | undefined;
  onOpen: (file: OpenFile) => void;
  selected: Selected | undefined;
  tab: SidebarTab | undefined;
  tabRef: RefObject<View | null>;
  hidden: boolean;
  buttonRef: RefObject<View | null>;
  onShow: () => void;
}

// Has keys move focus into the sidebar as it shows its tab: in Files, to the open file's row or the
// open group's heading, or with nothing open, where focus lands without them, the tab itself, or
// without tabs the filter, or nowhere, and in Commits, to the row or heading of what's selected;
// and while it's hidden, to its button, or show it. Has keys in the view of a file open the file
// the sidebar lists after it or before it, whether it shows or not. Used where it's rendered, so
// that what it lists takes focus by the time its tab shows.
function useSidebarFocus({
  tab,
  tabRef,
  hidden,
  buttonRef,
  onShow,
  ...listed
}: SidebarFocus): void {
  const focus = useContext(KeyboardFocusContext);
  const latest = useLatest({ ...listed, onShow });

  useLayoutEffect(
    () =>
      focus.addSidebar({
        tab,
        hidden,
        toOpen: (orLanding) => {
          const { open, selected } = latest.current;

          const landing = landingIn(tab, focus, () => {
            tabRef.current?.focus();
          });

          if (tab !== "commits") {
            toOpenFile(open, landing, orLanding);
          } else if (selected !== undefined) {
            focus.toStop(selectedStop(selected));
          }
        },
        toButton: () => {
          buttonRef.current?.focus();
        },
        show: () => {
          latest.current.onShow();
        },
      }),
    [focus, tab, tabRef, hidden, buttonRef, latest],
  );

  useLayoutEffect(
    () =>
      focus.addListed({
        listed: (file, step) =>
          listedBy(latest.current.groups, latest.current.collapsed, file, step),
        open: (file) => {
          latest.current.onOpen(file);
        },
      }),
    [focus, latest],
  );
}

// The bar at the sidebar's top, with its button and its tabs, and under it, the changed files, once
// they're listed, beside the separator that resizes their list; or while the sidebar is hidden, only
// its button, over the diff's top left corner, and the diff has all of the panel.
export function Sidebar(props: SidebarProps): ReactElement {
  const { compared, selected, sidebarTab, onSidebarTab, sidebarHidden, onSidebarHidden } = props;
  const { open, onOpen, filter, collapsed, width: kept, onWidth, panelWidth, theme } = props;
  const fileList = useId();
  const shownTab = useRef<View>(null);
  const button = useRef<View>(null);
  const tab = tabShown(compared, sidebarTab);
  const uncommitted = uncommittedListed(compared);
  const groups = groupsOf(compared, filter, open);

  const { width, onResize, onResized, onFit } = useFileListWidth(
    kept,
    onWidth,
    { id: fileList, tab },
    panelWidth,
  );

  const look = sidebarLook(sidebarHidden, width, tab);

  useSidebarFocus({
    groups,
    collapsed,
    open,
    onOpen,
    selected,
    tab,
    tabRef: shownTab,
    hidden: sidebarHidden,
    buttonRef: button,
    onShow: () => {
      onSidebarHidden(false);
    },
  });

  return (
    <>
      <View nativeID={fileList} style={look.column}>
        <SidebarTabs
          hidden={sidebarHidden}
          tab={look.tab}
          shownRef={shownTab}
          onTab={onSidebarTab}
          unlisted={uncommittedUnlisted(uncommitted, selected)}
          button={look.button}
          buttonRef={button}
          onToggle={() => {
            onSidebarHidden(!sidebarHidden);
          }}
          theme={theme}
        />
        {look.listed ? (
          <SidebarList
            {...props}
            groups={groups}
            tab={tab}
            tabRef={shownTab}
            uncommitted={uncommitted}
            sinceReview={sinceReviewListed(compared)}
          />
        ) : null}
      </View>
      {look.listed ? (
        <Separator
          width={width}
          onResize={onResize}
          onResized={onResized}
          onFit={onFit}
          theme={theme}
        />
      ) : null}
    </>
  );
}
