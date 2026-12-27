import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type { PullSide } from "../shared/github";
import type { PullRequest } from "../shared/pull-request";
import type {
  pullThreadsRpc,
  PullThread,
  ThreadComment,
  ThreadPosition,
} from "../shared/pull-threads";
import { allFrom, dataOf, pullVariables, readOrFailure } from "./github";
import { attemptOf } from "./review-marker";
import { questions } from "./thread-questions";
import type { CommentRead, ThreadRead } from "./thread-questions";
import { untilUnchanged } from "./tries";

type ReadThreads = (
  input: RpcInput<typeof pullThreadsRpc>,
) => Promise<RpcOutput<typeof pullThreadsRpc>>;

// Fetches those of the commits that the repository hasn't, and answers why some couldn't be: null
// where they're all here.
type FetchCommits = (
  directory: string,
  pullRequest: PullRequest,
  commits: readonly string[],
) => Promise<string | null>;

type Start = ThreadRead["start"][number];

type Lines = NonNullable<ThreadPosition["now"]>;

// The lines a comment's on: none where it has no last one, and no start where that's its only one.
function linesOf(line: number | null, startLine: number | null, startSide: PullSide): Lines | null {
  return line === null
    ? null
    : { line, start: startLine === null ? null : { line: startLine, side: startSide } };
}

function positionOf(
  { path, subjectType, diffSide: side, startDiffSide }: ThreadRead,
  { originalCommit, line, startLine, originalLine, originalStartLine, diffHunk }: Start,
): ThreadPosition {
  if (subjectType === "FILE") {
    return { path, isFile: true, side, now: null, made: null, text: null };
  }

  // Null on one line, which has no start.
  const startSide = startDiffSide ?? side;
  const made = linesOf(originalLine, originalStartLine, startSide);

  return {
    path,
    isFile: false,
    side,
    now: linesOf(line, startLine, startSide),
    made: made && originalCommit && { ...made, commit: originalCommit.oid },
    // After its mark, as `+`. A comment on a line the diff doesn't show has no hunk.
    text: diffHunk === "" ? null : diffHunk.slice(diffHunk.lastIndexOf("\n") + 2),
  };
}

function shown({
  id,
  author,
  body,
  createdAt,
  url,
  isMinimized,
  minimizedReason,
}: CommentRead): ThreadComment {
  return {
    id,
    author,
    body,
    written: Date.parse(createdAt),
    url,
    hidden: isMinimized
      ? (minimizedReason ?? "minimized").toLowerCase().replaceAll("_", "-")
      : null,
  };
}

// The thread as everyone sees it, or none where nobody but the viewer does yet.
function threadOf(read: ThreadRead, all: readonly CommentRead[]): PullThread[] {
  const { id, isOutdated, isResolved, resolvedBy, viewerCanReply: canReply } = read;
  const comments = all.flatMap((comment) => (comment.state === "PENDING" ? [] : [shown(comment)]));

  if (comments.length === 0) {
    return [];
  }

  return read.start.map((start) => ({
    id,
    position: positionOf(read, start),
    hunk: start.diffHunk,
    isOutdated,
    isResolved,
    resolvedBy,
    comments,
    canReply,
    canResolve: isResolved ? read.viewerCanUnresolve : read.viewerCanResolve,
  }));
}

// What reads the review threads of a pull request, all of them, and has the commits they're on
// fetched. A thread comes in one answer, but for its later comments, so it's the lines of threads in
// different answers that could be of different commits, where the pull request's branch or its base
// moves in between: then they're all read again, a few times at most. GitHub's asked for as many
// threads at once as given, and as many comments of each.
export function pullThreadsRead(fetchCommits: FetchCommits, page = 50): ReadThreads {
  async function readAll(pullRequest: PullRequest) {
    const { host } = pullRequest;
    const commits = new Set<string>();

    async function pageFrom(after: string | null) {
      const read = await dataOf({
        host,
        ...questions.threads,
        variables: { ...pullVariables(pullRequest), page, after },
      });

      commits.add(`${read.head} ${read.base}`);

      return read;
    }

    const { threads: first, ...pull } = await pageFrom(null);

    const read = await allFrom(first, async (after) => {
      const { threads } = await pageFrom(after);

      return commits.size > 1 ? { ...threads, next: null } : threads;
    });

    const changed = commits.size > 1;

    return { ...pull, read, changed };
  }

  async function commentsOf(host: string, { id, comments }: ThreadRead): Promise<CommentRead[]> {
    const all = await allFrom(comments, async (after) => {
      const next = await dataOf({
        host,
        ...questions.comments,
        variables: { thread: id, page, after },
      });

      return next;
    });

    return all;
  }

  return async ({ directory, pullRequest }) => {
    const answer = await readOrFailure(async () => {
      const { read, changed, pending, ...pull } = await untilUnchanged(async () => {
        const once = await readAll(pullRequest);

        return once;
      });

      if (changed) {
        return {
          kind: "unanswered" as const,
          reason: "The pull request's branches kept moving as its threads were read.",
        };
      }

      const threads = await Promise.all(
        read.map(async (one) => threadOf(one, await commentsOf(pullRequest.host, one))),
      );

      return {
        kind: "read" as const,
        ...pull,
        pending: pending.find(({ body }) => attemptOf(body) === undefined)?.url ?? null,
        threads: threads.flat(),
      };
    });

    if (answer.kind !== "read") {
      return answer;
    }

    // Those outdated threads were made on, as they've no line in the pull request's own any more.
    const made = answer.threads.flatMap(({ isOutdated, position }) =>
      isOutdated && position.made ? [position.made.commit] : [],
    );

    const commits = new Set([answer.head, answer.base, ...made]);

    return { ...answer, unfetched: await fetchCommits(directory, pullRequest, [...commits]) };
  };
}
