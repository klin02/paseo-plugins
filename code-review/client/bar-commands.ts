import type { RpcOutput } from "@getpaseo/plugin";

import type { diffRpc } from "../shared/diff";
import { fileActionsOf, fileBarOf, hunkActions, hunkLines, lineActions } from "./actions";
import type { Controls, IconAction } from "./actions";
import { fileBar } from "./focus";
import type { BarAt, KeyboardFocus } from "./focus";
import type { OpenFile } from "./groups";
import type { CommandIn } from "./keymap";
import { at, extended, linesOn, moved } from "./line-cursor";
import type { Cursor } from "./line-cursor";
import { rangeKey, rangeLines } from "./selection";
import type { LineRange } from "./selection";
import { runsAction, runShortcut } from "./shortcuts";
import type { ActionCommand, Bar, Level } from "./shortcuts";
import type { Side } from "./side-by-side";

type Diff = RpcOutput<typeof diffRpc>;

type Hunk = Diff["hunks"][number];

type Kind = Hunk["lines"][number]["kind"];

// The bars whose actions keys run, at each level: what focus is in, and its file.
type Bars = Partial<Record<Level, Bar | undefined>>;

// What a bar in a diff does with keys.
export interface BarKeys {
  file: OpenFile;
  at: BarAt;
  bars: Bars;
  // A hunk's bar's: selects the hunk's first changed line.
  onInto?: (() => void) | undefined;
  // Shows the unchanged lines above a hunk, or hides them, or shows a collapsed diff's lines, or the
  // diff of a file marked as reviewed, or hides that.
  onMore?: (() => void) | undefined;
  // A hunk's bar's: shows the entire file, or only its hunks.
  onMoreFile?: (() => void) | undefined;
  // Marks the file as reviewed, or unmarks it, while it can be marked.
  onReviewed?: (() => void) | undefined;
}

// A file marked as reviewed in a view of several, which shows only its bar until its diff's asked
// for: whether it shows, and what shows it, or hides it again.
export interface Folded {
  shown: boolean;
  onToggle: () => void;
}

// A file's bar's actions, once its diff is read, as its buttons and keys run them, calling `onRun`
// just before one runs: those on a file whose diff is of its kind.
export function fileBarActions(
  file: OpenFile,
  diff: (Pick<Diff, "version"> & Partial<Pick<Diff, "kind">>) | undefined,
  onRun: () => void,
): Bar | undefined {
  return diff === undefined
    ? undefined
    : {
        actions: fileActionsOf(file.group, diff.kind),
        bar: fileBarOf(diff.version),
        target: { file, version: diff.version },
        onRun,
      };
}

// The actions on the hunk at the index, in its file's diff of the version, calling `onRun` just
// before one runs.
export function hunkBarOf(
  file: OpenFile,
  { version, index, hunk }: { version: string; index: number; hunk: Hunk },
  onRun: () => void,
): Bar {
  return {
    actions: hunkActions[file.group],
    bar: `${version}:hunk ${index}`,
    target: { file, version, lines: hunkLines(hunk.lines, index) },
    onRun,
  };
}

// The actions on the hunk's selected lines, while it has any, in its file's diff of the version,
// calling `onRun` just before one runs.
export function lineBarOf(
  file: OpenFile,
  { version, index, hunk }: { version: string; index: number; hunk: Hunk },
  selection: LineRange | undefined,
  onRun: () => void,
): Bar<IconAction> | undefined {
  return selection === undefined
    ? undefined
    : {
        actions: lineActions[file.group],
        bar: `${version}:lines ${index}:${rangeKey(selection)}`,
        target: { file, version, lines: rangeLines(selection, hunk.lines) },
        onRun,
      };
}

// Whether the file shows without its hunks: once its diff is read without any, as a binary file's is,
// or while its view shows only its bar.
export function shownBare(
  diff: Pick<Diff, "hunks"> | undefined,
  folded?: Pick<Folded, "shown">,
): boolean {
  return diff?.hunks.length === 0 || folded?.shown === false;
}

// What E in a file's bar shows, if anything, as it's called: the diff of one marked as reviewed,
// while its view shows only its bar, or hides it again, or a collapsed diff.
export function shownByMore(
  diff: Pick<Diff, "collapsed"> | undefined,
  folded: Pick<Folded, "shown"> | undefined,
): "Show diff" | "Hide diff" | undefined {
  if (folded !== undefined) {
    return folded.shown ? "Hide diff" : "Show diff";
  }

  return diff?.collapsed === undefined ? undefined : "Show diff";
}

// What a file's bar's keys act with, but its actions.
interface FileBarContext {
  diff: Pick<Diff, "collapsed"> | undefined;
  // Whether it's marked as reviewed, if it can be, and what marks it, or unmarks it.
  reviewed: boolean | undefined;
  onReviewed: () => void;
  folded?: Folded | undefined;
  // Asks for a collapsed diff's lines.
  onExpand: () => void;
}

// What keys in the bar of the file at the index in the view act with: its actions, V marking it as
// reviewed, and E showing its diff, or hiding it, as shownByMore has it.
export function fileBarKeys(
  file: OpenFile,
  index: number,
  bar: Bar | undefined,
  { diff, reviewed, onReviewed, folded, onExpand }: FileBarContext,
): BarKeys {
  return {
    file,
    at: [index, fileBar],
    bars: { part: bar, file: bar },
    onMore: shownByMore(diff, folded) === undefined ? undefined : (folded?.onToggle ?? onExpand),
    onReviewed: reviewed === undefined ? undefined : onReviewed,
  };
}

// What keys in a bar act with.
interface BarContext {
  // Whether focus is on the bar itself, rather than on something inside it.
  own: boolean;
  keys: BarKeys;
  focus: Pick<KeyboardFocus, "toBarBy" | "toFileBy" | "toSidebarFrom">;
  controls: Pick<Controls, "press">;
}

// Moves focus on through the view's bars, a bar or a file at a time.
function moving(by: "toBarBy" | "toFileBy", step: 1 | -1) {
  return ({ keys, focus }: BarContext): boolean => {
    focus[by](keys.at, step);

    return true;
  };
}

// Does what the bar does with the handler, if it does anything.
function calling(handler: "onInto" | "onMore" | "onMoreFile" | "onReviewed") {
  return ({ keys }: BarContext): boolean => {
    keys[handler]?.();

    return keys[handler] !== undefined;
  };
}

// Runs the action of the bars' the command runs.
function running(command: ActionCommand) {
  return ({ own, keys, controls }: BarContext): boolean =>
    runsAction(command, own) && runShortcut(command, keys.bars, controls);
}

// What each command does with focus in a bar, and whether it does anything.
const barCommands: Record<CommandIn<"bar">, (bar: BarContext) => boolean> = {
  down: moving("toBarBy", 1),
  up: moving("toBarBy", -1),
  fileDown: moving("toFileBy", 1),
  fileUp: moving("toFileBy", -1),
  out: ({ keys, focus }) => {
    focus.toSidebarFrom(keys.file);

    return true;
  },
  into: calling("onInto"),
  more: calling("onMore"),
  moreFile: calling("onMoreFile"),
  reviewed: calling("onReviewed"),
  stage: running("stage"),
  discard: running("discard"),
  stageFile: running("stageFile"),
  discardFile: running("discardFile"),
};

// Does what the command does with focus in the bar, and says whether it did anything: moves focus
// on through the view's bars, or back to the file's row, runs the bars' actions, or what `onInto`,
// `onMore`, `onMoreFile` or `onReviewed` does.
export function barCommand(
  command: CommandIn<"bar">,
  own: boolean,
  keys: BarKeys,
  focus: BarContext["focus"],
  controls: BarContext["controls"],
): boolean {
  return barCommands[command]({ own, keys, focus, controls });
}

// What a hunk's selected lines do with keys.
export interface LineKeys {
  kinds: readonly Kind[];
  // The lines selected.
  cursor: Cursor;
  // The lines' bar and their file's.
  bars: Bars;
  // Selects the lines, on the side, and shows the line it reaches.
  select: (cursor: Cursor) => void;
  // Moves the selection on past the hunk: to the next hunk, 1, or the one before, -1.
  onPast: (step: 1 | -1) => void;
  // Of the lines at the indices on the other side, the one level with the line the cursor reaches.
  level: (lines: readonly number[]) => number | undefined;
  // Clears the selection, leaving focus in the hunk's bar.
  onLeave: () => void;
  // Shows the unchanged lines above the hunk, or hides them, and shows the entire file, or only its
  // hunks.
  onMore: () => void;
  onMoreFile: () => void;
  // Marks the file as reviewed, or unmarks it, while it can be marked.
  onReviewed: (() => void) | undefined;
  // Starts a comment on the lines, where one can be on them.
  onComment: () => void;
}

// What keys in a hunk's selected lines act with.
interface LineContext {
  // Whether focus is on the hunk's bar itself, rather than on something inside it.
  own: boolean;
  keys: LineKeys;
  controls: Pick<Controls, "press">;
}

// Selects the line after the one the selection reaches, 1, or before it, -1, on its side, or past
// either end of the hunk, the next hunk's first line or the last of the one before.
function movingLines(step: 1 | -1) {
  return ({ keys }: LineContext): boolean => {
    const next = moved(keys.cursor, keys.kinds, step);

    if (next === undefined) {
      keys.onPast(step);
    } else {
      keys.select(next);
    }

    return true;
  };
}

// Selects one more line, 1, or one fewer, -1, within the hunk.
function extending(step: 1 | -1) {
  return ({ keys }: LineContext): boolean => {
    keys.select(extended(keys.cursor, keys.kinds, step));

    return true;
  };
}

// ← and →: side by side, select the line level with the one selected on the other side. ← from the
// old version's side, or inline, clears the selection.
function sideways(to: Side) {
  return ({ keys }: LineContext): boolean => {
    const { side } = keys.cursor;

    if (side === undefined || side === to) {
      if (to === "old") {
        keys.onLeave();
      }

      return true;
    }

    const line = keys.level(linesOn(keys.kinds, to));

    if (line !== undefined) {
      keys.select(at(line, to));
    }

    return true;
  };
}

// Runs the action of the bars' the command runs.
function runningOnLines(command: ActionCommand) {
  return ({ own, keys, controls }: LineContext): boolean =>
    runsAction(command, own) && runShortcut(command, keys.bars, controls);
}

// What each command does with focus in a hunk's bar while lines in it are selected, and whether it
// does anything.
const lineCommands: Record<CommandIn<"lines">, (lines: LineContext) => boolean> = {
  down: movingLines(1),
  up: movingLines(-1),
  extendDown: extending(1),
  extendUp: extending(-1),
  left: sideways("old"),
  right: sideways("new"),
  leave: ({ keys }) => {
    keys.onLeave();

    return true;
  },
  more: ({ keys }) => {
    keys.onMore();

    return true;
  },
  moreFile: ({ keys }) => {
    keys.onMoreFile();

    return true;
  },
  reviewed: ({ keys }) => {
    keys.onReviewed?.();

    return keys.onReviewed !== undefined;
  },
  comment: ({ keys }) => {
    keys.onComment();

    return true;
  },
  stage: runningOnLines("stage"),
  discard: runningOnLines("discard"),
  stageFile: runningOnLines("stageFile"),
  discardFile: runningOnLines("discardFile"),
};

// Does what the command does with focus in a hunk's bar while lines in it are selected, and says
// whether it did anything: moves the selection on, or extends it, crosses sides, clears it, shows
// more of the file, marks it as reviewed, comments on the lines, or runs the actions on them or on
// their file.
export function lineCommand(
  command: CommandIn<"lines">,
  own: boolean,
  keys: LineKeys,
  controls: LineContext["controls"],
): boolean {
  return lineCommands[command]({ own, keys, controls });
}
