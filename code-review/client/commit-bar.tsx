import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";

import { useBarStyles } from "./commit-bar-styles";
import type { BarStyles } from "./commit-bar-styles";
import { dateStyle, factsOf, sinceReviewLabel, titled } from "./commit-details";
import type { Between } from "./committed-files";
import type { SelectedCommit } from "./comparison";
import { totalsOf } from "./counts";
import type { DiffQueriesOf } from "./diff-queries";
import { IconButton } from "./icon-button";
import { notice } from "./notice";

const dateFormat = new Intl.DateTimeFormat(undefined, dateStyle);

// Paseo sets its UI font on everything in the app but what's marked data-pmono.
const paseoMonospace = { pmono: "" };

const minute = 60 * 1000;

// The time, in milliseconds since 1970, as of when the component first showed, and then of each
// minute after.
function useMinutes(): number {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, minute);

    return () => {
      clearInterval(timer);
    };
  }, []);

  return now;
}

interface TotalsProps {
  between: Between;
  countsQuery: DiffQueriesOf["countsQuery"];
  styles: BarStyles;
}

// How many files the diff between the commits changes, and lines it adds and removes, once they're
// counted.
export function Totals({ between, countsQuery, styles }: TotalsProps): ReactElement | null {
  const counts = useQuery(countsQuery(between));

  if (counts.data === undefined) {
    return null;
  }

  const { files, lines } = totalsOf(counts.data);

  return (
    <Text style={styles.value}>
      {files}
      {lines !== undefined && (
        <Text style={styles.lines}>
          {" "}
          <Text style={styles.added}>{lines.added}</Text>{" "}
          <Text style={styles.removed}>{lines.removed}</Text>
        </Text>
      )}
    </Text>
  );
}

interface CopyHashProps {
  hash: string;
  styles: BarStyles;
  theme: PluginTheme;
}

// The commit's hash, with a button that copies it and then, for a moment, says it has, after it,
// where nothing covers it.
function CopyHash({ hash, styles, theme }: CopyHashProps): ReactElement {
  const toast = useToast();
  // The hash last copied, while the button says it's copied.
  const [copied, setCopied] = useState<string>();
  const copiedNotice = useMemo(() => notice(setCopied), []);

  useEffect(() => copiedNotice.dispose, [copiedNotice]);

  const saysCopied = copied === hash;

  const copy = useMutation({
    mutationFn: copyText,
    onSuccess: (_, copiedHash) => {
      copiedNotice.show(copiedHash);
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  return (
    <>
      <Text selectable style={styles.value}>
        {hash}
      </Text>
      <IconButton
        label="Copy commit hash"
        name="Copy commit hash"
        icon={saysCopied ? "Check" : "Copy"}
        onPress={() => {
          copy.mutate(hash);
        }}
        style={styles.copy}
        theme={theme}
      />
      <Text accessibilityLiveRegion="polite" style={styles.copied}>
        {saysCopied ? "Copied" : ""}
      </Text>
    </>
  );
}

interface FactProps {
  label: string;
  styles: BarStyles;
  children: ReactNode;
}

// A row of the facts under a commit's message, or a range's commits: the label, and what it says,
// after it.
export function Fact({ label, styles, children }: FactProps): ReactElement {
  return (
    <View role="group" accessibilityLabel={label} style={styles.fact}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

interface CommitBarProps {
  commit: SelectedCommit;
  countsQuery: DiffQueriesOf["countsQuery"];
  theme: PluginTheme;
}

// The commit selected, above its files' diffs: its whole message, in the diff's font, with its
// subject in bold and the trailers at its end dimmed, and under it, one to a row, its author, when it was written, and
// committed where that reads differently, a merge commit's parents, how much it changes, and its
// hash.
export function CommitBar({ commit, countsQuery, theme }: CommitBarProps): ReactElement {
  const styles = useBarStyles(theme);
  const now = useMinutes();
  const { subject, rest } = titled(commit);

  return (
    <View role="group" accessibilityLabel={`Commit ${commit.short}`} style={styles.bar}>
      <View dataSet={paseoMonospace}>
        <Text selectable style={styles.message}>
          <Text style={styles.subject}>{subject}</Text>
          {rest}
          <Text style={styles.trailers}>{commit.trailers}</Text>
        </Text>
      </View>
      <View style={styles.facts}>
        {factsOf(commit, now, dateFormat).map(({ label, value }) => (
          <Fact key={label} label={label} styles={styles}>
            <Text selectable style={styles.value}>
              {value}
            </Text>
          </Fact>
        ))}
        <Fact label="Changed" styles={styles}>
          <Totals
            between={{ from: commit.parent, to: commit.hash }}
            countsQuery={countsQuery}
            styles={styles}
          />
        </Fact>
        <Fact label="Hash" styles={styles}>
          <CopyHash hash={commit.hash} styles={styles} theme={theme} />
        </Fact>
      </View>
    </View>
  );
}

interface RangeBarProps {
  // What it says.
  range: string;
  // What it's called.
  label?: string;
  theme: PluginTheme;
}

// Which commits the files under it are the files of, above their diffs, while no commit is selected:
// in a bar as a commit's is, so the head's changes and what's new on the base aren't taken for
// each other.
export function RangeBar({ range, label = "Commits shown", theme }: RangeBarProps): ReactElement {
  const styles = useBarStyles(theme);

  return (
    <View role="group" accessibilityLabel={label} style={styles.bar}>
      <Text selectable style={styles.range}>
        {range}
      </Text>
    </View>
  );
}

interface SinceReviewBarProps {
  // When the review was sent, in milliseconds since 1970.
  sent: number;
  theme: PluginTheme;
}

// Which review the files under it changed since, above their diffs, by when it was sent.
export function SinceReviewBar({ sent, theme }: SinceReviewBarProps): ReactElement {
  const now = useMinutes();

  return (
    <RangeBar range={sinceReviewLabel(sent, now, dateFormat)} label="Changes shown" theme={theme} />
  );
}
