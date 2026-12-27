import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement, RefObject } from "react";
import { StyleSheet, View } from "react-native";

import type { changesRpc } from "../shared/changes";
import { contentsRpc } from "../shared/contents";
import { excludesFileRpc, ignoreRpc, patternsRpc } from "../shared/ignore";
import type { Controls } from "./actions";
import { barShown } from "./compared-model";
import type { CommitsRead, Compared } from "./compared-model";
import type { Picked } from "./comparison";
import { SidebarBar } from "./comparison-bar";
import { copy } from "./copy";
import type { CopyItem } from "./copy";
import { FileList } from "./file-list";
import type { GroupName, Open, OpenFile, OpenFiles, SectionName, SidebarGroup } from "./groups";
import { linkedMessage } from "./ignore";
import type { Place } from "./ignore";
import type { Ignoring } from "./ignore-prompt";
import { ListedCommits } from "./listed-commits";
import type { ListedPages } from "./listed-commits";
import type { KeptBase, Picking } from "./picker";
import { Queried } from "./queried";
import type { Selected, SidebarTab } from "./tab-state";

type Listed = RpcOutput<typeof changesRpc>;

// Copies what a file's menu item names of the file at the path, and says why where it copies
// nothing.
function useCopy(directory: string): (item: CopyItem, path: string) => void {
  const toast = useToast();
  const readContents = useRpc(contentsRpc);

  const run = useMutation({
    mutationFn: async ({ item, path }: { item: CopyItem; path: string }) => {
      const refused = await copy(item, directory, path, { readContents, write: copyText });

      return refused;
    },
    onSuccess: (refused) => {
      if (refused !== undefined) {
        toast.show(refused, { variant: "warning" });
      }
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  return (item, path) => {
    run.mutate({ item, path });
  };
}

// Ignores untracked files with the rules their menus add, and then shows the changes as they are,
// and says why where it can't.
function useIgnoring(directory: string, refresh: () => Promise<void>): Ignoring {
  const toast = useToast();
  const readExcludesFile = useRpc(excludesFileRpc);
  const readPatterns = useRpc(patternsRpc);
  const ignore = useRpc(ignoreRpc);

  const run = useMutation({
    mutationFn: async ({ place, rule }: { place: Place; rule: string }) => {
      const ignored = await ignore({ directory, place, rule });

      await refresh();

      return ignored;
    },
    onSuccess: (ignored) => {
      if (ignored.status === "linked") {
        toast.show(linkedMessage(ignored.link), { variant: "warning" });
      }
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  return {
    excludesFile: {
      queryKey: [directory, "excludes file"],
      queryFn: async () => {
        const { path } = await readExcludesFile({ directory });

        return path;
      },
    },
    patterns: (path) => (inDirectory) => ({
      queryKey: [directory, "ignore patterns", path, inDirectory],
      queryFn: async () => {
        const patterns = await readPatterns({ directory, path, inDirectory });

        return patterns;
      },
    }),
    onIgnore: (place, rule) => {
      run.mutate({ place, rule });
    },
  };
}

interface SidebarListProps extends ListedPages {
  directory: string;
  changes: UseQueryResult<Listed>;
  // What the tab compares, as read, once it is, and its commits, as read.
  compared: Compared | undefined;
  commits: CommitsRead | undefined;
  // The groups of files, as filtered, and which of the sidebar's tabs shows, while it has them, and
  // what moves focus to it.
  groups: SidebarGroup[];
  tab: SidebarTab | undefined;
  tabRef: RefObject<View | null>;
  // How many files the uncommitted changes change, while Commits has their row.
  uncommitted: number | undefined;
  // How many files changed since the last review, while Commits has the row of those changes.
  sinceReview: number | undefined;
  selected: Selected | undefined;
  onSelect: (selected: Selected) => void;
  open: Open | undefined;
  onOpen: (open: OpenFile | OpenFiles | { group: GroupName }) => void;
  filter: string;
  onFilter: (filter: string) => void;
  collapsed: readonly SectionName[];
  onToggle: (group: SectionName) => void;
  // What the tab picked of the base and the head, and which of them is being picked, if either is,
  // with what hears either change.
  picked: Picked;
  onPick: (picked: Picked) => void;
  // Has the workspace keep a base for the branch checked out, or forget the one it keeps.
  onKeep: (kept: KeptBase) => void;
  picking: Picking | undefined;
  onPicking: (picking?: Picking) => void;
  // How many review comments are pending on each file's diff, by its key.
  pending: ReadonlyMap<string, number>;
  controls: Controls;
  // Shows the changes as they are now, as once a file's ignored.
  refresh: () => Promise<void>;
  // How wide the panel it's in is.
  panelWidth: number;
  theme: PluginTheme;
}

const styles = StyleSheet.create({ list: { flex: 1 } });

// What the sidebar lists under its bar, once the changes are listed: what the tab that shows lists,
// or without tabs, what Files does.
export function SidebarList({
  directory,
  changes,
  compared,
  commits,
  collapsed,
  pages,
  onPagesAsked,
  picking,
  onPicking,
  picked,
  onPick,
  onKeep,
  panelWidth,
  onOpen,
  refresh,
  theme,
  ...list
}: SidebarListProps): ReactElement {
  const onCopy = useCopy(directory);
  const ignoring = useIgnoring(directory, refresh);

  return (
    <View style={styles.list}>
      <ListedCommits
        directory={directory}
        compared={compared}
        collapsed={collapsed}
        pages={pages}
        onPagesAsked={onPagesAsked}
      >
        {(sections) => (
          <Queried query={changes} theme={theme}>
            {(data) => (
              <FileList
                {...list}
                bar={
                  <SidebarBar
                    shown={barShown(commits)}
                    directory={directory}
                    picking={picking}
                    onPicking={onPicking}
                    picked={picked}
                    onPick={onPick}
                    onKeep={onKeep}
                    panelWidth={panelWidth}
                    theme={theme}
                  />
                }
                sections={sections}
                repositories={data.repositories}
                onOpen={onOpen}
                onOpenGroup={(group) => {
                  onOpen({ group });
                }}
                collapsed={collapsed}
                onCopy={onCopy}
                ignoring={ignoring}
                theme={theme}
              />
            )}
          </Queried>
        )}
      </ListedCommits>
    </View>
  );
}
