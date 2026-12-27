import { createContext } from "react";

import { viewSettings } from "../shared/settings";
import { fileActions, hunkActions, lineActions } from "./actions";
import type { Action } from "./actions";
import type { GroupName } from "./groups";
import { chordsOf, chordText } from "./keymap";
import type { Command, CommandIn, Place } from "./keymap";
import type { KeptBase } from "./picker";
import { actionCommand } from "./shortcuts";
import type { Level } from "./shortcuts";
import type { SidebarTab } from "./tab-state";

// What some keys act on, which the panel has or not: comments pending, threads of the pull request
// that aren't resolved, with a line here, and a review, of either.
export type Needed = "comments" | "threads" | "review";

// Keys, as they're written, and what they do there, in a word or two.
export interface Hint {
  keys: string;
  does: string;
  // What the panel has while they do it, where they only do it then.
  needs?: Needed;
}

type Actions = readonly Pick<Action, "operation" | "label">[];

// One hint, of what the first key of each of the commands does in the place, if any has a key
// there.
function hinted(place: Place, commands: readonly Command[], does: string, mac: boolean): Hint[] {
  const keys = commands
    .flatMap((command) => chordsOf(place, command, mac).slice(0, 1))
    .map((chord) => chordText(chord, mac));

  return keys.slice(0, 1).map(() => ({ keys: keys.join(" "), does }));
}

// 1 for an action that discards, which Backspace runs, and 0 for another, which Enter does.
function discards({ operation }: Pick<Action, "operation">): number {
  return operation === "discard" ? 1 : 0;
}

// What the first key of each of the place's commands does there.
function keyed<In extends Place>(
  place: In,
  commands: readonly CommandIn<In>[],
  does: string,
  mac: boolean,
): Hint[] {
  return hinted(place, commands, does, mac);
}

// The key of each of the actions at the level in the place, as its button teaches it, Enter's
// before Backspace's, with what it acts on after its name where the name doesn't say.
function acting(
  place: Place,
  level: Level,
  actions: Actions | undefined,
  mac: boolean,
  on = "",
): Hint[] {
  return (actions ?? [])
    .toSorted((action, other) => discards(action) - discards(other))
    .flatMap((action) =>
      hinted(place, [actionCommand(action, level)], `${action.label}${on}`, mac),
    );
}

// What the key does from anywhere in the panel, while the panel has what it acts on.
function needing(needs: Needed, command: CommandIn<"panel">, does: string, mac: boolean): Hint[] {
  return keyed("panel", [command], does, mac).map(({ keys, does: said }) => ({
    keys,
    does: said,
    needs,
  }));
}

// The keys that work anywhere in the panel: while there are any, those that move through the
// comments pending and the pull request's threads, and open the review of them, those that filter
// and find, those that show the sidebar's tabs, and hide the sidebar, and
// then those that pick what's compared.
function anywhere(mac: boolean): Hint[] {
  return [
    ...needing("comments", "nextComment", "Comments", mac),
    ...needing("threads", "nextThread", "Threads", mac),
    ...needing("review", "review", "Review", mac),
    ...keyed("panel", ["filter"], "Filter", mac),
    ...keyed("panel", ["find"], "Find", mac),
    ...keyed("panel", ["files"], "Files", mac),
    ...keyed("panel", ["commits"], "Commits", mac),
    ...keyed("panel", ["sidebar"], "Sidebar", mac),
    ...keyed("panel", ["base"], "Base", mac),
    ...keyed("panel", ["head"], "Head", mac),
    ...keyed("panel", ["swap"], "Swap", mac),
  ];
}

// What a key that moves focus to the sidebar is said to move it to, by which of its tabs shows, if
// it has them: what the tab lists, and without tabs the files, as all it lists then.
function listOf(tab: SidebarTab | undefined): string {
  return tab === "commits" ? "Commit list" : "File list";
}

// What a bar's keys move focus out to: what the sidebar's tab that shows lists, if it has tabs.
interface BarKeys {
  list: SidebarTab | undefined;
}

// Whether the file whose bar or row it is can be marked as reviewed.
interface MarkKeys {
  markable: boolean;
}

// What a file's bar's keys act on: its actions, once its diff is read, and what E does there, if
// anything.
interface FileBarKeys extends BarKeys, MarkKeys {
  part: Actions | undefined;
  more: string | undefined;
}

// What a hunk's or a mode change's bar's keys act on: its actions, and its file's.
interface PartKeys extends MarkKeys {
  part: Actions;
  file: Actions;
}

type PartBarKeys = PartKeys & BarKeys;

// What a hunk's selected lines' keys act on: whether they show side by side, and whether a comment
// can be on any of them.
interface LineKeys {
  sideBySide: boolean;
  commentable: boolean;
}

// What a hunk's keys act on: whether lines in it are selected, and those.
interface HunkKeys extends BarKeys, MarkKeys, LineKeys {
  selected: boolean;
}

// What a thread's keys do, as GitHub lets the viewer: reply to it, and resolve it, or unresolve it.
interface ThreadActions {
  canReply: boolean;
  canResolve: boolean;
  isResolved: boolean;
}

// What a thread's keys act on under its line: whether it's folded, where it's resolved, as only a
// resolved one can be.
interface ThreadKeys extends ThreadActions {
  folded: boolean;
}

// What a listed thread's keys act on: whether a diff shows it.
interface ThreadItemKeys extends ThreadActions {
  shown: boolean;
}

// The keys that reply to a thread, and resolve or unresolve it, in the place, where they can be.
function onThread(
  place: "thread" | "threadItem",
  { canReply, canResolve, isResolved }: ThreadActions,
  mac: boolean,
): Hint[] {
  return [
    ...(canReply ? hinted(place, ["reply"], "Reply", mac) : []),
    ...(canResolve ? hinted(place, ["resolve"], isResolved ? "Unresolve" : "Resolve", mac) : []),
  ];
}

// The key that unfolds a thread that's folded, or folds one that's unfolded, where it can be.
function folding({ isResolved, folded }: ThreadKeys, mac: boolean): Hint[] {
  if (!isResolved) {
    return [];
  }

  return folded
    ? keyed("thread", ["unfold"], "Unfold", mac)
    : keyed("thread", ["fold"], "Fold", mac);
}

// The key that marks the file as reviewed, in the place, while it can be.
function marking(place: "row" | "bar" | "lines", { markable }: MarkKeys, mac: boolean): Hint[] {
  return markable ? hinted(place, ["reviewed"], "Reviewed", mac) : [];
}

// The keys that move focus from a bar.
function fromBar(list: SidebarTab | undefined, mac: boolean): Hint[] {
  return [
    ...keyed("bar", ["down", "up"], "Move", mac),
    ...keyed("bar", ["fileDown", "fileUp"], "File", mac),
    ...keyed("bar", ["out"], listOf(list), mac),
    ...anywhere(mac),
  ];
}

// The keys that work with focus in each place, on a Mac or another computer, and what each does
// there: those that run its actions, as its buttons name them, with File after the name of one on
// all of a file where others act on a part of it, and then those that move focus from it.
export const hintsIn = {
  // A file's row, with its actions.
  row: ({ part, ...file }: { part: Actions } & MarkKeys, mac: boolean): Hint[] => [
    ...acting("row", "part", part, mac),
    ...marking("row", file, mac),
    ...keyed("row", ["down", "up"], "Move", mac),
    ...keyed("row", ["into"], "Diff", mac),
    ...keyed("row", ["selectDown", "selectUp"], "Select", mac),
    ...keyed("row", ["groupDown", "groupUp"], "Group", mac),
    ...anywhere(mac),
  ],
  // A group's heading, with its actions, while it has any.
  heading: (
    { file, expanded }: { file: Actions | undefined; expanded: boolean },
    mac: boolean,
  ): Hint[] => [
    { keys: chordText({ key: "Enter" }, mac), does: "Open" },
    ...acting("heading", "file", file, mac),
    ...(expanded
      ? [
          ...keyed("heading", ["collapse"], "Collapse", mac),
          ...keyed("heading", ["expand"], "Diff", mac),
        ]
      : keyed("heading", ["expand"], "Expand", mac)),
    ...keyed("heading", ["down", "up"], "Move", mac),
    ...keyed("heading", ["groupDown", "groupUp"], "Group", mac),
    ...anywhere(mac),
  ],
  // A commit's row, which a range of commits selected has or not.
  commit: (ranged: boolean, mac: boolean): Hint[] => [
    ...keyed("commit", ["down", "up"], "Move", mac),
    ...keyed("commit", ["into"], "Diff", mac),
    ...keyed("commit", ["selectDown", "selectUp"], "Select", mac),
    ...keyed("commit", ["none"], ranged ? "One commit" : "All commits", mac),
    ...keyed("commit", ["groupDown", "groupUp"], "Group", mac),
    ...anywhere(mac),
  ],
  // The row of the uncommitted changes, at the top of Commits.
  uncommitted: (mac: boolean): Hint[] => [
    ...keyed("commit", ["down", "up"], "Move", mac),
    ...keyed("commit", ["into"], "Diff", mac),
    ...keyed("commit", ["groupDown", "groupUp"], "Group", mac),
    ...anywhere(mac),
  ],
  // The row that lists more of a group's commits.
  moreCommits: (mac: boolean): Hint[] => [
    { keys: chordText({ key: "Enter" }, mac), does: "Show more" },
    ...keyed("commit", ["down", "up"], "Move", mac),
    ...keyed("commit", ["groupDown", "groupUp"], "Group", mac),
    ...anywhere(mac),
  ],
  // The filter, empty or not.
  filterInput: (empty: boolean, mac: boolean): Hint[] => [
    ...keyed("filter", ["first"], "First file", mac),
    ...keyed("filter", ["clear"], empty ? "File list" : "Clear", mac),
    ...keyed("panel", ["find"], "Find", mac),
  ],
  fileBar: ({ part, more, list, markable }: FileBarKeys, mac: boolean): Hint[] => [
    ...acting("bar", "part", part, mac),
    ...marking("bar", { markable }, mac),
    ...(more === undefined ? [] : keyed("bar", ["more"], more, mac)),
    ...fromBar(list, mac),
  ],
  modeBar: ({ part, file, list, markable }: PartBarKeys, mac: boolean): Hint[] => [
    ...acting("bar", "part", part, mac),
    ...acting("bar", "file", file, mac, " File"),
    ...marking("bar", { markable }, mac),
    ...fromBar(list, mac),
  ],
  // A hunk's bar, or its selected lines while it has any, by its file's group.
  hunk: (
    group: GroupName,
    { selected, list, markable, ...lines }: HunkKeys,
    mac: boolean,
  ): Hint[] =>
    selected
      ? hintsIn.lines(
          { part: lineActions[group], file: fileActions[group], markable, ...lines },
          mac,
        )
      : hintsIn.hunkBar(
          { part: hunkActions[group], file: fileActions[group], list, markable },
          mac,
        ),
  hunkBar: ({ part, file, list, markable }: PartBarKeys, mac: boolean): Hint[] => [
    ...acting("bar", "part", part, mac),
    ...acting("bar", "file", file, mac, " File"),
    ...marking("bar", { markable }, mac),
    ...keyed("bar", ["into"], "Lines", mac),
    ...keyed("bar", ["more"], "Lines above", mac),
    ...keyed("bar", ["moreFile"], "Entire file", mac),
    ...fromBar(list, mac),
  ],
  // A hunk's selected lines, side by side or inline, which a comment can be on or not.
  lines: (
    { part, file, sideBySide, markable, commentable }: PartKeys & LineKeys,
    mac: boolean,
  ): Hint[] => [
    ...acting("lines", "part", part, mac),
    ...(commentable ? keyed("lines", ["comment"], "Comment", mac) : []),
    ...keyed("lines", ["extendDown", "extendUp"], "Select", mac),
    ...keyed("lines", ["down", "up"], "Move", mac),
    ...(sideBySide ? keyed("lines", ["left", "right"], "Side", mac) : []),
    ...keyed("lines", ["leave"], "Hunk", mac),
    ...acting("lines", "file", file, mac, " File"),
    ...marking("lines", { markable }, mac),
    ...keyed("lines", ["more"], "Lines above", mac),
    ...keyed("lines", ["moreFile"], "Entire file", mac),
    ...anywhere(mac),
  ],
  // A comment pending under its line.
  comment: (mac: boolean): Hint[] => [
    ...keyed("comment", ["edit"], "Edit", mac),
    ...keyed("comment", ["delete"], "Delete", mac),
    ...keyed("comment", ["nextComment", "previousComment"], "Move", mac),
    ...keyed("comment", ["toLines"], "Lines", mac),
    ...anywhere(mac),
  ],
  // A comment the review lists.
  reviewItem: (mac: boolean): Hint[] => [
    ...keyed("reviewItem", ["edit"], "Edit", mac),
    ...keyed("reviewItem", ["delete"], "Delete", mac),
    ...keyed("reviewItem", ["discardReview"], "Discard review", mac),
    ...keyed("reviewItem", ["down", "up"], "Move", mac),
    ...keyed("reviewItem", ["show"], "Diff", mac),
  ],
  // A thread of the pull request, under its line.
  thread: (thread: ThreadKeys, mac: boolean): Hint[] => [
    ...onThread("thread", thread, mac),
    ...folding(thread, mac),
    ...keyed("thread", ["onGitHub"], "GitHub", mac),
    ...keyed("thread", ["nextThread", "previousThread"], "Move", mac),
    ...keyed("thread", ["toLines"], "Lines", mac),
    ...anywhere(mac),
  ],
  // A thread the review lists, which a diff shows or not.
  threadItem: ({ shown, ...thread }: ThreadItemKeys, mac: boolean): Hint[] => [
    ...onThread("threadItem", thread, mac),
    ...keyed("threadItem", ["onGitHub"], "GitHub", mac),
    ...keyed("threadItem", ["down", "up"], "Move", mac),
    ...(shown ? keyed("threadItem", ["show"], "Diff", mac) : []),
  ],
  findBar: (mac: boolean): Hint[] => [
    ...keyed("find", ["next"], "Next", mac),
    ...keyed("find", ["previous"], "Previous", mac),
    ...keyed("find", ["matchCase"], "Match case", mac),
    ...keyed("find", ["close"], "Close", mac),
  ],
  // A picker of the base or the head, with focus in its field, by what keeping the active row's
  // branch as the base does, if it can be kept.
  picker: (kept: KeptBase | undefined, mac: boolean): Hint[] => [
    ...keyed("picker", ["down", "up"], "Move", mac),
    { keys: chordText({ key: "Enter" }, mac), does: "Pick" },
    ...(kept === undefined
      ? []
      : keyed("picker", ["keep"], kept.base === null ? "Forget" : "Keep for branch", mac)),
    { keys: chordText({ key: "Escape" }, mac), does: "Close" },
  ],
  // Nowhere in the panel that keys act on, where the arrows move focus to what the sidebar lists,
  // or while it's hidden, into the diff.
  nowhere: (
    { list, hidden }: { list: SidebarTab | undefined; hidden: boolean },
    mac: boolean,
  ): Hint[] => [
    ...keyed("nowhere", ["open"], hidden ? "Diff" : listOf(list), mac),
    ...anywhere(mac),
  ],
};

// Whether the panel shows its strip of keys, as the settings say, and until they do, as they start.
export const KeysShownContext = createContext(viewSettings.schema.parse({}).showKeys);

// Which of the sidebar's tabs shows, while it has them, which the hints name what it lists by.
export const ListShownContext = createContext<SidebarTab | undefined>(undefined);
