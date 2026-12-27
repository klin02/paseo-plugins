import type { PluginTheme } from "@getpaseo/plugin";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { memo, useContext, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text } from "react-native";

import type { Controls } from "./actions";
import { CommitBar, RangeBar, SinceReviewBar } from "./commit-bar";
import { CommitsBar } from "./commits-bar";
import { aboveFile, committedView, diffedFrom, fileViewKey, viewShows } from "./committed-files";
import type { Above, Committed } from "./committed-files";
import { DiffQueries } from "./diff-queries";
import type { DiffQueriesOf } from "./diff-queries";
import type { Layout } from "./diff-style";
import { FileDiff } from "./file-diff";
import { FontSizesContext } from "./fonts";
import { GroupDiff } from "./group-diff";
import type { Open, OpenFile } from "./groups";
import { openInView } from "./opened";
import type { CommittedShown } from "./opened";
import { DiffedFromContext } from "./review-context";
import { ButtonRoomContext } from "./sidebar-look";
import { SinceReviewContext } from "./since-review";
import type { Selected } from "./tab-state";
import { viewOf } from "./views";
import type { View } from "./views";

// What every view of what's open is shown with.
interface Shown {
  layout: Layout;
  queries: DiffQueriesOf;
  // The committed files, as the comparison has them, if it has any.
  committed: Committed | undefined;
  controls: Controls;
  theme: PluginTheme;
}

interface ReadAheadProps {
  query: DiffQueriesOf["fileQuery"];
  open: OpenFile;
  next: OpenFile | undefined;
}

// Reads the next file's diff, if there's one, as it first shows, once the open file's is read, so
// that it shows at once when the file opens, without slowing the open file's down. Read again only
// once a refresh has found it may have changed, and then once the open file's is read again.
function ReadAhead({ query, open, next }: ReadAheadProps): null {
  const queryClient = useQueryClient();
  const shown = useQuery({ ...query(open, false), enabled: false });
  const read = shown.isSuccess && !shown.isFetching;

  useEffect(() => {
    if (read && next !== undefined) {
      void queryClient.prefetchQuery({
        ...query(next, false),
        staleTime: Number.POSITIVE_INFINITY,
      });
    }
  }, [queryClient, query, read, next]);

  return null;
}

interface HintProps {
  text: string;
  theme: PluginTheme;
}

// What shows in place of a diff.
function Hint({ text, theme }: HintProps): ReactElement {
  const fonts = useContext(FontSizesContext);
  const room = useContext(ButtonRoomContext);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        hint: {
          padding: 16,
          paddingLeft: 16 + room,
          fontSize: fonts.text,
          color: theme.colors.foregroundMuted,
        },
      }),
    [theme, fonts, room],
  );

  return <Text style={styles.hint}>{text}</Text>;
}

interface AboveProps {
  above: Above;
  queries: DiffQueriesOf;
  theme: PluginTheme;
}

// Which changes the files are the files of, while no commits are selected: those since a review, or
// those of commits, while there are some.
function AboveChanges({ above: { reviewed, range }, theme }: Omit<AboveProps, "queries">) {
  if (reviewed !== undefined) {
    return <SinceReviewBar sent={reviewed.sent} theme={theme} />;
  }

  return range === undefined ? null : <RangeBar range={range} theme={theme} />;
}

// The bar of the range of commits selected, if one is, or else what says which changes the files are
// the files of.
function AboveSeveral({ above, queries, theme }: AboveProps): ReactElement {
  return above.commits === undefined ? (
    <AboveChanges above={above} theme={theme} />
  ) : (
    <CommitsBar commits={above.commits} countsQuery={queries.countsQuery} theme={theme} />
  );
}

// Above the committed files' diffs: the bar of the commit selected, or of the range of them, if
// either is, or of the review they changed since, or else what says which commits they're the files
// of, while there are some.
function AboveDiffs({ above, queries, theme }: AboveProps): ReactElement {
  return above.commit === undefined ? (
    <AboveSeveral above={above} queries={queries} theme={theme} />
  ) : (
    <CommitBar commit={above.commit} countsQuery={queries.countsQuery} theme={theme} />
  );
}

interface OpenFileDiffProps extends Shown {
  file: OpenFile;
  // The file that opens once the open file leaves its group, if any.
  next: OpenFile | undefined;
}

// The open file's diff, the same while it stays open, so neither its diff nor its hunks' bars are
// rendered again with each of the panel's renders, under the bar of the commit selected, for a
// committed file, if one is, or else what says which commits it's a file of.
function OpenFileDiff({
  file,
  next,
  queries,
  committed,
  layout,
  controls,
  theme,
}: OpenFileDiffProps): ReactElement {
  return (
    <>
      <FileDiff
        key={fileViewKey(file, committed)}
        query={queries.fileQuery}
        file={file}
        shows={viewShows(file.group, committed)}
        above={
          <AboveDiffs above={aboveFile(file.group, committed)} queries={queries} theme={theme} />
        }
        layout={layout}
        controls={controls}
        theme={theme}
      />
      <ReadAhead query={queries.fileQuery} open={file} next={next} />
    </>
  );
}

interface CommittedDiffProps extends Shown {
  open: Open;
  // The files selected, if files are.
  selected: readonly string[] | undefined;
  // What the sidebar's files are filtered by.
  filter: string;
}

// The diffs of the committed files, of those selected or of those the sidebar lists under the
// filter, as many as one view reads, under the bar of the commit selected, if one is, or else what
// says which commits they're the files of. That there are no changes, where the comparison can't be
// read.
function CommittedDiff({
  open,
  selected,
  filter,
  queries,
  committed,
  layout,
  controls,
  theme,
}: CommittedDiffProps): ReactElement {
  const { shown, left } = useMemo(
    () => committedView(committed, selected, filter),
    [committed, selected, filter],
  );

  return committed === undefined ? (
    <Hint text="No changes" theme={theme} />
  ) : (
    <GroupDiff
      key={`committed:${JSON.stringify([committed.view, selected])}`}
      shows={committed.selected}
      query={queries.committedGroupQuery(shown)}
      expanded={queries.expandedQuery}
      group="committed"
      open={open}
      filter=""
      empty={committed.empty}
      left={left}
      above={<AboveDiffs above={committed} queries={queries} theme={theme} />}
      layout={layout}
      controls={controls}
      theme={theme}
    />
  );
}

interface ShownDiffProps extends Shown {
  open: Open;
  // The file that opens once the open file leaves its group, if any.
  next: OpenFile | undefined;
  // What the sidebar's files are filtered by.
  filter: string;
}

interface OtherViewProps extends Omit<ShownDiffProps, "next"> {
  view: Exclude<View, { kind: "file" }>;
}

// The diffs of the files a group lists, or of the files selected in it, in one view.
function OtherView({ view, open, filter, ...shown }: OtherViewProps): ReactElement {
  const { queries, layout, controls, theme } = shown;

  return view.kind === "committed" ? (
    <CommittedDiff open={open} selected={view.selected} filter={filter} {...shown} />
  ) : (
    <GroupDiff
      key={view.key}
      query={queries.groupQuery(view.group, view.paths)}
      expanded={queries.expandedQuery}
      group={view.group}
      open={open}
      filter={view.filter}
      shows="uncommitted"
      layout={layout}
      controls={controls}
      theme={theme}
    />
  );
}

function ShownDiff({ open, next, filter, ...shown }: ShownDiffProps): ReactElement {
  const view = viewOf(open, filter);

  return view.kind === "file" ? (
    <OpenFileDiff file={view.file} next={next} {...shown} />
  ) : (
    <OtherView view={view} open={open} filter={filter} {...shown} />
  );
}

// What the view shows of what's open, as openInView has it: what it showed before, until the
// committed files read are those of what's selected in Commits.
function useOpenInView(open: Open | undefined, shown: CommittedShown): Open | undefined {
  const [before, setBefore] = useState(open);
  const now = openInView(open, shown, before);

  if (now !== before) {
    setBefore(now);
  }

  return now;
}

interface DiffViewProps extends Omit<ShownDiffProps, "open" | "queries"> {
  // The worktree's.
  directory: string;
  open: Open | undefined;
  // What's selected in Commits, once the tab has started with something.
  selected: Selected | undefined;
  // What shows while nothing is open.
  placeholder: string;
  // Whether diffs are read with whitespace changes hidden.
  hideWhitespace: boolean;
}

// The open file's diff, or the diffs of the files the open group lists or of the files selected,
// shown as the host's settings say, with whitespace changes hidden or not. Once something else is
// selected in Commits, what it showed stays until what's selected is read.
function ViewOfDiff({
  directory,
  open,
  selected,
  next,
  placeholder,
  hideWhitespace,
  ...shown
}: DiffViewProps): ReactElement {
  const now = useOpenInView(open, { committed: shown.committed, selected });

  return now === undefined ? (
    <Hint text={placeholder} theme={shown.theme} />
  ) : (
    <SinceReviewContext value={shown.committed?.reviewed}>
      <DiffedFromContext value={diffedFrom(shown.committed)}>
        <DiffQueries
          directory={directory}
          hideWhitespace={hideWhitespace}
          committed={shown.committed}
        >
          {(queries) => (
            <ShownDiff
              queries={queries}
              {...shown}
              open={now}
              next={now === open ? next : undefined}
            />
          )}
        </DiffQueries>
      </DiffedFromContext>
    </SinceReviewContext>
  );
}

// Rendered again only once what it's rendered with changes, and not each time the panel is, as for
// the sidebar's state or the panel's width.
export const DiffView = memo(ViewOfDiff);
