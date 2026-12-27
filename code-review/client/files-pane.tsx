import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { StyleSheet } from "react-native";

import type { Controls } from "./actions";
import type { CopyItem } from "./copy";
import { FileMenu } from "./file-menu";
import { FilterInput } from "./filter-input";
import { GroupSection } from "./group-section";
import type { GroupName, Open, OpenFile, Repositories, SectionName, SidebarGroup } from "./groups";
import type { IgnorePlace } from "./ignore";
import { IgnorePrompt } from "./ignore-prompt";
import type { Ignoring } from "./ignore-prompt";
import { restingView } from "./keyboard";
import type { CommandIn } from "./keymap";
import type { Point } from "./menu";
import type { StopHandlers } from "./sidebar-rows";

const styles = StyleSheet.create({
  // All the room under the filter.
  files: { flex: 1 },
  list: { paddingVertical: 8 },
});

interface FilesPaneProps {
  groups: SidebarGroup[];
  // Each of the worktree's groups' files that are submodules, or repositories inside the worktree.
  repositories: Repositories;
  open: Open | undefined;
  onOpenGroup: (group: GroupName) => void;
  // What the groups' files are filtered by, and what hears keys in the filter.
  filter: string;
  onFilter: (filter: string) => void;
  onFilterKey: (command: CommandIn<"filter">) => boolean;
  // The groups whose files are hidden, and what collapses a group, or expands it if it's collapsed.
  collapsed: readonly SectionName[];
  onToggle: (group: SectionName) => void;
  // What the groups' headings and their files' rows hear things with.
  stops: StopHandlers;
  // How many review comments are pending on each file's diff, by its key.
  pending: ReadonlyMap<string, number>;
  controls: Controls;
  theme: PluginTheme;
}

// What Files lists: the filter, and under it the groups of files, which scroll on their own.
export function FilesPane({
  groups,
  repositories,
  open,
  onOpenGroup,
  filter,
  onFilter,
  onFilterKey,
  collapsed,
  onToggle,
  stops,
  pending,
  controls,
  theme,
}: FilesPaneProps): ReactElement {
  return (
    <>
      <FilterInput filter={filter} onFilter={onFilter} onKey={onFilterKey} theme={theme} />
      <ScrollView {...restingView} style={styles.files} contentContainerStyle={styles.list}>
        {groups.map((group) => (
          <GroupSection
            key={group.name}
            group={group}
            repositories={group.name === "committed" ? [] : repositories[group.name]}
            open={open}
            onOpenGroup={() => {
              onOpenGroup(group.name);
            }}
            expanded={!collapsed.includes(group.name)}
            onToggle={() => {
              onToggle(group.name);
            }}
            stops={stops}
            pending={pending}
            controls={controls}
            theme={theme}
          />
        ))}
      </ScrollView>
    </>
  );
}

// A file's menu, where it opened.
export interface RowMenu {
  file: OpenFile;
  point: Point;
}

// The rule ignoring an untracked file asked for, at a place picked in its menu, where the menu was.
export interface RulePrompt {
  path: string;
  place: IgnorePlace;
  point: Point;
}

interface RowMenusProps {
  // The menu open, if one is, and what closes it.
  menu: RowMenu | undefined;
  onCloseMenu: () => void;
  // The rule asked for, if one is, what asks for one, and what stops asking.
  prompt: RulePrompt | undefined;
  onPrompt: (prompt: RulePrompt) => void;
  onClosePrompt: () => void;
  // Copies what a file's menu item names of the file at the path.
  onCopy: (item: CopyItem, path: string) => void;
  ignoring: Ignoring;
  theme: PluginTheme;
}

// A file's menu, while it's open, and the rule ignoring an untracked file, while it's asked for.
export function RowMenus({
  menu,
  onCloseMenu,
  prompt,
  onPrompt,
  onClosePrompt,
  onCopy,
  ignoring,
  theme,
}: RowMenusProps): ReactElement {
  return (
    <>
      {menu === undefined ? null : (
        <FileMenu
          file={menu.file}
          point={menu.point}
          onCopy={(item) => {
            onCopy(item, menu.file.path);
          }}
          ignoring={ignoring}
          onIgnore={(place) => {
            onPrompt({ path: menu.file.path, place, point: menu.point });
          }}
          onClose={onCloseMenu}
          theme={theme}
        />
      )}
      {prompt === undefined ? null : (
        <IgnorePrompt
          path={prompt.path}
          place={prompt.place}
          point={prompt.point}
          ignoring={ignoring}
          onClose={onClosePrompt}
          theme={theme}
        />
      )}
    </>
  );
}
