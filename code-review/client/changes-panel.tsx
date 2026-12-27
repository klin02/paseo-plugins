import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import type { PluginTab } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { notifyManager, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useContext, useEffect, useId, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { changesRpc, versionRpc } from "../shared/changes";
import { committedFilesRpc } from "../shared/comparison";
import { applyFileRpc, applyGroupRpc, applyLinesRpc, applyModeRpc, diffRpc } from "../shared/diff";
import type { Controls } from "./actions";
import type { Server, Where } from "./apply";
import { BesideSidebar } from "./beside-sidebar";
import { committedFilesQuery } from "./committed-files";
import {
  branchBetween,
  committedIn,
  comparisonIn,
  listingIn,
  pendingShown,
  placeholderOf,
  reviewOpens,
  tabShown,
  tabTargets,
} from "./compared-model";
import type { Compared } from "./compared-model";
import { compareTargets } from "./comparison";
import { confirmation } from "./confirmation";
import { applyAndTell, controlsStore, runBusy } from "./controls";
import type { Layout } from "./diff-style";
import { DiffView } from "./diff-view";
import { DiffWithFind } from "./find-bar";
import { usePanelFind } from "./find-page";
import { KeyboardFocusContext, keyboardFocus } from "./focus";
import { useFocusFallback } from "./focus-fallback";
import { fileAfter } from "./groups";
import type { KeptPanelState } from "./kept-panel";
import { ListShownContext } from "./key-hints";
import { WithKeyStrip } from "./key-strip";
import { useFocusOnOpen, usePanelKeys } from "./keyboard";
import { PullReadContext } from "./pull-context";
import { askWith } from "./questions";
import { readAt, refreshOf } from "./refresh";
import { requests } from "./requests";
import { ReviewProvider } from "./review";
import { reviewKeys } from "./review-keys";
import { pendingCounts } from "./review-list";
import { ReviewedFiles } from "./reviewed-files";
import type { MarkedRead } from "./reviewed-query";
import { whileShown } from "./shown";
import { ShownDiffsContext, shownFileKey } from "./shown-diffs";
import { Sidebar } from "./sidebar";
import { clearSelection } from "./text-selection";
import { RefreshOnChanges } from "./watching";
import { useLatest } from "./web";
import { useWindowFocus } from "./window-events";
import type { ReviewState } from "./workspace-review";

type Listed = RpcOutput<typeof changesRpc>;

type Diff = RpcOutput<typeof diffRpc>;

// The paths of the branch's committed files, of what the tab compares, while comments are `pending`,
// or a pull request has threads, any of which may be on one of them, which the review opens from
// COMMITTED FILES where the uncommitted changes haven't it: none until they're listed, nor while the
// head isn't the worktree.
function useBranchFiles(
  directory: string,
  compared: Compared | undefined,
  pending: boolean,
): readonly string[] {
  const { read } = useContext(PullReadContext);
  const listFiles = useRpc(committedFilesRpc);
  const branch = branchBetween(compared);

  const files = useQuery({
    ...committedFilesQuery(directory, branch, listFiles),
    enabled: branch !== undefined && (pending || read !== undefined),
  });

  return useMemo(() => (files.data ?? []).map(({ path }) => path), [files.data]);
}

// Runs the actions the panel's buttons ask for, once confirmed where they ask for it, one at a time,
// on the diff `shownDiff` gives where they act on the one shown, as read with whitespace changes
// hidden or not. After each, the page's selection is cleared, since what it selected may be gone,
// `onApplied` hears of it, and a refused one says why. The controls stay the same, and which button
// is armed, and whether an action is running, reach only the buttons and views they change, so the
// bars rendered with them aren't rendered again as a button is armed, an action starts or ends, or
// the panel renders.
function useControls(
  where: Where,
  shownDiff: Server["shownDiff"],
  onApplied: () => Promise<void>,
): Controls {
  const toast = useToast();
  const store = useMemo(() => controlsStore(), []);

  const confirm = useMemo(
    () =>
      confirmation((armed) => {
        store.update({ armed });
      }),
    [store],
  );

  const server: Server = {
    shownDiff,
    applyFile: useRpc(applyFileRpc),
    applyLines: useRpc(applyLinesRpc),
    applyMode: useRpc(applyModeRpc),
    applyGroup: useRpc(applyGroupRpc),
  };

  const latest = useLatest({ server, where, toast, onApplied });

  useEffect(() => confirm.dispose, [confirm]);

  return useMemo(
    () => ({
      state: store.state,
      subscribe: store.subscribe,
      press: (button, action, target, onRun) => {
        confirm.press(button, action.confirmation !== undefined, async () => {
          onRun?.();
          await runBusy(
            store,
            async () => {
              const now = latest.current;

              await applyAndTell(now.server, now.where, action.operation, target, {
                refused: (message) => {
                  now.toast.show(message, { variant: "warning" });
                },
                failed: now.toast.error,
              });
              clearSelection();
              await now.onApplied();
            },
            // After the queries read again tell the views, which they do a tick later.
            (callback) => {
              notifyManager.schedule(callback);
            },
          );
        });
      },
      ask: askWith(confirm),
      cancel: confirm.cancel,
    }),
    [store, confirm, latest],
  );
}

export interface ChangesProps {
  // The workspace's ID, whose agents review comments are sent to.
  workspace: string;
  directory: string;
  layout: Layout;
  // Whether diffs are read with whitespace changes hidden.
  hideWhitespace: boolean;
  // The review the workspace keeps, with what changes it.
  review: ReviewState;
  tab: PluginTab;
  theme: PluginTheme;
}

interface ChangesViewProps extends Omit<ChangesProps, "tab"> {
  // The worktree's changes, as listed.
  changes: UseQueryResult<Listed>;
  // What the panel shows of its tab, and what the tab compares, as read.
  kept: KeptPanelState;
  // The files that are as they were marked as reviewed.
  marked: MarkedRead;
}

// The panel, with what it shows as read: the sidebar, and the diffs of what's open.
export function ChangesView({
  workspace,
  directory,
  layout,
  hideWhitespace,
  review,
  theme,
  changes,
  kept: { sidebar, compared, commits: commitsShown, comparison, given },
  marked,
}: ChangesViewProps): ReactElement {
  const queryClient = useQueryClient();
  const listing = listingIn(compared);
  const pending = useMemo(() => pendingCounts(review.comments), [review.comments]);
  const branchFiles = useBranchFiles(directory, compared, review.comments.length > 0);

  const opens = useMemo(
    () => reviewOpens(compared, changes.data, branchFiles),
    [compared, changes.data, branchFiles],
  );

  const [panelWidth, setPanelWidth] = useState(Number.POSITIVE_INFINITY);
  const shownDiffs = useMemo(() => new Map<string, Diff>(), []);
  const focus = useMemo(() => keyboardFocus(), []);
  const reviewing = useMemo(() => reviewKeys(), []);
  const where = { directory, hideWhitespace };

  const { filter, collapsed } = sidebar;

  const next = useMemo(
    () => fileAfter(sidebar.open, { filter, collapsed }, listing),
    [sidebar.open, filter, collapsed, listing],
  );

  const readVersion = useRpc(versionRpc);
  const refresh = useMemo(() => refreshOf(queryClient, directory), [queryClient, directory]);

  const refreshCommits = useMemo(
    () => refreshOf(queryClient, directory, "commits"),
    [queryClient, directory],
  );

  // The versions of the changes and of the commits now, if they can be found.
  async function versionsNow(): Promise<Partial<RpcOutput<typeof versionRpc>>> {
    try {
      const versions = await readVersion({ directory });

      return versions;
    } catch {
      return {};
    }
  }

  // Shows the changes, and the commits, as they are now, each unless what's shown of it was read
  // since it was. What's shown says why it couldn't be read, where it couldn't.
  async function refreshNow(): Promise<void> {
    const { version, commits } = await versionsNow();

    await Promise.allSettled([refresh(version), refreshCommits(commits)]);
  }

  const controls = useControls(where, (file) => shownDiffs.get(shownFileKey(file)), refreshNow);

  const id = useId();
  const findBar = usePanelFind(id);

  usePanelKeys(
    id,
    focus,
    controls,
    findBar.keys,
    compareTargets(comparisonIn(compared), sidebar.onPicking, sidebar.onPick),
    tabTargets(compared, {
      onTab: sidebar.onSidebarTab,
      hidden: sidebar.sidebarHidden,
      onHidden: sidebar.onSidebarHidden,
    }),
    reviewing,
  );
  useFocusFallback(id, focus, controls);
  useFocusOnOpen(requests, { workspace, panel: id }, focus, listing !== undefined);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        // It has focus after a click in it where nothing else takes it, so that keys pressed then
        // reach it, and shows it no more than the page does.
        panel: { flex: 1, backgroundColor: theme.colors.surface0, outlineWidth: 0 },
      }),
    [theme],
  );

  // Switching back from an editor may have changed what nothing tells of a change to, such as a
  // file outside the worktree that git reads.
  useWindowFocus(() => {
    void refreshNow();
  });

  return (
    <View
      nativeID={id}
      tabIndex={-1}
      style={styles.panel}
      onLayout={whileShown(({ width }) => {
        setPanelWidth(width);
      })}
    >
      <RefreshOnChanges
        directory={directory}
        changes={{ from: readAt(changes), refresh }}
        commits={{ from: readAt(comparison), refresh: refreshCommits }}
      />
      <KeyboardFocusContext value={focus}>
        <ListShownContext value={tabShown(compared, sidebar.sidebarTab)}>
          <ReviewedFiles
            {...where}
            review={review}
            read={marked}
            committed={committedIn(compared)}
            repositories={changes.data?.repositories}
            shownDiffs={shownDiffs}
            refresh={refreshNow}
          >
            <WithKeyStrip panel={id} sidebarHidden={sidebar.sidebarHidden} theme={theme}>
              <Sidebar
                {...sidebar}
                directory={directory}
                changes={changes}
                compared={compared}
                commits={commitsShown}
                controls={controls}
                refresh={refreshNow}
                panelWidth={panelWidth}
                pending={pendingShown(compared, pending)}
                theme={theme}
              />
              <BesideSidebar hidden={sidebar.sidebarHidden}>
                <ReviewProvider
                  directory={directory}
                  workspace={workspace}
                  {...review}
                  listed={opens}
                  onOpen={sidebar.onShowFile}
                  questions={controls}
                  keys={reviewing}
                  panel={id}
                  hideWhitespace={hideWhitespace}
                  given={given}
                  theme={theme}
                >
                  <DiffWithFind panelFind={findBar} theme={theme}>
                    <ShownDiffsContext value={shownDiffs}>
                      <DiffView
                        open={sidebar.open}
                        selected={sidebar.selected}
                        placeholder={placeholderOf(compared)}
                        committed={committedIn(compared)}
                        layout={layout}
                        directory={directory}
                        next={next}
                        filter={sidebar.filter}
                        hideWhitespace={hideWhitespace}
                        controls={controls}
                        theme={theme}
                      />
                    </ShownDiffsContext>
                  </DiffWithFind>
                </ReviewProvider>
              </BesideSidebar>
            </WithKeyStrip>
          </ReviewedFiles>
        </ListShownContext>
      </KeyboardFocusContext>
    </View>
  );
}
