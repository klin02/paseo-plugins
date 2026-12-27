import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useContext, useLayoutEffect, useMemo, useState } from "react";

import { branchReviewRpc } from "../shared/branch-review";
import { threadPlacesRpc } from "../shared/pull-threads";
import { branchQuery } from "./branch-query";
import { reviewBaseOf } from "./branch-review";
import type { GivenBases } from "./comparison";
import { KeyboardFocusContext } from "./focus";
import type { OpenFile } from "./groups";
import { KeyHintsContext } from "./hint-store";
import { PullReadContext, PullThreadsContext } from "./pull-context";
import type { PullThreads } from "./pull-context";
import { placesQuery } from "./pull-queries";
import {
  foldedOf,
  hasVisits,
  listedThreads,
  threadKey,
  threadsOnLines,
  visitableThreads,
} from "./pull-threads";
import { KeptRepliesContext, repliesOn } from "./replying";
import type { ReviewKeys } from "./review-keys";
import type { Opens } from "./review-list";
import { revealer, visiting } from "./visiting";
import type { Revealing } from "./visiting";
import { useLatest } from "./web";

interface PlacedThreadsProps {
  // The worktree's.
  directory: string;
  // Whether diffs are read with whitespace changes hidden.
  hideWhitespace: boolean;
  // What the default base, which the branch is reviewed against, is worked out by.
  given: GivenBases;
  // The files each group lists, as a thread pressed opens one, once they're listed, and what opens
  // one of them.
  listed: Opens | undefined;
  onOpen: (file: OpenFile) => void;
  // What keys anywhere in the panel move through the threads with.
  keys: Pick<ReviewKeys, "addThreadSteps">;
  // The diffs they show in, and the review.
  children: (threads: PullThreads) => ReactNode;
}

// Where each of the pull request's threads is here, by its ID, once it's known, following its lines as
// the files change, by git, in the versions the review numbers lines in.
function usePlaces({
  directory,
  hideWhitespace,
  given,
}: Pick<PlacedThreadsProps, "directory" | "hideWhitespace" | "given">) {
  const { read } = useContext(PullReadContext);
  const readBranch = useRpc(branchReviewRpc);
  const askPlaces = useRpc(threadPlacesRpc);

  const { data: branch } = useQuery({
    ...branchQuery({ directory, hideWhitespace, ...given }, [], readBranch),
    enabled: read !== undefined,
  });

  const { data: places } = useQuery(
    placesQuery(directory, read, reviewBaseOf(branch), hideWhitespace, askPlaces),
  );

  return useMemo(() => new Map(places), [places]);
}

// The IDs of the threads of the pull request that replies are pending to.
function useReplied(): ReadonlySet<string> {
  const { read } = useContext(PullReadContext);
  const replies = useContext(KeptRepliesContext)?.replies;
  const page = read?.url;

  return useMemo(
    () => new Set(repliesOn(replies ?? [], page).map(({ thread }) => thread)),
    [replies, page],
  );
}

// The pull request's threads where they are here, for the diffs in it to show under their lines, and
// the review to list. A resolved one is folded until it's unfolded, but while a reply is pending to
// it, and has the unchanged lines it's on show only then, or once the review's shown it there, or it's
// been resolved here, so that it can be unresolved.
export function PlacedThreads({ children, ...props }: PlacedThreadsProps): ReactElement {
  const { keys, listed: opens, onOpen } = props;
  const { pullRequest, read, onResolve } = useContext(PullReadContext);
  const focus = useContext(KeyboardFocusContext);
  const places = usePlaces(props);
  const replied = useReplied();
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  const [revealing, setRevealing] = useState<Revealing>();
  const threads = read?.threads;

  const listed = useMemo(
    () => listedThreads(threads ?? [], places, opens),
    [threads, places, opens],
  );

  const latest = useLatest({ listed: visitableThreads(listed), onOpen, pullRequest, onResolve });
  const visits = useMemo(() => visiting(focus, () => latest.current), [focus, latest]);
  const reveal = useMemo(() => revealer(focus, setRevealing), [focus]);

  const hints = useContext(KeyHintsContext);
  const hasThreads = hasVisits(visitableThreads(listed));

  useLayoutEffect(() => keys.addThreadSteps(visits.onStep), [keys, visits]);
  useLayoutEffect(() => {
    hints.having({ threads: hasThreads });
  }, [hints, hasThreads]);

  const changes = useMemo<Pick<PullThreads, "onFold" | "onResolve" | "onShow">>(() => {
    function onFold(thread: string, isFolded: boolean): void {
      setFolds((now) => new Map([...now, [thread, isFolded]]));
    }

    function hold(thread: string): void {
      setHeld((now) => new Set([...now, thread]));
    }

    return {
      onFold,
      onResolve: ({ id, isResolved }) => {
        const of = latest.current.pullRequest;

        if (of !== undefined) {
          hold(id);
          setFolds((now) => new Map([...now].filter(([each]) => each !== id)));
          void latest.current.onResolve({ pullRequest: of, thread: id, isResolved: !isResolved });
        }
      },
      onShow: ({ thread, file }, reply = threadKey(thread)) => {
        if (file !== undefined) {
          hold(thread.id);
          onFold(thread.id, false);
          reveal(reply, file, latest.current.onOpen);
        }
      },
    };
  }, [reveal, latest]);

  const shown = useMemo<PullThreads>(
    () => ({
      ...visits,
      ...changes,
      listed,
      onLines: threadsOnLines(listed, new Set([...held, ...replied])),
      folded: foldedOf(listed, folds, replied),
      revealing,
    }),
    [visits, changes, listed, held, replied, folds, revealing],
  );

  return <PullThreadsContext value={shown}>{children(shown)}</PullThreadsContext>;
}
