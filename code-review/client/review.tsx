import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";

import { branchReviewRpc } from "../shared/branch-review";
import { diffRpc } from "../shared/diff";
import type { ReviewChange } from "../shared/review";
import { bothDiffs } from "./attachment";
import { branchQuery } from "./branch-query";
import { restored, saved } from "./comments";
import type { Editing, ReviewComment, SentReview } from "./comments";
import type { GivenBases } from "./comparison";
import { KeyboardFocusContext } from "./focus";
import type { OpenFile } from "./groups";
import { fileKey } from "./numbering";
import type { CommentedFile } from "./numbering";
import { PlacedThreads } from "./placed-threads";
import {
  commentedPaths,
  commentsByPath,
  keptPaths,
  threadsByPath,
  versionsByPath,
  writtenNowhere,
} from "./placing";
import { PullReadContext } from "./pull-context";
import type { PullThreads } from "./pull-context";
import { holdsLinesOf, unresolvedOf } from "./pull-threads";
import type { Questions } from "./questions";
import {
  KeptRepliesContext,
  RepliesContext,
  repliesOf,
  replyNowhere,
  visitableReplies,
} from "./replying";
import type { Replies, Replying } from "./replying";
import { ReviewBar } from "./review-bar";
import { ReviewContext } from "./review-context";
import type { Review } from "./review-context";
import { visitable } from "./review-keys";
import type { ReviewKeys } from "./review-keys";
import { openFileOf, reviewList } from "./review-list";
import type { Opens, ShownFile } from "./review-list";
import { ThreadSending } from "./send-threads";
import { revealer, visiting } from "./visiting";
import type { Revealing } from "./visiting";
import { useLatest } from "./web";

type Diff = RpcOutput<typeof diffRpc>;

// Both diffs of each of the files at the paths, which comments are on, or being written on, with
// every line of the file, as the unchanged lines around the hunks can be commented on, and the
// comments are placed on the lines of the file's versions, once they're read. The same while what's
// read is.
function useReviewedDiffs(directory: string, hideWhitespace: boolean, paths: readonly string[]) {
  const readDiff = useRpc(diffRpc);
  const files = useMemo(() => bothDiffs(paths), [paths]);

  const combine = useCallback(
    (results: UseQueryResult<Diff>[]) => results.map(({ data }) => data),
    [],
  );

  const read = useQueries({
    queries: files.map(({ diff, path }) => ({
      queryKey: [directory, "diff", diff, path, true, true, hideWhitespace],
      queryFn: async () => {
        const diffRead = await readDiff({
          directory,
          path,
          side: diff,
          expand: true,
          entire: true,
          hideWhitespace,
        });

        return diffRead;
      },
    })),
    combine,
  });

  return useMemo(() => {
    const diffs = new Map(files.map((file, at) => [fileKey(file), read[at]]));

    return (file: CommentedFile): Diff | undefined => diffs.get(fileKey(file));
  }, [files, read]);
}

// The paths of the files the comments are on, and the one being written is, if any, the same while
// they're the same ones, as keptPaths has them.
function useCommentedPaths(
  comments: readonly ReviewComment[],
  editing: Editing | undefined,
): readonly string[] {
  const now = commentedPaths(comments, editing);
  const [paths, setPaths] = useState<readonly string[]>(now);
  const kept = keptPaths(paths, now);

  if (kept !== paths) {
    setPaths(kept);
  }

  return kept;
}

// What's being written, one at a time: a comment, or a reply to a thread of the pull request.
interface BeingWritten {
  comment: Editing | undefined;
  reply: Replying | undefined;
}

const nothingWritten: BeingWritten = { comment: undefined, reply: undefined };

// The replies pending to the threads of the branch's pull request, with the one being written.
function useReplies(
  replying: Replying | undefined,
  written: { current: string },
  onWriting: (writing: BeingWritten) => void,
): Replies {
  const { read } = useContext(PullReadContext);
  const kept = useContext(KeptRepliesContext);
  const page = read?.url;

  return useMemo(
    () =>
      repliesOf(kept, page, {
        replying,
        written,
        onReplying: (reply) => {
          onWriting({ ...nothingWritten, reply });
        },
      }),
    [kept, page, replying, written, onWriting],
  );
}

interface ReviewProviderProps {
  // The worktree's, and its workspace's ID, whose agents the comments are sent to.
  directory: string;
  workspace: string;
  // Those pending, what they're to be sent with, and what changes them.
  comments: readonly ReviewComment[];
  message: string;
  onChange: (...changes: ReviewChange[]) => void;
  // The files each group lists, as a comment pressed opens one, once they're listed: the worktree's
  // groups', and as COMMITTED FILES, the branch's, and what opens a file of either.
  listed: Opens | undefined;
  onOpen: (file: OpenFile) => void;
  // What asks before a comment's deleted, or the review discarded, as before the panel's actions.
  questions: Questions;
  // What keys anywhere in the panel open the review with, and the panel's ID.
  keys: ReviewKeys;
  panel: string;
  // Whether diffs are read with whitespace changes hidden.
  hideWhitespace: boolean;
  // What the default base, which the branch is reviewed against, is worked out by.
  given: GivenBases;
  theme: PluginTheme;
  // The diffs commented on.
  children: ReactNode;
}

interface ReviewingProps extends ReviewProviderProps {
  // The pull request's threads, where they are here.
  threads: PullThreads;
}

// Has the diffs in it comment on their lines, one comment being written at a time: starting another
// leaves the one being written. A comment's line is numbered as the review the agent reads numbers
// it, so it shows in whichever of its file's diffs has it, and follows its line as the file
// changes, placed on it in the file's versions as its diffs are read now. Under them, while comments
// are pending, a bar opens the review of them, which sends them to an agent, and shows any of them
// in the diff that has its line, an uncommitted one, or else the branch's committed one, where it
// stands out for a moment. Once a review's sent, until another comment's started, the bar restores
// it, its comments pending again, as for sending it to another agent. While the comment being
// written, or an edit of one saved, shows under no line, as its line is changed, the bar says so,
// and discards it.
function Reviewing({
  comments,
  onChange,
  listed,
  onOpen,
  questions,
  keys,
  threads,
  children,
  ...bar
}: ReviewingProps): ReactElement {
  const [writing, setWriting] = useState(nothingWritten);
  const { comment: editing, reply: replying } = writing;
  const [restorable, setRestorable] = useState<SentReview>();
  const written = useRef("");
  const [revealing, setRevealing] = useState<Revealing>();
  const focus = useContext(KeyboardFocusContext);
  const reveal = useMemo(() => revealer(focus, setRevealing), [focus]);
  const { onLines: pullThreads } = threads;
  const replies = useReplies(replying, written, setWriting);
  const paths = useCommentedPaths(comments, editing);
  const { directory, hideWhitespace, given } = bar;
  const diffOf = useReviewedDiffs(directory, hideWhitespace, paths);
  const readBranch = useRpc(branchReviewRpc);

  const { data: branch } = useQuery(
    branchQuery({ directory, hideWhitespace, ...given }, paths, readBranch),
  );

  const versions = useMemo(() => versionsByPath(paths, diffOf, branch), [paths, diffOf, branch]);

  const threadsIn = useMemo(() => threadsByPath(comments, versions), [comments, versions]);

  const commentsIn = useMemo(
    () => commentsByPath(pullThreads, threadsIn, editing, versions),
    [pullThreads, threadsIn, editing, versions],
  );

  const inOrder = useMemo(
    () => [
      ...visitable(
        reviewList(comments, diffOf, branch).flatMap((file) => file.comments),
        listed,
      ),
      ...visitableReplies(threads.listed, threads.folded, replies.to),
    ],
    [comments, diffOf, branch, listed, threads, replies],
  );

  const latest = useLatest({ listed: inOrder, onOpen });
  const visits = useMemo(() => visiting(focus, () => latest.current), [focus, latest]);

  useLayoutEffect(() => keys.addSteps(visits.onStep), [keys, visits]);

  const base = branch?.mergeBase;

  const review = useMemo<Review>(
    () => ({
      ...visits,
      base,
      commentsIn,
      commentedOn: (path) => paths.includes(path) || holdsLinesOf(pullThreads, path),
      editing,
      revealing,
      onStart: (target, keyed = false) => {
        written.current = "";
        setWriting({
          ...nothingWritten,
          comment: { target, id: undefined, where: "line", keyed },
        });
        setRestorable(undefined);
      },
      onEdit: (comment, where, keyed = false) => {
        written.current = comment.body;
        setWriting({
          ...nothingWritten,
          comment: { target: comment, id: comment.id, said: comment.body, where, keyed },
        });
      },
      written: () => written.current,
      onWrite: (text) => {
        written.current = text;
      },
      onCancel: () => {
        setWriting(nothingWritten);
      },
      onSave: (text) => {
        const change = editing === undefined ? undefined : saved(comments, editing, text);

        setWriting(nothingWritten);

        if (change !== undefined) {
          onChange(change);
        }
      },
      onDelete: (id) => {
        visits.onVisit(id);
        onChange({ kind: "delete", id });
      },
      questions,
    }),
    [
      base,
      commentsIn,
      paths,
      pullThreads,
      editing,
      revealing,
      comments,
      onChange,
      visits,
      questions,
    ],
  );

  // The file whose diff has the comment's line, as a group lists it, if one does.
  function listedFile(shown: ShownFile): OpenFile | undefined {
    return listed === undefined ? undefined : openFileOf(shown, listed);
  }

  return (
    <ReviewContext value={review}>
      <RepliesContext value={replies}>
        <View style={{ flex: 1 }}>{children}</View>
        <ReviewBar
          comments={comments}
          replies={replies.pending}
          onChange={onChange}
          unresolved={unresolvedOf(threads.listed)}
          restorable={restorable}
          onRestore={() => {
            if (restorable !== undefined) {
              onChange(restored(comments, restorable));
              setRestorable(undefined);
            }
          }}
          onSent={setRestorable}
          writtenNowhere={
            writtenNowhere(editing, commentsIn) ?? replyNowhere(replying, pullThreads)
          }
          onDiscardWritten={() => {
            setWriting(nothingWritten);
          }}
          diffOf={diffOf}
          branch={branch}
          onShow={(comment, shown) => {
            const file = listedFile(shown);

            if (file !== undefined) {
              reveal(comment.id, file, onOpen);
            }
          }}
          canShow={(file) => listedFile(file) !== undefined}
          onShowThread={threads.onShow}
          questions={questions}
          keys={keys}
          {...bar}
        />
      </RepliesContext>
    </ReviewContext>
  );
}

// The review, with the pull request's threads where they are here, and what sends them to an agent.
export function ReviewProvider(props: ReviewProviderProps): ReactElement {
  return (
    <PlacedThreads {...props}>
      {(threads) => (
        <ThreadSending workspace={props.workspace} theme={props.theme}>
          <Reviewing {...props} threads={threads} />
        </ThreadSending>
      )}
    </PlacedThreads>
  );
}
