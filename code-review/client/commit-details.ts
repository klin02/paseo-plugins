import { agoLabel } from "./ago";
import { agoOf } from "./commit-lists";
import type { SelectedCommit, SelectedRange } from "./comparison";

// How the bar of a commit dates it: its day and its time to the minute, in the user's locale, as
// "1 Dec 2026, 16:38".
export const dateStyle: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

// The commit's message without the trailers at its end, which its bar dims after it.
function untrailed({ message, trailers }: Pick<SelectedCommit, "message" | "trailers">): string {
  return message.slice(0, message.length - trailers.length);
}

// A commit's message without its trailers, as its bar shows it: its subject, which the bar has in
// bold, and the rest of it.
interface Titled {
  subject: string;
  rest: string;
}

// The commit's message without its trailers, as its bar shows it: its subject, the paragraph it
// starts with, as git has it, which the bar has in bold, as `git log` and GitHub set a commit's
// title apart, and the rest of it, from the blank line after the subject.
export function titled(commit: Pick<SelectedCommit, "message" | "trailers">): Titled {
  const text = untrailed(commit);
  const end = text.indexOf("\n\n");
  const subject = end === -1 ? text : text.slice(0, end);

  return { subject, rest: text.slice(subject.length) };
}

// A fact the bar of a commit lists under its message, after its label.
export interface Fact {
  label: string;
  value: string;
}

// What the bar of a commit says of its parents: which of a merge commit's its files show from, and
// that a commit without one is a root commit. Nothing of one with a single parent.
function parentsOf(parents: readonly string[]): Fact[] {
  const [first, ...others] = parents;
  const last = others.pop();

  if (first === undefined) {
    return [{ label: "Parents", value: "None, a root commit" }];
  }

  return last === undefined
    ? []
    : [
        {
          label: "Parents",
          value: `${[first, ...others].join(", ")} and ${last}, diffed against ${first}`,
        },
      ];
}

// The facts the bar of a commit lists under its message, one to a row: its author, and when it was
// written, by its author date, with how long ago as of `now`, in milliseconds since 1970; when it
// was committed, where that reads differently, as once it's rebased or amended; and its parents,
// where it has none or more than one. The two dates are labelled as a pair, as
// `git log --format=fuller` labels them AuthorDate and CommitDate.
export function factsOf(
  commit: Pick<SelectedCommit, "author" | "authored" | "committed" | "parents">,
  now: number,
  format: Intl.DateTimeFormat,
): Fact[] {
  const written = format.format(commit.authored * 1000);
  const committed = format.format(commit.committed * 1000);

  return [
    { label: "Author", value: commit.author },
    { label: "Authored", value: `${written} · ${agoOf(commit.authored, now)}` },
    ...(committed === written ? [] : [{ label: "Committed", value: committed }]),
    ...parentsOf(commit.parents),
  ];
}

// What the bar of a range of commits says it is: how many commits, from the oldest end to the
// newest.
export function rangeTitle({ older, newer, commits }: SelectedRange): string {
  return `${commits.length} commits, ${older.short} to ${newer.short}`;
}

// How many of a range's commits its bar names at most.
const mostNamed = 10;

// The commits of a range that its bar names, and what it says of how many others there are, where
// there are others.
interface CommitsNamed {
  named: SelectedRange["commits"];
  others: string | undefined;
}

// The commits of a range that its bar names, the newest first, as many as it names at most.
export function commitsNamed({ commits }: Pick<SelectedRange, "commits">): CommitsNamed {
  const others = commits.length - mostNamed;

  return {
    named: commits.slice(0, mostNamed),
    others: others > 0 ? `and ${others} more` : undefined,
  };
}

// What the bar of a range says its diffs go from: its oldest end's first parent, or nothing, where
// that's a root commit.
export function againstOf({ older, parent }: Pick<SelectedRange, "older" | "parent">): Fact {
  return {
    label: "Against",
    value:
      parent === null
        ? `Nothing, as ${older.short} is a root commit`
        : `${parent.short}, just before ${older.short}`,
  };
}

// What the bar over the changes since the last review says: when the review was sent, in
// milliseconds since 1970, and how long ago that is as of `now`.
export function sinceReviewLabel(sent: number, now: number, format: Intl.DateTimeFormat): string {
  return `Since the review sent ${format.format(sent)} · ${agoLabel(now - sent)}`;
}
