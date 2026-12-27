import { listable } from "./compared-model";
import type { Compared } from "./compared-model";
import type { Comparison } from "./comparison";
import { firstFile, reopened } from "./groups";
import type { Hidden, Open, OpenFile } from "./groups";
import { committedAway, seenAgain, seenOf, selectedOf } from "./selecting";
import type { Seen, Uncommitted } from "./selecting";
import type { Selected } from "./tab-state";

// What opens once the uncommitted changes are selected again: what was open in them, as far as they
// still list it, or else the first file they list, with what the sidebar hides hidden.
function uncommittedOpen(
  compared: Compared | undefined,
  hidden: Hidden,
  was?: Open,
): Open | undefined {
  return compared === undefined
    ? undefined
    : reopened(was, { ...listable(compared), committed: [] }, hidden);
}

// The first of the committed files the sidebar would list, with what it hides hidden.
function firstCommitted(compared: Compared, hidden: Hidden): OpenFile | undefined {
  return firstFile(listable(compared), hidden, ["committed"]);
}

// The worktree as seen now, with its uncommitted changes, once it's seen otherwise than before.
function seenAnew(
  uncommitted: Uncommitted,
  comparison: Comparison,
  before: Seen | undefined,
): Seen | undefined {
  const seen = seenOf(uncommitted, comparison);

  return seen === undefined || seenAgain(seen, before) ? undefined : seen;
}

// Whether COMMITS's heading is to be selected in place of the uncommitted changes, as the worktree
// is seen anew: they were selected, HEAD moved and left nothing uncommitted where something was,
// and the branch has commits, so the work shows committed where it showed uncommitted.
function committedSince(
  comparison: Comparison,
  { before, seen }: { before: Seen | undefined; seen: Seen },
  selected: Selected,
): boolean {
  return selected === "uncommitted" && committedAway(before, seen) && comparison.ahead > 0;
}

// What's selected in Commits as the panel shows what the tab compares, with what the tab is to
// change.
export interface SelectionNow {
  // What's selected, of what the tab keeps selected, once what it compares is read, as selecting it
  // shows at once, while its committed files are read.
  selected: Selected | undefined;
  // What the tab is to keep selected in place of what it keeps, if anything.
  keep: Selected | undefined;
  // The worktree as seen now, once it's seen otherwise than before.
  seen: Seen | undefined;
  // What's to open in place of what's open, once something is.
  opens: { open: Open | undefined } | undefined;
}

// What's selected in Commits, of what the tab keeps selected, with the worktree as seen before, and
// what the tab is to change: what's selected, to keep once it's something else, as once a tab
// starts with something, or picks a head without uncommitted changes, but nothing where the
// comparison can't be read, so that a tab starts once it can. Once HEAD moves and leaves nothing
// uncommitted while the uncommitted changes are selected, as once an agent commits them all,
// COMMITS's heading in their place, where the branch has commits, with the first committed file
// open, with what the sidebar hides hidden.
export function selectionNow(
  compared: Compared | undefined,
  kept: Selected | undefined,
  before: Seen | undefined,
  hidden: Hidden,
): SelectionNow {
  if (compared === undefined) {
    return { selected: kept, keep: undefined, seen: undefined, opens: undefined };
  }

  const { comparison, uncommitted } = compared;
  const selected = selectedOf(kept, comparison, uncommitted);

  if (comparison === undefined) {
    return { selected, keep: undefined, seen: undefined, opens: undefined };
  }

  const seen = seenAnew(uncommitted, comparison, before);

  if (seen !== undefined && committedSince(comparison, { before, seen }, selected)) {
    return { selected, keep: "commits", seen, opens: { open: firstCommitted(compared, hidden) } };
  }

  return { selected, keep: selected === kept ? undefined : selected, seen, opens: undefined };
}

// What's selected in Commits, what's open, and what was open in the uncommitted changes as something
// else was last selected.
export interface Selection<Kept extends Selected | undefined = Selected | undefined> {
  selected: Kept;
  open: Open | undefined;
  held: Open | undefined;
}

// What selecting something in Commits changes, of what's selected, with what the sidebar hides
// hidden: the uncommitted changes, unless they're selected, open what was open in them, as far as
// they still list it, or else the first file they list, and anything else opens all of what it
// shows, holding what was open in the uncommitted changes, while they were selected. Nothing where
// it changes nothing.
export function selecting(
  now: Selection,
  next: Selected,
  compared: Compared | undefined,
  hidden: Hidden,
): Selection<Selected> | undefined {
  if (next !== "uncommitted") {
    return {
      selected: next,
      open: { group: "committed" },
      held: now.selected === "uncommitted" ? now.open : now.held,
    };
  }

  return now.selected === "uncommitted"
    ? undefined
    : { selected: next, open: uncommittedOpen(compared, hidden, now.held), held: now.held };
}

// What showing a file changes, as a comment pressed in the review shows the one its line is in:
// what lists the file is selected in Commits, the uncommitted changes, or for a committed file,
// COMMITS's heading, and the file opens, holding what was open in the uncommitted changes, where
// something else is selected in their place.
export function showing(now: Selection, file: OpenFile): Selection<Selected> {
  if (file.group !== "committed") {
    return { selected: "uncommitted", open: file, held: now.held };
  }

  return {
    selected: "commits",
    open: file,
    held: now.selected === "uncommitted" ? now.open : now.held,
  };
}
