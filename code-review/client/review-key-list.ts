import type { KeyLine } from "./key-list";

// What the keys for review comments do, as Better Diff's page in Paseo's settings lists them.
export const reviewKeyLines: readonly KeyLine[] = [
  { place: "lines", commands: ["comment"], does: "Comment on the selected lines" },
  {
    place: "panel",
    commands: ["review"],
    does: "Open the review, from anywhere in the panel, while comments are pending, or the branch has a pull request to review",
  },
  {
    place: "panel",
    commands: ["nextComment", "previousComment"],
    does: "Move to the next pending comment, or the one before, from anywhere in the panel",
  },
  {
    place: "comment",
    commands: ["nextComment", "previousComment"],
    does: "Move from a comment to the next, or the one before",
  },
  { place: "comment", commands: ["toLines"], does: "Move back to a comment's lines" },
  { place: "comment", commands: ["edit"], does: "Edit the comment" },
  { place: "comment", commands: ["delete"], does: "Delete the comment" },
  {
    place: "message",
    commands: ["intoList"],
    does: "Move from the end of the review's message to the comments it lists",
  },
  {
    place: "reviewItem",
    commands: ["down", "up"],
    does: "Move to the next comment the review lists, or the one before, or from the first back to the message",
  },
  { place: "reviewItem", commands: ["show"], does: "Show the listed comment in its diff" },
  { place: "reviewItem", commands: ["edit"], does: "Edit the listed comment there" },
  { place: "reviewItem", commands: ["delete"], does: "Delete the listed comment" },
  { place: "reviewItem", commands: ["discardReview"], does: "Discard the review" },
];
