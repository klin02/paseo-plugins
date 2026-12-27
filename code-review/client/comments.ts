import type { PluginCommandCapabilities } from "@getpaseo/plugin/client";

import { bodyOf } from "../shared/review";
import type { CommentTarget, ReviewChange, ReviewComment } from "../shared/review";
import type { Keys } from "./keymap";
import type { NumberedLine } from "./lines";
import { isSameLine, keptIn, versionOf } from "./numbering";
import type { Numbering, Version } from "./numbering";
import type { Side } from "./side-by-side";

export type { Anchor, CommentTarget, MergeBase, ReviewComment } from "../shared/review";

type Paseo = PluginCommandCapabilities["paseo"];

type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];

// The file whose diff lines are in, and how the review numbers them.
export interface NumberedFile {
  path: string;
  numbering: Numbering;
}

// The line of the file's diff in each of the versions that has it, in their order, as the review
// numbers it, on the side a comment on it is kept on.
function inVersions(
  { path, numbering }: NumberedFile,
  line: NumberedLine,
  versions: readonly Version[],
): CommentTarget[] {
  return versions.flatMap((version) => {
    const kept = keptIn(line, version, numbering);

    return kept === undefined ? [] : [{ path, ...kept }];
  });
}

// The review's versions, of those given, whose lines the column of the file's diff shows, side by
// side, or all of them, inline. An uncommitted diff shows HEAD's lines in its old column and the
// worktree's in its new one, and a committed one both in its new column, and in its old, the merge
// base's, where it goes from that.
function versionsShown(
  { numbering }: NumberedFile,
  versions: readonly Version[],
  column: Side | undefined,
): readonly Version[] {
  return column === undefined
    ? versions
    : versions.filter((version) => numbering[version]?.column === column);
}

// Which of a line's targets a comment can be on: those of the column of the diff the line shows in,
// side by side, and of the review's versions, in the order they're preferred.
interface TargetOn {
  column?: Side | undefined;
  versions?: readonly Version[] | undefined;
}

// What a comment on the line of the file's diff is on: the line in the worktree, or else in HEAD,
// as a removed line is, or an unchanged one staged and then removed, or else in the merge base, as
// one the branch removed is, or in the versions asked for, of those the column it shows in has, side
// by side. Undefined where those versions haven't the line, as the review hasn't one only the index
// has, staged and then changed, which the agent couldn't find.
export function targetOf(
  file: NumberedFile,
  line: NumberedLine,
  { column, versions = ["worktree", "head", "mergeBase"] }: TargetOn = {},
): CommentTarget | undefined {
  return inVersions(file, line, versionsShown(file, versions, column))[0];
}

// What a comment on the lines from the first of the targets to the last is on: the last, from the
// first, or only the last where they're the same line.
export function rangeOf(first: CommentTarget, last: CommentTarget): CommentTarget {
  if (isSameLine(first, last)) {
    return last;
  }

  const { path: _path, start: _start, ...start } = first;

  return { ...last, start };
}

// The sign of a line in a version next to one in another: of a removed line in the older of them, and
// of an added one in the newer, as in the diff between them. So HEAD's is either.
function signIn(version: Version, other: Version): string {
  return version === "mergeBase" || other === "worktree" ? "\u2212" : "+";
}

// The numbers of a comment's lines, as the review numbers them, for a comment on several: from the
// first to the last, and with each one's sign where they're of different versions, as GitHub writes
// them. Undefined for a comment on one line.
export function rangeNumbers(target: CommentTarget): string | undefined {
  const { line, start } = target;

  if (start === undefined) {
    return undefined;
  }

  const [first, last] = [versionOf(start), versionOf(target)];

  return first === last
    ? `${String(start.line)}\u2013${String(line)}`
    : `${signIn(first, last)}${String(start.line)} to ${signIn(last, first)}${String(line)}`;
}

// What a comment on several lines says they are, as Linear says it, or nothing for one on one line.
export function rangeLabel(target: CommentTarget): string | undefined {
  const numbers = rangeNumbers(target);

  return numbers === undefined ? undefined : `Lines ${numbers}`;
}

// How many ids each step has, of which a comment made takes one at random, so that two comments
// made at once, on two of the host's clients, have the same id, which changes of each tell it by,
// but once in a million.
const idsAStep = 1_048_576;

// What's pending, by its id: a comment, or a reply to a thread of the branch's pull request.
type Pending = Pick<ReviewComment, "id">;

// The step after the one the last of those pending has its id in.
function stepAfter(pending: readonly Pending[]): number {
  return Math.floor(Math.max(0, ...pending.map(({ id }) => id)) / idsAStep) + 1;
}

// Gives a number from 0 up to 1, as Math.random does, which picks a comment's id in its step.
type Picker = () => number;

function idIn(step: number, pick: Picker): number {
  return step * idsAStep + Math.floor(pick() * idsAStep);
}

// The id of one made after those pending.
export function idAfter(pending: readonly Pending[], pick: Picker = Math.random): number {
  return idIn(stepAfter(pending), pick);
}

// A comment being written on a line: a new one, or an edit of the one with the id, under the line,
// or in the review's list of the comments pending. An edit has what the comment said as it started.
export interface Editing {
  target: CommentTarget;
  id: number | undefined;
  said?: string;
  where: "line" | "list";
  // Whether its key started it, so that focus goes back to its lines once it's saved or left.
  keyed?: boolean;
}

// Whether the comment with the id is being edited there: under its line, or in the review's list.
export function editedIn(
  editing: Editing | undefined,
  id: number,
  where: Editing["where"],
): boolean {
  return editing?.id === id && editing.where === where;
}

// What saving what's written changes: a new comment on its line, with an id greater than those of
// the comments, and most likely than that of one made meanwhile on another client, or what the
// comment it edits says, while it still says what it said as the edit started. What's only
// whitespace changes nothing.
export function saved(
  comments: readonly ReviewComment[],
  { target, id, said }: Pick<Editing, "target" | "id" | "said">,
  text: string,
  pick: Picker = Math.random,
): ReviewChange | undefined {
  const body = bodyOf(text);

  if (body === undefined) {
    return undefined;
  }

  if (id !== undefined) {
    return said === undefined ? { kind: "edit", id, body } : { kind: "edit", id, body, said };
  }

  return { kind: "add", comment: { ...target, id: idAfter(comments, pick), body } };
}

// What the comments shown under the line, of the file's diff, are on, as the review numbers it: in
// any of the review's versions, as an unchanged line is in several, and a comment made on its old
// side side by side shows under it inline too, of those the column it shows in has, side by side.
export function shownOn(file: NumberedFile, line: NumberedLine, column?: Side): CommentTarget[] {
  return inVersions(file, line, versionsShown(file, ["head", "worktree", "mergeBase"], column));
}

// A key pressed in a text box, and whether an input method is composing text with it.
export interface TypedKey extends Pick<Keys, "key" | "shiftKey"> {
  // Whether an input method, as for Japanese, is composing text, which Enter then picks.
  isComposing: boolean;
  // 229 for a key an input method takes, which some browsers give once it's done composing.
  keyCode: number;
}

// What the key pressed while a comment or the review's message is written does, as in Paseo's
// message box with its default send shortcut, which plugins can't read: Enter, with Cmd or Ctrl or
// without, saves the comment or sends the review, and with Shift starts a new line. Enter that picks
// what an input method composes only picks it.
export function editorKey({ key, shiftKey, isComposing, keyCode }: TypedKey): "save" | undefined {
  return key === "Enter" && !shiftKey && !isComposing && keyCode !== 229 ? "save" : undefined;
}

// What the key released while a comment is written does, or while a button in the review asks for
// confirmation: Escape cancels it, or takes the question back, as in Paseo's own diff. Once it's
// released, rather than pressed, as the review a comment can be edited in closes once Escape is
// released, and the comment, which is gone once it's cancelled, keeps the review from hearing it.
export function editorKeyUp({ key }: Pick<Keys, "key">): "cancel" | undefined {
  return key === "Escape" ? "cancel" : undefined;
}

// A review sent, which can be restored: the comments sent, and the message they were sent with.
export interface SentReview {
  comments: readonly ReviewComment[];
  message: string;
}

// What restores the review sent, where the comments are pending: those sent pending again after
// them, each with an id greater than those before it, as a comment made then has, and the message
// it was sent with.
export function restored(
  comments: readonly ReviewComment[],
  { comments: sent, message }: SentReview,
  pick: Picker = Math.random,
): ReviewChange {
  const first = stepAfter(comments);

  return {
    kind: "restore",
    comments: sent.map((comment, at) => ({ ...comment, id: idIn(first + at, pick) })),
    message,
  };
}

// What discards the review: deletes the comments pending, and empties the message.
export function discarded(comments: readonly ReviewComment[]): ReviewChange[] {
  return [
    ...comments.map(({ id }): ReviewChange => ({ kind: "delete", id })),
    { kind: "message", text: "" },
  ];
}

// What an agent comments can be sent to is doing, as far as sending them goes: nothing, a turn,
// which they'd wait for the end of, a turn waiting for permission to go on, or nothing since its
// last turn failed. Or that they can't be sent to it, as its provider's unavailable.
export type AgentState = "idle" | "working" | "permission" | "error" | "unavailable";

// An agent comments can be sent to, what it's called, what it's doing, and when it was last active,
// in milliseconds since 1970.
export interface Recipient {
  id: string;
  label: string;
  state: AgentState;
  active: number;
}

// An agent as listed, with what tells whether comments can be sent to it, what it's called, what
// it's doing, when it was last active, and what a new agent like it starts as.
export interface ListedAgent {
  agent: Pick<
    Agent,
    | "id"
    | "provider"
    | "title"
    | "workspaceId"
    | "archivedAt"
    | "internal"
    | "status"
    | "updatedAt"
    | "pendingPermissions"
    | "providerUnavailable"
    | "model"
    | "currentModeId"
    | "thinkingOptionId"
  >;
}

// What of an agent tells what it's doing.
export type Doing = Pick<
  ListedAgent["agent"],
  "status" | "pendingPermissions" | "providerUnavailable"
>;

export function stateOf({ status, pendingPermissions, providerUnavailable }: Doing): AgentState {
  if (providerUnavailable === true) {
    return "unavailable";
  }

  if (pendingPermissions.length > 0) {
    return "permission";
  }

  if (status === "running") {
    return "working";
  }

  return status === "error" ? "error" : "idle";
}

// The agents in the workspace that comments can be sent to, of those listed, as listed: those not
// archived, nor Paseo's own, by their titles, or their providers while they have none, with what
// each is doing, and when it was last active.
export function recipientsOf(entries: readonly ListedAgent[], workspace: string): Recipient[] {
  return entries.flatMap(({ agent }) =>
    agent.workspaceId === workspace &&
    (agent.archivedAt ?? null) === null &&
    agent.internal !== true
      ? [
          {
            id: agent.id,
            label: agent.title ?? agent.provider,
            state: stateOf(agent),
            active: Date.parse(agent.updatedAt),
          },
        ]
      : [],
  );
}

// What a new agent comments are sent to starts as: its provider and model, and the mode and thinking
// option it starts in, or the provider's own where they're null.
export interface NewAgent {
  provider: string;
  model: string;
  mode: string | null;
  thinking: string | null;
}

// What a new agent comments are sent to starts as, of the agents listed, last active first: as the
// one last active in the workspace was, or else the one last active on the host, of those not
// archived, nor Paseo's own, whose providers are available. Undefined where there's none.
export function templateOf(
  entries: readonly ListedAgent[],
  workspace: string,
): NewAgent | undefined {
  const candidates = entries.flatMap(({ agent }) =>
    (agent.archivedAt ?? null) !== null ||
    agent.internal === true ||
    agent.providerUnavailable === true ||
    agent.model === null
      ? []
      : [
          {
            inWorkspace: agent.workspaceId === workspace,
            started: {
              provider: agent.provider,
              model: agent.model,
              mode: agent.currentModeId,
              thinking: agent.thinkingOptionId ?? null,
            },
          },
        ],
  );

  return (candidates.find(({ inWorkspace }) => inWorkspace) ?? candidates[0])?.started;
}

// What an agent comments are sent to is asked, as Paseo's own diff asks it.
export const reviewPrompt = "Please address this code review.";
