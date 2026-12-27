import type { Branch, Commit, Pickable } from "../shared/comparison";
import { agoOf } from "./commit-lists";
import { headOf } from "./comparison";
import type { Comparison, Picked } from "./comparison";
import { chordOf } from "./keymap";
import type { CommandIn } from "./keymap";
import { shortcutText } from "./shortcuts";

// Which of the two a picker picks.
export type Picking = "base" | "head";

// The branch checked out, by its full name, with the base the workspace is to keep for it, by its
// own, or null for it to forget the one it keeps.
export interface KeptBase {
  branch: string;
  base: string | null;
}

// A row of a picker: what it's called, what shows under that, dimmed, and what picking it has the
// tab keep.
export interface PickerRow {
  pick: Pickable;
  label: string;
  detail: string;
  // The commit it's at, by which how far it is from the other of the two is counted, where it's a
  // branch's that has one.
  commit: string | undefined;
}

// What a picker lists from.
interface Listed {
  branches: readonly Branch[];
  // What's typed in its field.
  typed: string;
  // The default, by its name, what shows under that, and what picking it picks: the default base, in
  // the base's picker, and the worktree, in the head's, if there is one.
  usual: { name: string; detail: string; pick: Pickable } | null;
  // The branch it leaves out, by its full name, if any: in the base's picker, the head, which would
  // be compared with itself.
  without: string | null;
  // The commit what's typed names, if it names one.
  named: Commit | null;
  // When it's listed, in milliseconds since 1970.
  now: number;
}

// How many branches a picker shows at most.
const mostShown = 100;

// Whether the text has what's typed in it, whatever their case.
function has(text: string, typed: string): boolean {
  return text.toLowerCase().includes(typed.toLowerCase());
}

// Under a branch's name: its last commit's subject, if it has one, how long ago it was committed,
// if it has a commit, and the name of the directory of the worktree that has it checked out, if one
// has.
function detailOf({ subject, committed, worktree }: Branch, now: number): string {
  return [subject, committed === null ? "" : agoOf(committed, now), worktree ?? ""]
    .filter((part) => part !== "")
    .join(" \u00B7 ");
}

// A picker's rows, and how many more branches there are than it shows.
export interface PickerList {
  rows: PickerRow[];
  more: number;
}

// A picker's rows: the default, then the branches, the most recently committed to first, as they're
// listed, without the one left out, as many as show, and then the commit what's typed names, if it
// names one. Only those with what's typed in them, but for the commit. And how many more branches
// there are than show.
function pickerRows({ branches, typed, usual, without, named, now }: Listed): PickerList {
  const defaults = usual === null ? [] : [{ ...usual, label: `Default: ${usual.name}` }];
  const matching = branches.filter(({ ref, name }) => ref !== without && has(name, typed));

  return {
    rows: [
      ...defaults
        .filter(({ label }) => has(label, typed))
        .map(({ pick, label, detail }) => ({ pick, label, detail, commit: undefined })),
      ...matching.slice(0, mostShown).map((branch) => ({
        pick: branch.ref,
        label: branch.name,
        detail: detailOf(branch, now),
        commit: branch.commit ?? undefined,
      })),
      ...(named === null
        ? []
        : [
            {
              pick: named.hash,
              label: `Commit ${named.short}`,
              detail: named.subject,
              commit: undefined,
            },
          ]),
    ],
    more: Math.max(matching.length - mostShown, 0),
  };
}

// How far a branch is from the other of the two, as lazygit marks it: the commits it has that the
// other hasn't, and those the other has that it hasn't. Nothing until it's counted, or for a row
// that isn't a branch's.
export function distanceText(
  distance: { ahead: number; behind: number } | null | undefined,
): string {
  return distance === null || distance === undefined
    ? ""
    : `\u2191${distance.ahead} \u2193${distance.behind}`;
}

// Whether the row is of what's picked now as the one of the two its picker picks, which the picker
// marks: the default's row while nothing else is picked, and not then the row of the branch the
// default is.
export function isPicked({ pick }: PickerRow, picking: Picking, { picked }: Comparison): boolean {
  return pick === picked[picking];
}

// Whether the row is of the base the workspace keeps for the branch checked out, which the base's
// picker marks.
export function isKept(
  { pick }: PickerRow,
  picking: Picking,
  { defaultBase, defaultFrom }: Comparison,
): boolean {
  const kept = defaultFrom === "kept" ? defaultBase : null;

  return picking === "base" && pick === kept?.ref;
}

// What keeping the row's branch as the base has the workspace keep: the branch, for the one checked
// out, or none, where it's the one kept already. Nothing for a row that isn't of a branch with a
// commit, nor in the head's picker, nor while the head is another than the worktree, whose base the
// base picked is then, or HEAD names no branch.
export function keptWith(
  row: PickerRow,
  picking: Picking,
  comparison: Comparison,
): KeptBase | undefined {
  const { worktree, head } = comparison;

  if (picking === "head" || head !== null || worktree.ref === null || row.commit === undefined) {
    return undefined;
  }

  return { branch: worktree.ref, base: isKept(row, picking, comparison) ? null : row.pick };
}

// The index of the row of `count` rows that ↓ (1) or ↑ (-1) moves to from the one at the index: the
// next or the one before, and past either end, the one at the end.
export function steppedRow(index: number, step: 1 | -1, count: number): number {
  return Math.max(0, Math.min(index + step, count - 1));
}

// A picker's name, by which of the two it picks.
export const pickerLabels: Record<Picking, string> = {
  base: "Compare with base",
  head: "Compare head",
};

// What a picker's field says while nothing's typed in it: which of the two it picks, and what can
// be typed there.
export const pickerPlaceholders: Record<Picking, string> = {
  base: "Base: a branch or commit",
  head: "Head: a branch or commit",
};

// The commit of the other of the two from the one a picker picks, which each branch's distance is
// counted from: the head's, in the base's picker, and the base's, in the head's, if it has one.
export function otherOf(picking: Picking, comparison: Comparison): string | null {
  return picking === "base" ? headOf(comparison).commit : (comparison.base?.commit ?? null);
}

// The repository's branches, as a picker reads them, and when it did, in milliseconds since 1970.
interface ReadBranches {
  branches: readonly Branch[];
  readAt: number;
}

// What a picker reads of the repository, as far as it's read, and what's typed in it.
interface Read {
  // Undefined until they're listed.
  listed: ReadBranches | undefined;
  typed: string;
  // The commit what's typed names, as last read: null where it names none.
  named: Commit | null | undefined;
}

// Where the default base comes from, but for one kept for the branch checked out, or of its pull
// request, and one of the usual names, which says so itself.
const sources = new Map<Comparison["defaultFrom"], string>([
  ["paseo", "Paseo's base for the worktree"],
  ["remote", "The default branch of origin"],
]);

// What the default base is to the base of the pull request, of a branch that has one: that, or in
// place of it, one with its name that may not be it, or another.
function ofPullRequest({ defaultFrom, pullRequest }: Comparison): string | undefined {
  if (pullRequest === null) {
    return undefined;
  }

  const { number, base, repository } = pullRequest;

  if (defaultFrom === "pullRequest") {
    return `Base of pull request #${number}`;
  }

  return defaultFrom === "namesake"
    ? `May not be the base of pull request #${number}, ${base} in ${repository}`
    : `Pull request #${number}'s base, ${base} in ${repository}, isn't fetched`;
}

// That the base isn't known to be the base of the branch's pull request, where it's the default one,
// there in place of that, as what the branch changes since it may then not be what the pull request
// changes.
export function doubtOf(comparison: Comparison): string | undefined {
  const { picked, defaultFrom } = comparison;

  return picked.base !== "default" || defaultFrom === "kept" || defaultFrom === "pullRequest"
    ? undefined
    : ofPullRequest(comparison);
}

// The default of the picker of one of the two: the default base, in the base's picker, if there is
// one, with where it comes from, and the worktree, in the head's.
function usualOf(picking: Picking, comparison: Comparison): Listed["usual"] {
  const { defaultBase, defaultFrom, worktree } = comparison;

  if (picking === "head") {
    return { name: worktree.name, detail: "", pick: "worktree" };
  }

  const detail =
    defaultFrom === "kept"
      ? `Kept for ${worktree.name}`
      : (ofPullRequest(comparison) ?? sources.get(defaultFrom) ?? "");

  return defaultBase === null ? null : { name: defaultBase.name, detail, pick: "default" };
}

// The rows of the picker of one of the two compared, from what it reads: the base's has the default
// base for its default, and leaves out the head, which would be compared with itself, and the
// head's has the worktree for its default, and leaves out no branch. With nothing typed, it has no
// commit.
export function pickerList(
  picking: Picking,
  comparison: Comparison,
  { listed = { branches: [], readAt: 0 }, typed, named = null }: Read,
): PickerList {
  return pickerRows({
    branches: listed.branches,
    typed,
    usual: usualOf(picking, comparison),
    without: picking === "base" ? headOf(comparison).ref : null,
    named: typed === "" ? null : named,
    now: listed.readAt,
  });
}

// What a picker says in place of its rows while it has none, once it's read that it has none: that
// no branch has what's typed in it, nor does that name a commit, or with nothing typed, that there's
// no branch to pick, as in the base's picker where the head is the only branch. Nothing until the
// branches are listed, and the commit what's typed names is read, so it never says so of what's
// still being read.
export function noneText(rows: number, { listed, typed, named }: Read): string {
  if (rows > 0 || listed === undefined) {
    return "";
  }

  if (typed === "") {
    return "No other branches";
  }

  return named === undefined ? "" : "No matching branch or commit";
}

// The index of the row that's active, of `count` rows, from the one last made active: that one,
// or once the picker lists fewer, the last.
export function activeRow(active: number, count: number): number {
  return Math.min(active, count - 1);
}

// What the tab picks once the row is picked in the picker of one of the two, from what it picked.
export function pickedWith(picked: Picked, picking: Picking, pick: Pickable): Picked {
  return { ...picked, [picking]: pick };
}

// How the key that opens a picker, or swaps the two, is written, on a Mac or elsewhere.
export function compareKeyText(
  command: Extract<CommandIn<"panel">, "base" | "head" | "swap">,
  mac: boolean,
): string | undefined {
  return shortcutText(chordOf("panel", command, mac), mac);
}

// The step ↓ or ↑ moves the active row by.
export const rowSteps: Record<Exclude<CommandIn<"picker">, "keep">, 1 | -1> = { down: 1, up: -1 };

// What a picker says of the branches it has no room to show, if any.
export function moreText(more: number): string {
  return more === 0 ? "" : `${more} more`;
}
