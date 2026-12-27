import { z } from "zod";

import { pickable } from "../shared/comparison";
import type { Pickable } from "../shared/comparison";
import type { PagesAsked } from "./commit-lists";
import type { CommitGroup, GroupName, SectionName } from "./groups";
import { defaultWidth } from "./resize";

const group = z.enum([
  "modified",
  "untracked",
  "staged",
  "committed",
]) satisfies z.ZodType<GroupName>;

const commitGroup = z.enum(["commits", "newOnBase"]) satisfies z.ZodType<CommitGroup>;

const section = z.union([group, commitGroup]) satisfies z.ZodType<SectionName>;

// A file opened from its group, files selected in it, or the group.
const open = z.union([
  z.object({ group, path: z.string() }),
  z.object({ group, paths: z.array(z.string()) }),
  z.object({ group }),
]);

// A commit selected in a commits' group, by its hash.
const selectedIn = z.object({ group: commitGroup, hash: z.string() });

export type SelectedIn = z.infer<typeof selectedIn>;

// A range of commits selected in a commits' group, by the hash of the commit it was selected from,
// and that of the one it reaches, either of which may be the newer.
const rangeIn = z.object({ group: commitGroup, anchor: z.string(), reached: z.string() });

export type RangeIn = z.infer<typeof rangeIn>;

// What narrows the committed files: a commit selected, or a range of them, all that's new on the
// base, or what's changed since the last review, committed or not.
const narrowed = z.union([selectedIn, rangeIn, z.literal("newOnBase"), z.literal("sinceReview")]);

export type Narrowed = z.infer<typeof narrowed>;

// What's selected in Commits: the uncommitted changes, all the head's commits, from COMMITS's
// heading, or what narrows the committed files.
const selected = z.union([z.literal("uncommitted"), z.literal("commits"), narrowed]);

export type Selected = z.infer<typeof selected>;

// How many pages of its commits a group of commits was asked for, of the comparison the key names.
const pagesAsked = z.object({
  key: z.string(),
  pages: z.int().positive(),
}) satisfies z.ZodType<PagesAsked>;

// The pages each group of commits was asked for, if it was.
const pages = z.object({
  commits: pagesAsked.nullable().default(null),
  newOnBase: pagesAsked.nullable().default(null),
});

export type Pages = z.infer<typeof pages>;

// Which of the sidebar's tabs shows.
const sidebarTab = z.enum(["files", "commits"]);

export type SidebarTab = z.infer<typeof sidebarTab>;

// What the panel keeps of each tab across reloads: the file list's width, what's open, if
// anything, the sections collapsed, and of those that start collapsed, the ones expanded, the
// filter, the base and the head picked, or nothing for either, which is the default base, as the
// base, and the worktree, as the head, what's selected in Commits, once the tab has started with
// something, which of the sidebar's tabs shows, the pages of commits each group of commits was
// asked for, and whether the sidebar is hidden. A tab kept with only the width has the rest as a
// tab starts. What a tab kept besides,
// as the review it kept before the workspace kept reviews, isn't read.
export const tabState = z.object({
  fileListWidth: z.number(),
  open: open.nullable().default(null),
  collapsed: z.array(section).default([]),
  expanded: z.array(section).default([]),
  filter: z.string().default(""),
  base: pickable.nullable().default(null),
  head: pickable.nullable().default(null),
  selected: selected.nullable().default(null),
  sidebarTab: sidebarTab.default("files"),
  pages: pages.default({ commits: null, newOnBase: null }),
  sidebarHidden: z.boolean().default(false),
});

export type TabState = z.infer<typeof tabState>;

// What a tab that keeps nothing yet shows.
export const startingTab: TabState = tabState.parse({ fileListWidth: defaultWidth });

// The sections that start collapsed: what's new on the base isn't about the branch, and can be
// long.
const startCollapsed: readonly SectionName[] = ["newOnBase"];

// The sections collapsed in a tab, from what it kept: those it kept collapsed, and of those that
// start collapsed, the ones it didn't keep expanded.
function collapsedIn({
  collapsed,
  expanded,
}: Pick<TabState, "collapsed" | "expanded">): SectionName[] {
  return [
    ...collapsed.filter((name) => !startCollapsed.includes(name)),
    ...startCollapsed.filter((name) => !expanded.includes(name)),
  ];
}

// What a tab keeps of the sections collapsed, which collapsedIn reads back.
function keptCollapse(collapsed: readonly SectionName[]): Pick<TabState, "collapsed" | "expanded"> {
  return {
    collapsed: collapsed.filter((name) => !startCollapsed.includes(name)),
    expanded: startCollapsed.filter((name) => !collapsed.includes(name)),
  };
}

// What a tab shows, as the panel has it: what's open, if anything, the sections collapsed, the
// filter, the file list's width, the base and the head picked, what's selected in Commits, until
// the tab starts with something, which of the sidebar's tabs shows, the pages of commits each
// group of commits was asked for, and whether the sidebar is hidden.
export interface Shown {
  fileListWidth: number;
  open: NonNullable<TabState["open"]> | undefined;
  collapsed: SectionName[];
  filter: string;
  base: Pickable;
  head: Pickable;
  selected: Selected | undefined;
  sidebarTab: SidebarTab;
  pages: Pages;
  sidebarHidden: boolean;
}

// What a tab shows, from what it kept.
export function shownIn(kept: TabState): Shown {
  return {
    fileListWidth: kept.fileListWidth,
    open: kept.open ?? undefined,
    collapsed: collapsedIn(kept),
    filter: kept.filter,
    base: kept.base ?? "default",
    head: kept.head ?? "worktree",
    selected: kept.selected ?? undefined,
    sidebarTab: kept.sidebarTab,
    pages: kept.pages,
    sidebarHidden: kept.sidebarHidden,
  };
}

// What a tab keeps of what it shows, which shownIn reads back.
export function keptOf(shown: Shown): TabState {
  return {
    fileListWidth: shown.fileListWidth,
    open: shown.open ?? null,
    ...keptCollapse(shown.collapsed),
    filter: shown.filter,
    base: shown.base,
    head: shown.head,
    selected: shown.selected ?? null,
    sidebarTab: shown.sidebarTab,
    pages: shown.pages,
    sidebarHidden: shown.sidebarHidden,
  };
}
