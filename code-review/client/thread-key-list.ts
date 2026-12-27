import type { KeyLine } from "./key-list";

// What the keys for a pull request's threads do, as Better Diff's page in Paseo's settings lists
// them.
export const threadKeyLines: readonly KeyLine[] = [
  {
    place: "panel",
    commands: ["nextThread", "previousThread"],
    does: "Move to the next unresolved thread, or the one before, from anywhere in the panel",
  },
  {
    place: "thread",
    commands: ["nextThread", "previousThread"],
    does: "Move from a thread to the next, or the one before",
  },
  { place: "thread", commands: ["reply"], does: "Reply to the thread" },
  { place: "thread", commands: ["resolve"], does: "Resolve the thread, or unresolve it" },
  { place: "thread", commands: ["unfold"], does: "Unfold a resolved thread" },
  {
    place: "thread",
    commands: ["fold"],
    does: "Fold a resolved thread, or move back to a folded or unresolved one's lines",
  },
  { place: "thread", commands: ["toLines"], does: "Move back to the thread's lines" },
  { place: "thread", commands: ["onGitHub"], does: "Open the thread on GitHub" },
  {
    place: "threadItem",
    commands: ["down", "up"],
    does: "Move to the next thing the review lists, or the one before",
  },
  { place: "threadItem", commands: ["show"], does: "Show the listed thread in its diff" },
  { place: "threadItem", commands: ["reply"], does: "Reply to the listed thread" },
  {
    place: "threadItem",
    commands: ["resolve"],
    does: "Resolve the listed thread, or unresolve it",
  },
  { place: "threadItem", commands: ["onGitHub"], does: "Open the listed thread on GitHub" },
];
