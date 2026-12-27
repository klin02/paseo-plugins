import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { Text, View } from "react-native";

import { Fact, Totals } from "./commit-bar";
import { useBarStyles } from "./commit-bar-styles";
import { againstOf, commitsNamed, rangeTitle } from "./commit-details";
import { commitLabel } from "./commit-lists";
import { rangeBetween } from "./committed-files";
import type { SelectedRange } from "./comparison";
import type { DiffQueriesOf } from "./diff-queries";

// Paseo sets its UI font on everything in the app but what's marked data-pmono.
const paseoMonospace = { pmono: "" };

interface CommitsBarProps {
  commits: SelectedRange;
  countsQuery: DiffQueriesOf["countsQuery"];
  theme: PluginTheme;
}

// The range of commits selected, above its files' diffs: how many it is, and from which commit to
// which, each of its commits, the newest first, as many as it names, and under them, one to a row,
// the commit its diffs go from, and how much it changes.
export function CommitsBar({ commits, countsQuery, theme }: CommitsBarProps): ReactElement {
  const styles = useBarStyles(theme);
  const { named, others } = commitsNamed(commits);
  const { label, value } = againstOf(commits);

  return (
    <View role="group" accessibilityLabel={rangeTitle(commits)} style={styles.bar}>
      <Text selectable style={[styles.range, styles.subject]}>
        {rangeTitle(commits)}
      </Text>
      <View role="list" accessibilityLabel="Commits" style={styles.commits}>
        {named.map((commit) => (
          <View key={commit.hash} role="listitem" dataSet={paseoMonospace}>
            <Text selectable numberOfLines={1} style={styles.commit}>
              {commitLabel(commit)}
            </Text>
          </View>
        ))}
        {others === undefined ? null : <Text style={styles.value}>{others}</Text>}
      </View>
      <View style={styles.facts}>
        <Fact label={label} styles={styles}>
          <Text selectable style={styles.value}>
            {value}
          </Text>
        </Fact>
        <Fact label="Changed" styles={styles}>
          <Totals between={rangeBetween(commits)} countsQuery={countsQuery} styles={styles} />
        </Fact>
      </View>
    </View>
  );
}
