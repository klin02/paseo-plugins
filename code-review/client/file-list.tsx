import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement, ReactNode, RefObject } from "react";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { StyleSheet, View } from "react-native";

import type { Controls } from "./actions";
import { commitKey } from "./commit-keys";
import type { ListedSection } from "./commit-lists";
import { rangeTo } from "./commit-range";
import { CommitSections } from "./commit-section";
import type { CommitStops } from "./commit-section";
import type { CopyItem } from "./copy";
import { FilesPane, RowMenus } from "./files-pane";
import type { RowMenu, RulePrompt } from "./files-pane";
import { KeyboardFocusContext } from "./focus";
import { selectedTo } from "./groups";
import type {
  GroupName,
  Open,
  OpenFile,
  OpenFiles,
  Repositories,
  SectionName,
  SidebarGroup,
} from "./groups";
import type { Ignoring } from "./ignore-prompt";
import { useKeyUp } from "./keyboard";
import { MarksContext } from "./marks";
import type { Point } from "./menu";
import { passing } from "./passing";
import type { Passing } from "./passing";
import { filterKey, headingKey, listed, rowKey, settledStop } from "./sidebar-keys";
import type { SidebarList } from "./sidebar-keys";
import type { StopHandlers } from "./sidebar-rows";
import { commitStops, fileStops, indexOfStop, listedCommits } from "./sidebar-stops";
import { landingIn } from "./tab-focus";
import type { Landing } from "./tab-focus";
import type { Selected, SidebarTab } from "./tab-state";
import { nothingFocused, useLatest } from "./web";

const styles = StyleSheet.create({
  fileList: { flex: 1 },
});

// Where focus lands in the sidebar's tab that shows, as last worked out.
type LandingRef = RefObject<Landing>;

interface FileListProps {
  // The bar that names what's compared, which Commits has under the tabs, and the sidebar under its
  // button while it has no tabs.
  bar: ReactNode;
  groups: SidebarGroup[];
  // Which of the tabs shows, while the sidebar has them, and what moves focus to it.
  tab: SidebarTab | undefined;
  tabRef: RefObject<View | null>;
  // How many files the uncommitted changes change, while Commits has their row: while the head is
  // the worktree.
  uncommitted: number | undefined;
  // How many files changed since the last review, while Commits has the row of those changes.
  sinceReview: number | undefined;
  // The groups of commits, each with the commits it lists.
  sections: readonly ListedSection[];
  // What's selected in Commits, once the tab has started with something, and what selects
  // something else there, and opens what it shows.
  selected: Selected | undefined;
  onSelect: (selected: Selected) => void;
  // Each of the worktree's groups' files that are submodules, or repositories inside the worktree.
  repositories: Repositories;
  open: Open | undefined;
  onOpen: (open: OpenFile | OpenFiles) => void;
  onOpenGroup: (group: GroupName) => void;
  // What the groups' files are filtered by.
  filter: string;
  onFilter: (filter: string) => void;
  // The groups whose files are hidden, and what collapses a group, or expands it if it's collapsed.
  collapsed: readonly SectionName[];
  onToggle: (group: SectionName) => void;
  controls: Controls;
  // Copies what a file's menu item names of the file at the path.
  onCopy: (item: CopyItem, path: string) => void;
  ignoring: Ignoring;
  // How many review comments are pending on each file's diff, by its key.
  pending: ReadonlyMap<string, number>;
  theme: PluginTheme;
}

type ListState = SidebarList &
  Pick<FileListProps, "collapsed"> & {
    onMenu: (file: OpenFile, point: Point) => void;
  };

// What the files' rows and the groups' headings hear things with, which acts on the groups and
// what's open as they are once one hears something, so it stays the same as they change, and a row
// renders again only once what it shows does. Holds the place in the sidebar of a row or heading an
// action runs from with focus in it, and once no action is running, moves focus, if nothing has
// focus, as once the row an action ran from is gone, to the row of the file the view moves on to,
// or else to the row or heading that takes its place.
function useStopHandlers(
  list: ListState,
  controls: Controls,
  landing: LandingRef,
): StopHandlers & CommitStops {
  const focus = useContext(KeyboardFocusContext);
  const latest = useLatest(list);
  const held = useRef<number>(undefined);
  const busy = useSyncExternalStore(controls.subscribe, () => controls.state().busy);

  useLayoutEffect(() => {
    const state = { busy, unfocused: nothingFocused() };

    held.current = settledStop(held.current, state, list, landing.current);
  });

  return useMemo(
    () => ({
      onPress: (file, shift) => {
        const { open, onOpen } = latest.current;

        onOpen(shift ? selectedTo(open, file, listed(latest.current, file.group)) : file);
      },
      onRowKey: (command, row, repeat) =>
        rowKey(command, row, { list: latest.current, focus, controls, repeat }),
      onHeadingKey: (command, heading, repeat) =>
        headingKey(command, heading, { list: latest.current, focus, controls, repeat }),
      onCommitKey: (command, row, repeat) =>
        commitKey(command, row, { list: latest.current, focus, controls, repeat }),
      onCommitPress: (group, hash, shift) => {
        const { selected, onSelect, sections } = latest.current;
        const commit = { group, hash };

        onSelect?.(shift ? rangeTo(selected, commit, sections) : commit);
      },
      onMenu: (file, point) => {
        latest.current.onMenu(file, point);
      },
      onHold: (stop) => {
        const index = indexOfStop(latest.current.stops, stop);

        held.current = index === -1 ? undefined : index;
      },
    }),
    [focus, latest, controls],
  );
}

// How long after keys last move focus past a file it opens: longer than a key held down takes to
// press itself again.
const settling = 200;

// What opens files, as keys move focus through the rows at once, or while one is held down, once
// keys stop moving focus past them, with the latest `onOpen`.
function usePassing(onOpen: (open: OpenFile | OpenFiles) => void): Passing {
  const latest = useLatest(onOpen);

  const passes = useMemo(
    () =>
      passing((open) => {
        latest.current(open);
      }, settling),
    [latest],
  );

  useEffect(() => passes.dispose, [passes]);

  return passes;
}

// What selects in Commits, as keys move focus through its rows at once, or while one is held down,
// once keys stop moving focus past them, with the latest `onSelect`.
function usePassingSelected(onSelect: (selected: Selected) => void): Passing<Selected, Selected> {
  const latest = useLatest(onSelect);

  const passes = useMemo(
    () =>
      passing<Selected, Selected>((selected) => {
        latest.current(selected);
      }, settling),
    [latest],
  );

  useEffect(() => passes.dispose, [passes]);

  return passes;
}

// Under the sidebar's tabs, while HEAD has a commit, what the one that shows lists. Without them,
// the bar that names what's compared, and what Files lists. Files has the changed files, in their
// groups, under the filter they're listed by. Each file and group has its actions at the end of its
// row, shown while the pointer is over it or focus is in it, and always for the open file or group,
// or the file the selection reaches. A file's row opens its file, or if shift-clicked selects the
// files from the open one to it, and opens its menu when right-clicked. Commits has the bar that
// names what's compared, the uncommitted changes' row, that of the changes since the last review,
// and the groups of commits, and what's selected there is what Files lists: a commit's row pressed
// selects the commit, or if shift-clicked the commits from the one selected to it. Keys move focus
// through the headings and rows of the tab that shows, opening each file they reach, or selecting
// the uncommitted changes or the commit of each row, or while one is held down, what they stop at,
// once it's let go, and from a row into its diff. Shift+↑/↓ selects one more file or commit or one
// fewer, and moves focus to the one the selection reaches. A place picked in an untracked file's
// menu asks for the rule ignoring it, where the menu was.
export function FileList({
  bar,
  groups,
  tab,
  tabRef,
  uncommitted,
  sinceReview,
  sections,
  selected,
  onSelect,
  repositories,
  open,
  onOpen,
  onOpenGroup,
  filter,
  onFilter,
  collapsed,
  onToggle,
  controls,
  onCopy,
  ignoring,
  pending,
  theme,
}: FileListProps): ReactElement {
  const [menu, setMenu] = useState<RowMenu>();
  const [prompt, setPrompt] = useState<RulePrompt>();
  const focus = useContext(KeyboardFocusContext);
  const { toggle } = useContext(MarksContext);
  const id = useId();
  const passes = usePassing(onOpen);
  const selectPasses = usePassingSelected(onSelect);
  const showsCommits = tab === "commits";
  const hasUncommitted = uncommitted !== undefined;
  const hasSinceReview = sinceReview !== undefined;

  const commits = useMemo(() => listedCommits(sections), [sections]);

  const list: ListState = {
    groups,
    open,
    onOpen: passes.open,
    onPass: passes.pass,
    selected,
    onSelect: selectPasses.open,
    onPassSelected: selectPasses.pass,
    onReviewed: toggle,
    collapsed,
    sections,
    stops: useMemo(
      () =>
        showsCommits
          ? commitStops(
              { uncommitted: hasUncommitted, sinceReview: hasSinceReview },
              commits,
              collapsed,
            )
          : fileStops(groups, collapsed),
      [showsCommits, hasUncommitted, hasSinceReview, commits, groups, collapsed],
    ),
    onMenu: (file, point) => {
      setMenu({ file, point });
    },
  };

  const landing = useRef<Landing>(focus);

  useLayoutEffect(() => {
    landing.current = landingIn(tab, focus, () => {
      tabRef.current?.focus();
    });
  }, [tab, focus, tabRef]);

  const stops = useStopHandlers(list, controls, landing);

  useKeyUp(id, () => {
    passes.flush();
    selectPasses.flush();
  });

  return (
    <View nativeID={id} style={styles.fileList}>
      {tab === "files" ? null : bar}
      {showsCommits ? (
        <CommitSections
          uncommitted={uncommitted}
          sinceReview={sinceReview}
          sections={sections}
          selected={selected}
          onSelect={selectPasses.open}
          collapsed={collapsed}
          onToggle={onToggle}
          stops={stops}
          controls={controls}
          theme={theme}
        />
      ) : (
        <FilesPane
          groups={groups}
          repositories={repositories}
          open={open}
          onOpenGroup={onOpenGroup}
          filter={filter}
          onFilter={onFilter}
          onFilterKey={(command) => filterKey(command, { filter, onFilter }, list, focus)}
          collapsed={collapsed}
          onToggle={onToggle}
          stops={stops}
          pending={pending}
          controls={controls}
          theme={theme}
        />
      )}
      <RowMenus
        menu={menu}
        onCloseMenu={() => {
          setMenu(undefined);
        }}
        prompt={prompt}
        onPrompt={setPrompt}
        onClosePrompt={() => {
          setPrompt(undefined);
        }}
        onCopy={onCopy}
        ignoring={ignoring}
        theme={theme}
      />
    </View>
  );
}
