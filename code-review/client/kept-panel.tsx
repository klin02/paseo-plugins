import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginTab } from "@getpaseo/plugin/client";
import { useRpc, useTabState } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useEffect, useMemo, useState } from "react";

import type { changesRpc } from "../shared/changes";
import { commitRpc, committedFilesRpc, comparisonRpc, rangeRpc } from "../shared/comparison";
import { betweenRead, committedFilesQuery } from "./committed-files";
import { commitsReadOf, comparedOf, narrowingReadOf } from "./compared-model";
import type { CommitsRead, Compared, Read } from "./compared-model";
import { comparisonQuery, forgotten } from "./comparison";
import type { Comparison, GivenBases, Picked } from "./comparison";
import { toggled } from "./groups";
import type { Changes, Hidden, Open } from "./groups";
import { selecting, selectionNow, showing } from "./kept-selection";
import type { Selection, SelectionNow } from "./kept-selection";
import { listedAnew, openNow } from "./opened";
import type { ListedOf, Showing } from "./opened";
import type { Picking } from "./picker";
import { selectedQuery, selectionGone } from "./selected-read";
import type { SelectedCommits, SelectedRead } from "./selected-read";
import { narrowedOf } from "./selecting";
import type { Seen } from "./selecting";
import type { SidebarState } from "./sidebar";
import { sinceReviewIn } from "./since-review";
import type { SinceReviewState } from "./since-review";
import { keptOf, shownIn, startingTab, tabState } from "./tab-state";
import type { Narrowed, Selected } from "./tab-state";
import { useLatest } from "./web";
import type { BasesState } from "./workspace-bases";

type Listed = RpcOutput<typeof changesRpc>;

// What a tab compares, as it keeps it, by what its workspace's default base is worked out by, with
// what hears it change.
interface Comparing extends Picked, GivenBases {
  selected: Selected | undefined;
  onPicked: (picked: Picked) => void;
  // Selects COMMITS's heading in place of what's gone, as a commit its group no longer lists is.
  onGone: () => void;
}

// What the query has read, the same until that's something else.
function useRead<Data>({ isPending, data, error }: UseQueryResult<Data>): Read<Data> {
  return useMemo(() => ({ isPending, data, error }), [isPending, data, error]);
}

// The commit or the range of commits the tab keeps selected, as read once the comparison is. A read
// that fails after one that didn't leaves it as it was, as the commits may be there still.
function useSelected(
  directory: string,
  comparison: Comparison | undefined,
  narrowed: Narrowed | undefined,
): Read<SelectedCommits> {
  const read = { commit: useRpc(commitRpc), range: useRpc(rangeRpc) };

  return useRead(useQuery(selectedQuery(directory, comparison, narrowed, read)));
}

// Tells the tab to forget a base or a head the repository no longer has, once the comparison is
// read of it, and what's selected that's gone, as selectionGone has it.
function useForgetting(
  comparison: Comparison | undefined,
  { commits, since }: SelectedRead,
  comparing: Comparing,
): void {
  const latest = useLatest(comparing);

  useEffect(() => {
    const kept = forgotten(comparison, latest.current);

    if (kept !== undefined) {
      latest.current.onPicked(kept);
    }
  }, [latest, comparison]);

  useEffect(() => {
    if (selectionGone({ commits, since }, narrowedOf(latest.current.selected))) {
      latest.current.onGone();
    }
  }, [latest, commits, since]);
}

// The last of what was read, while more is being read.
function useLastRead<Data>(read: Data | undefined): Data | undefined {
  const [last, setLast] = useState<Data>();
  const now = read ?? last;

  if (now !== last) {
    setLast(now);
  }

  return now;
}

// What the tab compares, as read, and its commits, each as last read: the worktree's changes as
// they're listed, and the commits all as read together, while more of them is read, so that the
// sidebar and the view never show the files of one comparison with the commits of another, and
// the worktree's changes refresh while they're read. Tells the tab to forget a base or a head the
// repository no longer has, and what's selected that's gone.
function useCompared(
  directory: string,
  changes: Listed | undefined,
  sinceReview: SinceReviewState,
  comparing: Comparing,
): [Compared | undefined, CommitsRead | undefined, UseQueryResult<Comparison>] {
  const narrowed = narrowedOf(comparing.selected);
  const readComparison = useRpc(comparisonRpc);
  const listFiles = useRpc(committedFilesRpc);

  const comparison = useQuery(comparisonQuery(directory, comparing, readComparison));
  const comparisonRead = useRead(comparison);

  const selected = useSelected(directory, comparison.data, narrowed);
  const since = sinceReviewIn(comparison.data, sinceReview.read);

  const narrowing = useMemo(
    () => narrowingReadOf(narrowed, selected, since),
    [narrowed, selected, since],
  );

  const between = betweenRead(comparison.data, narrowing.data);

  const files = useQuery({
    ...committedFilesQuery(directory, between, listFiles),
    enabled: narrowing.data !== undefined,
  });

  const filesRead = useRead(files);

  const { read, otherwise } = useMemo(
    () =>
      commitsReadOf({
        comparison: comparisonRead,
        narrowing,
        files: filesRead,
        selected: comparing.selected,
      }),
    [comparisonRead, narrowing, filesRead, comparing.selected],
  );

  const commits = useLastRead(read) ?? otherwise;
  const sinceReviewCount = useLastRead(sinceReview.row)?.count;

  const compared = useMemo(
    () => comparedOf(changes, commits, sinceReviewCount),
    [changes, commits, sinceReviewCount],
  );

  useForgetting(comparison.data, { commits: selected.data, since: since.data }, comparing);

  return [compared, commits, comparison];
}

// What's open, from what the tab kept: once the changes are first listed, what's still open of it,
// or else the first file the sidebar lists, with what it hides hidden, and after that, moved on from
// the open file whenever the changes are listed again and its group no longer lists it, as after an
// action on it or an agent's change: past a hunk acted on, the next one is where it was. Once
// they're listed of another base or head than the tab compared, the first file the sidebar lists,
// as on opening Better Diff. What `opens` has opens in place of all that, once it has something.
// Whatever opens, or is opened, is as what's selected in Commits lists it.
function useOpen(
  kept: Open | undefined,
  changes: Changes | undefined,
  compared: string,
  shows: Showing,
) {
  const [open, setOpen] = useState(kept);
  const [listed, setListed] = useState<ListedOf>();
  const next = listedAnew(changes, compared, listed);
  const now = openNow(open, listed, next, shows);

  if (next !== undefined) {
    setListed(next);
  }

  if (now !== open) {
    setOpen(now);
  }

  return [open, setOpen] as const;
}

// What's selected in Commits, of what the tab keeps selected, as selectionNow has it, with what the
// tab is to keep selected told to `onKept`, and the worktree held as it was last seen.
function useSelection(
  kept: Selected | undefined,
  onKept: (selected: Selected) => void,
  compared: Compared | undefined,
  hidden: Hidden,
): SelectionNow {
  const [before, setBefore] = useState<Seen>();
  const now = selectionNow(compared, kept, before, hidden);

  if (now.keep !== undefined) {
    onKept(now.keep);
  }

  if (now.seen !== undefined) {
    setBefore(now.seen);
  }

  return now;
}

// What the panel shows of a tab, and what the tab compares, as read, with its commits.
export interface KeptPanelState {
  sidebar: SidebarState;
  compared: Compared | undefined;
  commits: CommitsRead | undefined;
  comparison: UseQueryResult<Comparison>;
  // What the workspace's default base is worked out by.
  given: GivenBases;
}

// What the panel shows, with what changes it, as the tab kept it before Paseo reloaded, if it did,
// and kept in the tab whenever it changes, so that the tab shows it again once Paseo reloads: what
// the sidebar shows, and what the tab compares, as read. Selecting the uncommitted changes again
// opens what was open in them, as far as they still list it, or else the first file they list,
// and selecting something else in Commits opens all of what it shows. Once HEAD moves and leaves
// nothing uncommitted while the uncommitted changes are selected, as once an agent commits them
// all, COMMITS's heading is selected in their place, where the branch has commits, and the first
// committed file opens, as when a tab starts.
function useKeptState(
  tab: PluginTab,
  directory: string,
  changes: Listed | undefined,
  sinceReview: SinceReviewState,
  bases: BasesState,
) {
  const [kept, keep] = useTabState(tab, tabState, startingTab);
  const started = shownIn(kept);
  const [filter, setFilter] = useState(started.filter);
  const [collapsed, setCollapsed] = useState(started.collapsed);
  const [picked, setPicked] = useState<Picked>({ base: started.base, head: started.head });
  const [keptSelection, setKeptSelection] = useState(started.selected);
  const [sidebarTab, setSidebarTab] = useState(started.sidebarTab);
  const [pages, setPages] = useState(started.pages);
  const [fileListWidth, setFileListWidth] = useState(started.fileListWidth);
  const [sidebarHidden, setSidebarHidden] = useState(started.sidebarHidden);
  const [picking, setPicking] = useState<Picking>();
  // What was open in the uncommitted changes once something else was selected.
  const [uncommitted, setUncommitted] = useState<Open>();
  const hidden = { filter, collapsed };

  const [compared, commits, comparison] = useCompared(directory, changes, sinceReview, {
    ...picked,
    ...bases.given,
    selected: keptSelection,
    onPicked: setPicked,
    onGone: () => {
      setKeptSelection("commits");
    },
  });

  const selection = useSelection(keptSelection, setKeptSelection, compared, hidden);
  const { selected } = selection;

  const [open, setOpen] = useOpen(started.open, compared?.listing, JSON.stringify(picked), {
    hidden,
    opens: selection.opens,
    selected: selection.keep ?? selected,
  });

  // Has what's selected, what's open, and what was open in the uncommitted changes, as given.
  function select(next: Selection<Selected> | undefined): void {
    if (next !== undefined) {
      setKeptSelection(next.selected);
      setOpen(next.open);
      setUncommitted(next.held);
    }
  }

  const latestKeep = useLatest(keep);

  useEffect(() => {
    latestKeep.current(
      keptOf({
        fileListWidth,
        open,
        collapsed,
        filter,
        ...picked,
        selected: keptSelection,
        sidebarTab,
        pages,
        sidebarHidden,
      }),
    );
  }, [
    latestKeep,
    fileListWidth,
    open,
    collapsed,
    filter,
    picked,
    keptSelection,
    sidebarTab,
    pages,
    sidebarHidden,
  ]);

  const sidebar: SidebarState = {
    open,
    onOpen: setOpen,
    filter,
    onFilter: setFilter,
    collapsed,
    onToggle: (group) => {
      setCollapsed((current) => toggled(current, group));
    },
    width: fileListWidth,
    onWidth: setFileListWidth,
    selected,
    onSelect: (next) => {
      select(selecting({ selected, open, held: uncommitted }, next, compared, hidden));
    },
    onShowFile: (file) => {
      select(showing({ selected, open, held: uncommitted }, file));
    },
    sidebarTab,
    onSidebarTab: setSidebarTab,
    sidebarHidden,
    onSidebarHidden: setSidebarHidden,
    picked,
    onPick: setPicked,
    onKeep: (base) => {
      bases.onKeep({ kept: base, picked }, setPicked);
    },
    picking,
    onPicking: setPicking,
    pages,
    onPagesAsked: (group, asked) => {
      setPages((current) => ({ ...current, [group]: asked }));
    },
  };

  return { sidebar, compared, commits, comparison, given: bases.given };
}

interface KeptPanelProps {
  tab: PluginTab;
  // The worktree's.
  directory: string;
  // The worktree's changes, once they're listed.
  changes: Listed | undefined;
  // The changes since the last review, as read.
  sinceReview: SinceReviewState;
  // What the workspace's default base is worked out by.
  bases: BasesState;
  children: (kept: KeptPanelState) => ReactElement;
}

// What the panel shows of its tab, as the tab kept it, and keeps it, and what the tab compares, as
// read, for what's rendered with them.
export function KeptPanel({
  tab,
  directory,
  changes,
  sinceReview,
  bases,
  children,
}: KeptPanelProps): ReactElement {
  return <>{children(useKeptState(tab, directory, changes, sinceReview, bases))}</>;
}
