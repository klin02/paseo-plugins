import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useContext, useLayoutEffect, useRef } from "react";
import { View } from "react-native";

import type { Controls } from "./actions";
import { headingSelected, headingSelects } from "./commit-keys";
import { lastBefore } from "./commit-lists";
import type { ListedSection } from "./commit-lists";
import { selectedRows } from "./commit-range";
import { ChangesRow, CommitRow, MoreRow } from "./commit-rows";
import type { OnCommitKey, OnCommitPress } from "./commit-rows";
import { useCommitStyles } from "./commit-styles";
import { KeyboardFocusContext } from "./focus";
import type { SectionName } from "./groups";
import { restingView } from "./keyboard";
import { sinceReviewText, uncommittedText } from "./selecting";
import { GroupHeading } from "./sidebar-rows";
import type { StopHandlers } from "./sidebar-rows";
import { sinceReviewRow, uncommittedRow } from "./sidebar-stops";
import { useStyles } from "./sidebar-styles";
import type { Selected } from "./tab-state";

interface CommitSectionProps extends ListedSection {
  // Whether its heading is what's selected, so Files lists all its commits' files.
  open: boolean;
  onOpen: () => void;
  // The hashes of the commits selected in it, if any are.
  selected: ReadonlySet<string>;
  expanded: boolean;
  onToggle: () => void;
  stops: CommitStops;
  controls: Controls;
  theme: PluginTheme;
}

// A group of commits: its heading, which shows all its commits' files, and while it's expanded,
// its commits' rows, the newest first, and the row that lists more of them, while it has more.
// Once that row lists more with focus in it, focus moves to the commit above them, from which ↓
// moves on to the first of them.
function CommitSection({
  section,
  commits,
  changed,
  more,
  readAt,
  onMore,
  open,
  onOpen,
  selected,
  expanded,
  onToggle,
  stops,
  controls,
  theme,
}: CommitSectionProps): ReactElement {
  const styles = useStyles(theme);
  const commitStyles = useCommitStyles(theme);
  const focus = useContext(KeyboardFocusContext);
  // How many commits it listed as it was asked for more, until it lists more.
  const asked = useRef<number>(undefined);
  const moreFocused = useRef(false);

  useLayoutEffect(() => {
    const last = lastBefore(commits, asked.current);

    if (last !== undefined) {
      asked.current = undefined;

      if (moreFocused.current) {
        focus.toStop({ group: section.group, path: last.hash });
      }
    }
  }, [commits, focus, section.group]);

  return (
    <View style={styles.group}>
      <GroupHeading
        group={{ name: section.group, title: section.title, heading: section.heading }}
        shows="committed"
        files={undefined}
        open={open}
        selects={headingSelects(section.group)}
        onOpen={onOpen}
        expanded={expanded}
        onToggle={onToggle}
        onHeadingKey={stops.onHeadingKey}
        onHold={stops.onHold}
        controls={controls}
        styles={styles}
        theme={theme}
      />
      <View accessibilityRole="list" accessibilityLabel={section.heading}>
        {commits.map((commit) => (
          <CommitRow
            key={commit.hash}
            group={section.group}
            commit={commit}
            files={changed.get(commit.hash)}
            pushedTo={section.pushed?.name}
            selected={selected.has(commit.hash)}
            ranged={selected.size > 1 && selected.has(commit.hash)}
            now={readAt}
            onSelect={stops.onCommitPress}
            onCommitKey={stops.onCommitKey}
            styles={styles}
            commitStyles={commitStyles}
          />
        ))}
        {more ? (
          <MoreRow
            group={section.group}
            onMore={() => {
              asked.current = commits.length;
              onMore();
            }}
            onFocused={(focused) => {
              moreFocused.current = focused;
            }}
            onCommitKey={stops.onCommitKey}
            styles={styles}
            commitStyles={commitStyles}
          />
        ) : null}
      </View>
    </View>
  );
}

// What the commits' groups' headings and rows hear things with.
export interface CommitStops extends Pick<StopHandlers, "onHeadingKey" | "onHold"> {
  onCommitKey: OnCommitKey;
  onCommitPress: OnCommitPress;
}

interface CommitSectionsProps {
  // How many files the uncommitted changes change, while Commits has their row: while the head is
  // the worktree.
  uncommitted: number | undefined;
  // How many files changed since the last review, while Commits has the row of those changes.
  sinceReview: number | undefined;
  sections: readonly ListedSection[];
  // What's selected, once the tab has started with something, and what selects something else.
  selected: Selected | undefined;
  onSelect: (selected: Selected) => void;
  collapsed: readonly SectionName[];
  onToggle: (group: SectionName) => void;
  stops: CommitStops;
  controls: Controls;
  theme: PluginTheme;
}

// What Commits lists, with all the room under the bar, which scrolls on its own: the row of the
// uncommitted changes, while the head is the worktree, and under it, that of the changes since the
// last review, once there's been one, and the groups of commits. Each row selects its changes, a
// group's heading all its commits, and a commit's row the commit, or with Shift, the commits from the
// one selected to it, and Files lists what's selected.
export function CommitSections({
  uncommitted,
  sinceReview,
  sections,
  selected,
  onSelect,
  collapsed,
  onToggle,
  stops,
  controls,
  theme,
}: CommitSectionsProps): ReactElement {
  const styles = useStyles(theme);
  const commitStyles = useCommitStyles(theme);

  return (
    <ScrollView
      {...restingView}
      style={commitStyles.pane}
      contentContainerStyle={commitStyles.groups}
    >
      {uncommitted === undefined ? null : (
        <View style={commitStyles.changes}>
          <ChangesRow
            stop={uncommittedRow}
            text={uncommittedText(uncommitted)}
            selected={selected === "uncommitted"}
            onSelect={() => {
              onSelect("uncommitted");
            }}
            onCommitKey={stops.onCommitKey}
            styles={styles}
            commitStyles={commitStyles}
          />
          {sinceReview === undefined ? null : (
            <ChangesRow
              stop={sinceReviewRow}
              text={sinceReviewText(sinceReview)}
              selected={selected === "sinceReview"}
              onSelect={() => {
                onSelect("sinceReview");
              }}
              onCommitKey={stops.onCommitKey}
              styles={styles}
              commitStyles={commitStyles}
            />
          )}
        </View>
      )}
      {sections.map((listed) => (
        <CommitSection
          key={listed.section.group}
          {...listed}
          open={headingSelected(listed.section.group, selected)}
          onOpen={() => {
            onSelect(headingSelects(listed.section.group));
          }}
          selected={selectedRows(selected, listed)}
          expanded={!collapsed.includes(listed.section.group)}
          onToggle={() => {
            onToggle(listed.section.group);
          }}
          stops={stops}
          controls={controls}
          theme={theme}
        />
      ))}
    </ScrollView>
  );
}
