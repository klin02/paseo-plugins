import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { memo, useContext, useId, useMemo, useSyncExternalStore } from "react";
import { StyleSheet } from "react-native";

import type { diffRpc } from "../shared/diff";
import { ActionButtons } from "./action-buttons";
import type { Controls } from "./actions";
import { barCommand, fileBarActions, hunkBarOf, lineBarOf, lineCommand } from "./bar-commands";
import type { NumberedFile } from "./comments";
import { KeyboardFocusContext } from "./focus";
import type { HunkEnd } from "./focus";
import { HunkBarContent } from "./hunk-buttons";
import { HunkFocus } from "./hunk-focus";
import type { FocusedHunk } from "./hunk-focus";
import { handled, heard } from "./key-events";
import { HunkHints } from "./key-strip";
import { useBarFocus, useKeys } from "./keyboard";
import { rangeOf, selectedCursor } from "./line-cursor";
import type { Cursor } from "./line-cursor";
import { enteredAt, selectCursor } from "./line-keys";
import type { LinePage } from "./line-keys";
import type { RunShown } from "./lines";
import type { PointedHunk } from "./pointed";
import { hunkRevealed } from "./reveal";
import { unchangedAction } from "./runs";
import { fileId, lineId } from "./selection";
import type { LineRange } from "./selection";
import { whileShown } from "./shown";
import type { Focus } from "./side-by-side";
import { clearSelection, nearestLevel, selectedNow, selectLines } from "./text-selection";
import { afterRender, onMac, useInsetFocusRing, useStuckAt } from "./web";

function useStyles(theme: PluginTheme) {
  return useMemo(
    () =>
      StyleSheet.create({
        // As tall as a file's bar, in the diff's background rather than one of its own, so it breaks
        // the diff up no more than the line across it does, as Linear's PR review separates hunks.
        // Opaque, and over the hunk's lines, since it stays over them as they scroll under it.
        bar: {
          zIndex: 1,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 12,
          paddingVertical: 6,
          backgroundColor: theme.colors.surface0,
        },
      }),
    [theme],
  );
}

interface HunkBarProps extends FocusedHunk {
  hunk: RpcOutput<typeof diffRpc>["hunks"][number];
  // The view's id.
  view: string;
  version: string;
  // The version of the file's diff its file's bar shows, which the file's actions act on.
  fileVersion: string;
  // Its file, with how the review numbers its lines, or undefined while they can't be commented on.
  commented: NumberedFile | undefined;
  selection: LineRange | undefined;
  // Which side has focus, side by side.
  sides: Focus | undefined;
  // Which of the diff's hunks the pointer is over.
  pointed: PointedHunk;
  controls: Controls;
  // Whether the view shows the entire file, rather than only its hunks.
  entire: boolean;
  // How many unchanged lines are before the hunk, after the hunk before it, and how they show.
  unchanged: number;
  unchangedShown: RunShown;
  // Whether any of the file's lines, shown or not, are above the hunk, which the line across the bar
  // separates it from: the first hunk's bar has none where it starts the file, as only its file's
  // bar is above it.
  separates: boolean;
  // Called with the hunk's index.
  onToggleEntire: (hunk: number) => void;
  // Shows or hides the run of unchanged lines above the hunk, as the action says, with the hunk's
  // index.
  onUnchanged: (hunk: number, action: "open" | "close" | undefined) => void;
  // Hears the height of the diff's first hunk's bar, which every hunk's bar has. Only that one is
  // measured: measuring each bar would read the page's layout once for each of a diff's hunks.
  onHeight: (height: number) => void;
  // Called with the hunk's index just before an action on the hunk runs.
  onRun: (hunk: number) => void;
  // Scrolls the view to show the line with the id.
  onReveal: (line: string) => void;
  // Called with its file's index just before one of the bar's shortcuts runs an action on the file.
  onFileRun: ((fileIndex: number) => void) | undefined;
  // Marks its file as reviewed, or unmarks it, while it can be marked.
  onReviewed: (() => void) | undefined;
  // How far below the top of the view the bar stays while the hunk's lines scroll under it, while
  // they scroll with the view's other diffs, whose view keeps only the files' bars at its top.
  stuckBelow: number | undefined;
  theme: PluginTheme;
}

// Selects the hunk's lines from the keyboard: on their side, which then has focus, side by side,
// showing the line the selection reaches, and telling the hunk's lines, which show what acts on
// them. The lines selected are the page's text selection's, which keys move or the pointer does.
function useLineSelection({
  hunk,
  index,
  fileIndex,
  view,
  sides,
  requests,
  onReveal,
}: Pick<
  HunkBarProps,
  "hunk" | "index" | "fileIndex" | "view" | "sides" | "requests" | "onReveal"
>) {
  const kinds = useMemo(() => hunk.lines.map(({ kind }) => kind), [hunk.lines]);
  const container = fileId(view, fileIndex);

  const page: LinePage = {
    select: (anchor, head) => {
      selectLines(container, index, anchor, head);
    },
    // Once the view shows the line the selection reaches, the hunk's lines show what acts on them
    // there.
    reveal: (line) => {
      onReveal(lineId(container, index, line));
      requests.show(index, { head: line });
    },
    afterRender,
  };

  function select(next: Cursor): void {
    selectCursor(next, sides, page);
  }

  return {
    kinds,
    select,
    // The lines selected in the hunk now, if any.
    now: () => selectedCursor(selectedNow(view), fileIndex, index, sides?.side),
    enter: (end: HunkEnd | "changed") => {
      const next = enteredAt(end, kinds, sides);

      if (next !== undefined) {
        select(next);
      }
    },
    leave: clearSelection,
  };
}

// A line across the diff, with how many unchanged lines are left out before the hunk in its middle,
// which shows them, or once they show and the hunk is revealed, what hides them again. On its left,
// the toggle between the entire file and only its hunks, and on its right, the hunk's actions, both
// hidden until the hunk is revealed. The bar over its selected lines has their actions, which keys
// here press too. Keys move focus to the bar itself, and in it move focus on through the view's
// bars, or back to its file's row, run the hunk's actions or its file's, mark its file as reviewed,
// show or hide the unchanged lines above the hunk, or the entire file, and select its lines and
// move the selection on, while the actions they run act on the lines, or start a comment on them.
// Once an action on the hunk or
// its lines runs with focus in it, focus moves on with the view, and once one on its file does, to
// the first hunk of the file that takes the file's place.
function BarOfHunk(props: HunkBarProps): ReactElement {
  const {
    hunk,
    index,
    version,
    fileVersion,
    file,
    fileIndex,
    view,
    selection,
    pointed,
    requests,
    controls,
    entire,
    unchanged,
    unchangedShown,
    separates,
    onToggleEntire,
    onUnchanged,
    onHeight,
    onRun,
    onFileRun,
    onReviewed,
    onShow,
    stuckBelow,
    theme,
  } = props;

  const styles = useStyles(theme);
  const { focused, handlers } = useBarFocus();

  // Only the pointer coming over the hunk, or leaving it, renders the bar again.
  const pointedAt = useSyncExternalStore(pointed.subscribe, () =>
    pointed.hunk() === index ? index : undefined,
  );

  const revealed = hunkRevealed(index, pointedAt, focused, selection?.hunk);
  const id = useId();
  const focus = useContext(KeyboardFocusContext);
  const lines = useLineSelection(props);

  useStuckAt(id, stuckBelow);
  useInsetFocusRing(id);

  // Called just before an action on the hunk or its lines runs.
  function holdFocus(): void {
    if (focused) {
      focus.hold([fileIndex, index]);
    }
  }

  function toggleEntire(): void {
    onToggleEntire(index);
  }

  function toggleUnchanged(): void {
    onUnchanged(index, unchangedAction(unchanged, unchangedShown));
  }

  const hunkBar = hunkBarOf(file, { version, index, hunk }, () => {
    holdFocus();
    onRun(index);
  });

  // The file's bar's buttons, which their shortcuts press from here too. Focus then moves to the
  // first hunk in the place of the file's first.
  const fileBar = fileBarActions(file, { version: fileVersion }, () => {
    focus.hold([fileIndex, 0]);
    onFileRun?.(fileIndex);
  });

  // Keys act on the hunk's selected lines while it has any, and else on the hunk.
  useKeys(id, (event, own) => {
    const cursor = lines.now();

    if (cursor === undefined) {
      return handled(heard("bar", event, onMac()), (command) =>
        barCommand(
          command,
          own,
          {
            file,
            at: [fileIndex, index],
            bars: { part: hunkBar, file: fileBar },
            onInto: () => {
              lines.enter("changed");
            },
            onMore: toggleUnchanged,
            onMoreFile: toggleEntire,
            onReviewed,
          },
          focus,
          controls,
        ),
      );
    }

    const keyedBar = lineBarOf(
      file,
      { version, index, hunk },
      rangeOf(cursor, fileIndex, index),
      holdFocus,
    );

    return handled(heard("lines", event, onMac()), (command) =>
      lineCommand(
        command,
        own,
        {
          kinds: lines.kinds,
          cursor,
          bars: { part: keyedBar, file: fileBar },
          select: lines.select,
          onPast: (step) => {
            focus.toLinesBy([fileIndex, index], step);
          },
          level: (shown) => nearestLevel(fileId(view, fileIndex), index, cursor.head, shown),
          onLeave: lines.leave,
          onMore: toggleUnchanged,
          onMoreFile: toggleEntire,
          onReviewed,
          onComment: () => {
            requests.comment(index);
          },
        },
        controls,
      ),
    );
  });

  return (
    <HunkFocus
      nativeID={id}
      index={index}
      file={file}
      fileIndex={fileIndex}
      requests={requests}
      onShow={onShow}
      lines={lines}
      style={styles.bar}
      onLayout={
        index === 0
          ? whileShown(({ height }) => {
              onHeight(height);
            })
          : undefined
      }
      {...handlers}
      {...pointed.pointer(index)}
    >
      <HunkHints focused={focused} {...props} />
      <HunkBarContent
        entire={entire}
        revealed={revealed}
        unchanged={unchanged}
        unchangedShown={unchangedShown}
        separates={separates}
        onToggle={toggleEntire}
        onUnchanged={toggleUnchanged}
        theme={theme}
      >
        <ActionButtons
          {...hunkBar}
          level="part"
          place="bar"
          controls={controls}
          hidden={!revealed}
          color={theme.colors.foreground}
          theme={theme}
        />
      </HunkBarContent>
    </HunkFocus>
  );
}

// Rendered again only once what it's rendered with changes, as the text selection reaching into its
// hunk or leaving it does, or the pointer coming over the hunk or leaving it, and not as they change
// in other hunks.
export const HunkBar = memo(BarOfHunk);
