import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginCommandCapabilities } from "@getpaseo/plugin/client";

import type { diffRpc } from "../shared/diff";
import { rangeLabel } from "./comments";
import type { CommentTarget, NumberedFile, ReviewComment } from "./comments";
import { numberLines, unchangedLines } from "./lines";
import type { NumberedLine } from "./lines";
import { numbered, versionOf } from "./numbering";
import type { Numbering, UncommittedVersion } from "./numbering";

type Diff = RpcOutput<typeof diffRpc>;

type Hunk = Diff["hunks"][number];

type LineOnSide = Pick<CommentTarget, "side" | "line" | "base">;

type SendOptions = NonNullable<
  Parameters<ReturnType<PluginCommandCapabilities["paseo"]["agents"]["ref"]>["send"]>[1]
>;

// What Paseo's own diff sends an agent its review comments as, which the agent reads as each
// comment with the lines around the one it's on.
export type ReviewAttachment = Extract<
  NonNullable<SendOptions["attachments"]>[number],
  { type: "review" }
>;

type ReviewContext = ReviewAttachment["comments"][number]["context"];

type ContextLine = ReviewContext["targetLine"];

export type SentComment = ReviewAttachment["comments"][number];

// How git counts a version's lines in a hunk's header: a count of one isn't written.
function range(sign: string, start: number, count: number): string {
  return count === 1 ? `${sign}${start}` : `${sign}${start},${count}`;
}

// The number in the review of the last line, up to the number, that the version has, or 0 if it has
// none.
function lastUpTo(renumber: (number: number) => number | undefined, number: number): number {
  let each = number;

  while (each >= 1) {
    const kept = renumber(each);

    if (kept !== undefined) {
      return kept;
    }

    each -= 1;
  }

  return 0;
}

// The sign a hunk's header has before each version's range: the review has HEAD as the version it
// goes from, and the worktree as the one it goes to.
const signs = { head: "-", worktree: "+" } as const;

// The version's range in the hunk's header, as git writes it, of the hunk's lines as the review
// numbers them: from the first of them that the version has, and how many it has, or, where it has
// none, after the last line before them that it has. A hunk without lines of the version starts
// after the line before it, and one with lines that the version hasn't starts with one of them.
function rangeOf(
  version: UncommittedVersion,
  hunk: Hunk,
  lines: readonly NumberedLine[],
  review: Numbering,
) {
  const kept = lines.flatMap((line) => {
    const number = numbered(line, version, review);

    return number === undefined ? [] : [number];
  });

  const start = review[version].column === "old" ? hunk.oldStart : hunk.newStart;

  return range(signs[version], kept[0] ?? lastUpTo(review[version].number, start), kept.length);
}

// The hunk's header as git writes it, of its lines as the review numbers them, without the line git
// writes after it, as of the function the hunk is in. Where the file's other diff changes nothing,
// it's git's.
function hunkHeader(hunk: Hunk, lines: readonly NumberedLine[], review: Numbering): string {
  return `@@ ${rangeOf("head", hunk, lines, review)} ${rangeOf("worktree", hunk, lines, review)} @@`;
}

const types = { context: "context", removed: "remove", added: "add" } as const;

function contextLine(line: NumberedLine, review: Numbering): ContextLine {
  return {
    oldLineNumber: numbered(line, "head", review) ?? null,
    newLineNumber: numbered(line, "worktree", review) ?? null,
    type: types[line.kind],
    content: line.text,
  };
}

// How many lines around a comment's line the agent reads with it, as Paseo's own diff sends it:
// as many as git shows around a change.
const around = 3;

// A diff of a file comments are on, as read: its hunks, and where it's read with them, every line of
// the version it goes to.
type ReadLines = Pick<Diff, "hunks"> & Partial<Pick<Diff, "contents">>;

// Where a comment's line is in a diff of its file: the comment, on the lines its lines are in the
// file's versions now, the section of the diff it's in, its hunk, or undefined for a run of unchanged
// lines, and where that comes in the file, the section's lines, and the line at its index among them,
// the index of the first of the comment's lines, and how the review numbers the diff's lines.
export interface Located {
  target: ReviewComment;
  hunk: Hunk | undefined;
  section: number;
  lines: NumberedLine[];
  at: number;
  line: NumberedLine;
  from: number;
  numbering: Numbering;
}

// Whether the line of the file's diff is the one a comment is kept on, as the review numbers it.
function isLine(file: NumberedFile, line: NumberedLine, on: LineOnSide): boolean {
  return numbered(line, versionOf(on), file.numbering) === on.line;
}

// The index among the section's lines of the first of the comment's lines, of a comment on several,
// where the section has it before the line at the index `at`, which the comment's on, and else `at`.
function startIn(
  lines: readonly NumberedLine[],
  at: number,
  { start }: CommentTarget,
  file: NumberedFile,
): number {
  const from = start === undefined ? at : lines.findIndex((line) => isLine(file, line, start));

  return from === -1 ? at : Math.min(from, at);
}

// A part of a diff a comment's line can be in: a hunk, or a run of unchanged lines around them,
// without one, and where it comes in the file: the run before the first hunk, then each hunk, and the
// run after it.
interface Section {
  hunk: Hunk | undefined;
  section: number;
  lines: NumberedLine[];
}

// The diff's hunks, and where it's read with every line of its version, the runs of unchanged lines
// around them.
function sectionsOf({ hunks, contents = [] }: ReadLines): Section[] {
  const { before, after } = unchangedLines({ hunks, contents });

  return [
    ...hunks.map((hunk, index) => ({ hunk, section: 2 * index + 1, lines: numberLines(hunk) })),
    ...[before, ...after].map((lines, index) => ({ hunk: undefined, section: 2 * index, lines })),
  ];
}

// Where the comment's line is in the diff, whose lines the file has the review number, if it has it.
export function locate(
  read: ReadLines,
  file: NumberedFile,
  target: ReviewComment,
): Located | undefined {
  for (const { lines, ...section } of sectionsOf(read)) {
    const at = lines.findIndex((line) => isLine(file, line, target));
    const line = lines[at];

    if (line !== undefined) {
      return {
        target,
        ...section,
        lines,
        at,
        line,
        from: startIn(lines, at, target, file),
        numbering: file.numbering,
      };
    }
  }

  return undefined;
}

// The hunk of the lines of a run of unchanged lines sent with a comment, as git writes a hunk of
// them. Where it starts in each version is never read: the comment's line, which both of the
// review's versions have, or else the file's other diff would change it and have it sent from its
// hunk, is among them.
// Stryker disable next-line ObjectLiteral,ArrayDeclaration: never read, as said above.
const unchangedHunk: Hunk = { oldStart: 0, newStart: 0, lines: [] };

// The comment's line and those around it in its section, as the review the agent reads has them,
// from before the first of its lines, for a comment on several, with the header of its hunk, or of
// those lines, of a run of unchanged lines.
function contextOf({ hunk, lines, at, line, from, numbering }: Located): ReviewContext {
  const sent = lines.slice(Math.max(0, from - around), at + around + 1);

  return {
    hunkHeader:
      hunk === undefined
        ? hunkHeader(unchangedHunk, sent, numbering)
        : hunkHeader(hunk, lines, numbering),
    targetLine: contextLine(line, numbering),
    lines: sent.map((each) => contextLine(each, numbering)),
  };
}

// What a comment sent says: for a comment on several lines, which they are first, since the agent
// reads it as on the last of them, the one marked among the lines around it.
function sentBody(comment: ReviewComment): string {
  const lines = rangeLabel(comment);

  return lines === undefined ? comment.body : `${lines}: ${comment.body}`;
}

// What the review sends of the comment whose line is there.
export function sentOf(located: Located): SentComment {
  const { target } = located;

  return {
    filePath: target.path,
    side: target.side,
    lineNumber: target.line,
    body: sentBody(target),
    context: contextOf(located),
  };
}
