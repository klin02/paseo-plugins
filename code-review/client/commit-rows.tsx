import type { ReactElement } from "react";
import { memo, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { ListedCommit } from "../shared/comparison";
import { rowDates, writtenOn } from "./commit-dates";
import type { CommitKeys } from "./commit-keys";
import { commitLabel } from "./commit-lists";
import type { CommitStyles } from "./commit-styles";
import { changedBadge } from "./counts";
import { KeyboardFocusContext } from "./focus";
import type { CommitGroup } from "./groups";
import { hintsIn } from "./key-hints";
import { Hinted } from "./key-strip";
import { useCommands } from "./keyboard";
import type { CommandIn } from "./keymap";
import { lookOf } from "./reveal";
import { Unpushed } from "./row-marks";
import { withShift } from "./shift";
import { moreCommits } from "./sidebar-stops";
import type { ChangesStop } from "./sidebar-stops";
import type { SidebarStyles } from "./sidebar-styles";
import { onMac } from "./web";

// What a row of Commits hears keys with: a commit's, the one that lists more, or a row of the
// worktree's changes.
export type OnCommitKey = (
  command: CommandIn<"commit">,
  row: CommitKeys,
  repeat: boolean,
) => boolean;

// What hears a commit's row pressed, with Shift or without.
export type OnCommitPress = (group: CommitGroup, hash: string, shift: boolean) => void;

// Whether focus is in a row, and what hears it come and go.
function useRowFocus() {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);

  return {
    focused,
    revealed: focused || hovered,
    handlers: {
      onFocus: () => {
        setFocused(true);
      },
      onBlur: () => {
        setFocused(false);
      },
      onHoverIn: () => {
        setHovered(true);
      },
      onHoverOut: () => {
        setHovered(false);
      },
    },
  };
}

// What commits' rows date them with, in the user's locale and time zone.
const dates = rowDates();

interface CommitRowProps {
  group: CommitGroup;
  commit: ListedCommit;
  // How many files it changes, once that's counted.
  files: number | undefined;
  // The name of the remote branch the head is pushed to, if there's one.
  pushedTo: string | undefined;
  // Whether it's what's selected in Commits, or one of the commits that are, and whether there are
  // others.
  selected: boolean;
  ranged: boolean;
  // When the rows were rendered, in milliseconds since 1970.
  now: number;
  onSelect: OnCommitPress;
  onCommitKey: OnCommitKey;
  styles: SidebarStyles;
  commitStyles: CommitStyles;
}

// A commit's row, as Sublime Merge's list of commits has one: its subject, with how many files it
// changes at the line's end, where that's more than one, after a mark where the remote branch the
// head is pushed to hasn't it, and under it, smaller, dimmed and in italics, its author's name, with
// when it was written at the line's end, so the subject has the row's width, as narrow as the
// sidebar starts. Pressed, it selects the commit, so Files lists its files, or with Shift, the
// commits from the one selected to it. With focus in it, keys move focus on through Commits, or
// select more commits with Shift, → moves it into the diffs of the files of what's selected, and
// Escape selects COMMITS's heading, or of several commits selected, just this one.
function RowOfCommit({
  group,
  commit,
  files,
  pushedTo,
  selected,
  ranged,
  now,
  onSelect,
  onCommitKey,
  styles,
  commitStyles,
}: CommitRowProps): ReactElement {
  const stop = useMemo(() => ({ group, path: commit.hash }), [group, commit.hash]);
  const { focused, revealed, handlers } = useRowFocus();
  const look = lookOf(selected, true, revealed);
  const id = useId();
  const focus = useContext(KeyboardFocusContext);
  const buttonRef = useRef<View>(null);

  useLayoutEffect(
    () =>
      focus.addRow(stop, {
        focus: () => {
          buttonRef.current?.focus();
        },
      }),
    [focus, stop],
  );

  useCommands(id, "commit", (command, _own, repeat) => onCommitKey(command, { stop }, repeat));

  const badge = changedBadge(files);

  return (
    <View role="listitem" nativeID={id}>
      <Hinted focused={focused} hints={() => hintsIn.commit(ranged, onMac())} />
      <Pressable
        ref={buttonRef}
        tabIndex={-1}
        accessibilityRole="button"
        accessibilityLabel={commitLabel(commit)}
        accessibilityState={{ selected }}
        style={[styles.row, commitStyles.commit, styles[look]]}
        onPress={(event) => {
          onSelect(group, commit.hash, withShift(event));
        }}
        {...handlers}
      >
        <View style={commitStyles.line}>
          <Text
            numberOfLines={1}
            style={[styles.path, commitStyles.subject, commitStyles.commitSubject]}
          >
            {commit.subject}
          </Text>
          <Unpushed unpushed={commit.unpushed} to={pushedTo} style={commitStyles.detail} />
          {badge === undefined ? null : (
            <Text style={[commitStyles.badge, selected && commitStyles.raisedBadge]}>{badge}</Text>
          )}
        </View>
        <View style={commitStyles.line}>
          <Text numberOfLines={1} style={commitStyles.author}>
            {commit.author}
          </Text>
          <Text style={commitStyles.written}>{writtenOn(commit.authored, now, dates)}</Text>
        </View>
      </Pressable>
    </View>
  );
}

// Rendered again only once what it's rendered with changes, as once it's selected, and not with
// each of the sidebar's renders.
export const CommitRow = memo(RowOfCommit);

interface MoreRowProps {
  group: CommitGroup;
  onMore: () => void;
  // Hears focus come to it and go.
  onFocused: (focused: boolean) => void;
  onCommitKey: OnCommitKey;
  styles: SidebarStyles;
  commitStyles: CommitStyles;
}

// The row after a group's commits, while it has more than it lists, which lists more of them. It
// takes focus as a commit's row does, and Enter presses it.
export function MoreRow({
  group,
  onMore,
  onFocused,
  onCommitKey,
  styles,
  commitStyles,
}: MoreRowProps): ReactElement {
  const stop = useMemo(() => ({ group, path: moreCommits }), [group]);
  const { focused, revealed, handlers } = useRowFocus();
  const id = useId();
  const focus = useContext(KeyboardFocusContext);
  const buttonRef = useRef<View>(null);

  useLayoutEffect(
    () =>
      focus.addRow(stop, {
        focus: () => {
          buttonRef.current?.focus();
        },
      }),
    [focus, stop],
  );

  useCommands(id, "commit", (command, _own, repeat) => onCommitKey(command, { stop }, repeat));

  return (
    <View role="listitem" nativeID={id}>
      <Hinted focused={focused} hints={() => hintsIn.moreCommits(onMac())} />
      <Pressable
        ref={buttonRef}
        tabIndex={-1}
        accessibilityRole="button"
        accessibilityLabel="Show more commits"
        style={[styles.row, styles[lookOf(false, false, revealed)]]}
        onPress={onMore}
        {...handlers}
        onFocus={() => {
          handlers.onFocus();
          onFocused(true);
        }}
        onBlur={() => {
          handlers.onBlur();
          onFocused(false);
        }}
      >
        <Text style={commitStyles.more}>Show more commits</Text>
      </Pressable>
    </View>
  );
}

interface ChangesRowProps {
  stop: ChangesStop;
  // What it says, and at its end, how many files its changes change, if any.
  text: { label: string; files: string | undefined };
  selected: boolean;
  onSelect: () => void;
  onCommitKey: OnCommitKey;
  styles: SidebarStyles;
  commitStyles: CommitStyles;
}

// A row of the worktree's changes, at the top of Commits: those uncommitted, or those since the last
// review, with how many files they change at its end, or that there are none. Pressed, it selects
// them, so Files lists them. With focus in it, keys move focus on through Commits, and → moves it
// into the diff of what's open of them.
export function ChangesRow({
  stop,
  text: { label, files },
  selected,
  onSelect,
  onCommitKey,
  styles,
  commitStyles,
}: ChangesRowProps): ReactElement {
  const { focused, revealed, handlers } = useRowFocus();
  const look = lookOf(selected, true, revealed);
  const id = useId();
  const focus = useContext(KeyboardFocusContext);
  const buttonRef = useRef<View>(null);

  useLayoutEffect(
    () =>
      focus.addRow(stop, {
        focus: () => {
          buttonRef.current?.focus();
        },
      }),
    [focus, stop],
  );

  useCommands(id, "commit", (command, _own, repeat) => onCommitKey(command, { stop }, repeat));

  return (
    <View nativeID={id}>
      <Hinted focused={focused} hints={() => hintsIn.uncommitted(onMac())} />
      <Pressable
        ref={buttonRef}
        tabIndex={-1}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        style={[styles.row, styles[look]]}
        onPress={onSelect}
        {...handlers}
      >
        <View style={commitStyles.line}>
          <Text numberOfLines={1} style={[styles.path, commitStyles.subject]}>
            {label}
          </Text>
          {files === undefined ? null : <Text style={commitStyles.detail}>{files}</Text>}
        </View>
      </Pressable>
    </View>
  );
}
