import type { GroupName, Open, OpenFile } from "./groups";
import { sameSelected } from "./selecting";
import type { Selected } from "./tab-state";

// What a view that shows is of, and what it shows of what's selected in Commits, if that's known.
export interface Showing {
  view: Open;
  shows: Selected | undefined;
}

// What keys move focus into the view of: a group's, or without one any view, and what it's to show
// of what's selected in Commits, if it matters.
export interface Into {
  group: GroupName | undefined;
  shows: Selected | undefined;
}

// What a diff shows under its lines that takes focus, and the review lists: a comment pending, by its
// ID, a thread of the pull request, by its ID on GitHub, or a reply pending to one, by its own.
export type CommentKey = number | `thread:${string}` | `reply:${number}`;

// A file the keys opened, and which of its bars focus moves to once it shows: past the bars of the
// view they were pressed in, its own or its last, and from the sidebar, its first hunk's, or its own
// if it has none. Or what they move focus into the view of, whose first file's first hunk focus
// moves to once it shows. Or the comment, thread or reply they move focus to once a diff shows it,
// with the file they opened to show it, until its diff shows.
export type Pending =
  | { file: OpenFile; bar: "file" | "last" | "entry" }
  | { bar: "comment"; key: CommentKey; file: OpenFile | undefined }
  | ({ bar: "first" } & Into);

export function sameFile(file: OpenFile, other: Pick<Open, "group" | "path">): boolean {
  return file.group === other.group && file.path === other.path;
}

// Whether the view is of the whole group, rather than of a file or files selected in it, or without
// a group, a view of anything.
function ofGroup(view: Open, group: GroupName | undefined): boolean {
  return (
    group === undefined || (view.group === group && view.path === undefined && !("paths" in view))
  );
}

// Whether the view that shows is the one keys move focus into: of the group, and showing what
// they're to show, where that matters.
export function isInto({ group, shows }: Into, showing: Showing): boolean {
  return (
    ofGroup(showing.view, group) && (shows === undefined || sameSelected(showing.shows, shows))
  );
}

// Whether keys pressed in the view opened the file focus is to move to, past its bars, or to show a
// comment, which go as it opens, leaving focus nowhere until it shows. From the sidebar, focus stays
// where it was meanwhile.
export function crossing(pending: Pending | undefined): boolean {
  return (
    pending?.bar === "file" ||
    pending?.bar === "last" ||
    (pending?.bar === "comment" && pending.file !== undefined)
  );
}
