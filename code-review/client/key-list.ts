import { chordsOf, chordText } from "./keymap";
import type { CommandIn, Place } from "./keymap";
import { reviewKeyLines } from "./review-key-list";
import { threadKeyLines } from "./thread-key-list";

// What keys in a place do: the commands they give there, and what those do.
export type KeyLine = {
  [In in Place]: { place: In; commands: readonly CommandIn<In>[]; does: string };
}[Place];

// Keys of a part of the panel, and what to know of them all.
interface KeySection {
  title: string;
  info?: string;
  lines: readonly KeyLine[];
}

// What the keys that stage and discard do in STAGED.
const unstaging = "In STAGED, the keys that stage or discard unstage instead";

// The keys that write a comment, or the review's message, which are Paseo's message box's.
const writing =
  "In a comment being written, Enter saves it, Shift+Enter starts a new line, and Escape cancels it. In the review's message, Enter does what Send feedback does";

// The panel's keys, by where focus is, as Better Diff's page in Paseo's settings lists them.
export const keyList: readonly KeySection[] = [
  {
    title: "Keys anywhere in the panel",
    lines: [
      { place: "panel", commands: ["filter"], does: "Show Files, and move to the filter" },
      {
        place: "panel",
        commands: ["files"],
        does: "Show Files, and move to the open file, or the open group",
      },
      {
        place: "panel",
        commands: ["commits"],
        does: "Show Commits, and move to what's selected there",
      },
      { place: "panel", commands: ["sidebar"], does: "Hide the sidebar, or show it again" },
      {
        place: "panel",
        commands: ["find"],
        does: "Find in the diff, or move back to what's typed",
      },
      {
        place: "panel",
        commands: ["findNext", "findPrevious"],
        does: "Move to the next match, or the one before, while the find bar is open",
      },
      { place: "panel", commands: ["base"], does: "Pick the base to compare with" },
      { place: "panel", commands: ["head"], does: "Pick the head to compare" },
      { place: "panel", commands: ["swap"], does: "Swap the base and the head" },
      {
        place: "nowhere",
        commands: ["open"],
        does: "Move to the open file, or to what's selected in Commits while it shows, or while the sidebar is hidden, into the diff, with focus on nothing else in the panel",
      },
      {
        place: "question",
        commands: ["cancel"],
        does: "Take back the question a button asks before it discards or deletes",
      },
    ],
  },
  {
    title: "Keys in the file list",
    lines: [
      {
        place: "row",
        commands: ["down", "up"],
        does: "Move to the next row or heading, or the one before, opening the file of a row",
      },
      {
        place: "row",
        commands: ["groupDown", "groupUp"],
        does: "Move to the next group's heading, or the one before",
      },
      {
        place: "row",
        commands: ["selectDown", "selectUp"],
        does: "Select one more file, or one fewer",
      },
      { place: "row", commands: ["into"], does: "Move into the file's diff" },
      {
        place: "row",
        commands: ["stage", "stageFile"],
        does: "Stage the file, or the files selected, or in STAGED unstage them",
      },
      {
        place: "row",
        commands: ["discard", "discardFile"],
        does: "Discard the file, or the files selected, or in STAGED unstage them",
      },
      {
        place: "row",
        commands: ["reviewed"],
        does: "Mark the file, or the files selected, as reviewed, or take that back",
      },
      { place: "row", commands: ["menu"], does: "Open the file's menu" },
      { place: "row", commands: ["single"], does: "Open just this one of the files selected" },
    ],
  },
  {
    title: "Keys in a group's heading",
    lines: [
      {
        place: "heading",
        commands: ["down", "up"],
        does: "Move to the next row or heading, or the one before, opening the file of a row",
      },
      {
        place: "heading",
        commands: ["groupDown", "groupUp"],
        does: "Move to the next group's heading, or the one before",
      },
      { place: "heading", commands: ["collapse"], does: "Collapse the group" },
      {
        place: "heading",
        commands: ["expand"],
        does: "Expand the group, or once it's expanded, open it and move into its diff",
      },
      {
        place: "heading",
        commands: ["stageFile"],
        does: "Stage all the group's files, or in STAGED unstage them",
      },
      {
        place: "heading",
        commands: ["discardFile"],
        does: "Discard all the group's files, or in STAGED unstage them",
      },
    ],
  },
  {
    title: "Keys in the filter",
    lines: [
      { place: "filter", commands: ["first"], does: "Move to the first file listed, opening it" },
      {
        place: "filter",
        commands: ["clear"],
        does: "Clear the filter, or once it's empty, move to the open file",
      },
    ],
  },
  {
    title: "Keys in a file's, a mode change's or a hunk's bar",
    info: unstaging,
    lines: [
      {
        place: "bar",
        commands: ["down", "up"],
        does: "Move to the next bar or the one before, on into the next file or the one before",
      },
      {
        place: "bar",
        commands: ["fileDown", "fileUp"],
        does: "Move to the next file's bar, or the one before",
      },
      { place: "bar", commands: ["out"], does: "Move back to the file's row" },
      { place: "bar", commands: ["into"], does: "Select the hunk's first changed line" },
      { place: "bar", commands: ["stage"], does: "Stage the hunk, mode change or file" },
      { place: "bar", commands: ["discard"], does: "Discard the hunk, mode change or file" },
      { place: "bar", commands: ["stageFile"], does: "Stage the whole file" },
      { place: "bar", commands: ["discardFile"], does: "Discard the whole file" },
      {
        place: "bar",
        commands: ["reviewed"],
        does: "Mark the file as reviewed, or take that back",
      },
      {
        place: "bar",
        commands: ["more"],
        does: "Show the unchanged lines above the hunk, or hide them, or show a collapsed diff, or a reviewed file's, or hide that",
      },
      {
        place: "bar",
        commands: ["moreFile"],
        does: "Show the entire file, or only its modified hunks",
      },
    ],
  },
  {
    title: "Keys with lines selected",
    info: unstaging,
    lines: [
      {
        place: "lines",
        commands: ["down", "up"],
        does: "Select the next line or the one before, on into the next hunk or the one before",
      },
      {
        place: "lines",
        commands: ["extendDown", "extendUp"],
        does: "Select one more line, or one fewer",
      },
      {
        place: "lines",
        commands: ["left", "right"],
        does: "Move the selection to the other side, side by side, or back to the hunk's bar",
      },
      { place: "lines", commands: ["stage"], does: "Stage the lines" },
      { place: "lines", commands: ["discard"], does: "Discard the lines" },
      { place: "lines", commands: ["stageFile"], does: "Stage the whole file" },
      { place: "lines", commands: ["discardFile"], does: "Discard the whole file" },
      {
        place: "lines",
        commands: ["reviewed"],
        does: "Mark the file as reviewed, or take that back",
      },
      { place: "lines", commands: ["leave"], does: "Clear the selection" },
      {
        place: "lines",
        commands: ["more"],
        does: "Show the unchanged lines above the hunk, or hide them",
      },
      {
        place: "lines",
        commands: ["moreFile"],
        does: "Show the entire file, or only its modified hunks",
      },
    ],
  },
  {
    title: "Keys for review comments",
    info: writing,
    lines: reviewKeyLines,
  },
  { title: "Keys for a pull request's threads", lines: threadKeyLines },
  {
    title: "Keys in a row of Commits",
    lines: [
      {
        place: "commit",
        commands: ["down", "up"],
        does: "Move to the next row or heading, or the one before, selecting the uncommitted changes, the changes since the last review, or the commit of a row",
      },
      {
        place: "commit",
        commands: ["groupDown", "groupUp"],
        does: "Move to the next group's heading, or the one before",
      },
      {
        place: "commit",
        commands: ["selectDown", "selectUp"],
        does: "Select one more commit, or one fewer",
      },
      {
        place: "commit",
        commands: ["into"],
        does: "Move into the diffs of the uncommitted changes, of the changes since the last review, or of the files of the commit, or of those selected",
      },
      {
        place: "commit",
        commands: ["none"],
        does: "Select COMMITS's heading, and show all the branch's commits, or with several commits selected, select just this one",
      },
    ],
  },
  {
    title: "Keys in a picker of the base or the head",
    lines: [
      {
        place: "picker",
        commands: ["down", "up"],
        does: "Move to the next branch, or the one before",
      },
      {
        place: "picker",
        commands: ["keep"],
        does: "Keep the base for the branch checked out, or forget the one kept",
      },
    ],
  },
  {
    title: "Keys in the find bar",
    lines: [
      {
        place: "find",
        commands: ["next", "previous"],
        does: "Move to the next match, or the one before",
      },
      { place: "find", commands: ["matchCase"], does: "Match case, or stop matching it" },
      { place: "find", commands: ["close"], does: "Close the find bar" },
    ],
  },
  {
    title: "Keys in a file's menu",
    lines: [
      { place: "menu", commands: ["down", "up"], does: "Move to the next item, or the one before" },
    ],
  },
];

// How the line's keys are written, each command's keys in turn, apart.
export function keysText({ place, commands }: KeyLine, mac: boolean): string {
  return commands
    .flatMap((command) => chordsOf(place, command, mac).map((chord) => chordText(chord, mac)))
    .join("  ");
}
