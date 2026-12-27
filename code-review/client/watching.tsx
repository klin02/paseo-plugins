import type { ReactElement, RefObject } from "react";
import { useEffect, useRef } from "react";

import { watchRpc } from "../shared/changes";
import { refreshOnChanges } from "./refresh";
import type { Following } from "./refresh";
import { Subscribed } from "./subscribed";

// What's read of a directory that changes together, as its worktree's changes do, or its
// repository's commits and branches.
interface Followed {
  // The version it was read at, undefined until it's read, or an empty one, which none is, if it
  // couldn't be.
  from: string | undefined;
  // Shows it as it is once at the version, or later.
  refresh: (version: string) => Promise<void>;
}

// What hears the versions of what's followed, and refreshes it whenever it's told of another than
// it shows, once it's read.
function useFollowing({ from, refresh }: Followed): RefObject<Following | undefined> {
  const following = useRef<Following>(undefined);

  useEffect(() => {
    const stopping = new AbortController();

    following.current = refreshOnChanges(refresh, stopping.signal);

    return () => {
      stopping.abort();
    };
  }, [refresh]);

  // After every render, as it takes only the first version it's given: one made once what it
  // follows was read, as `refresh` changes, is given its version too.
  useEffect(() => {
    if (from !== undefined) {
      following.current?.read(from);
    }
  });

  return following;
}

interface RefreshOnChangesProps {
  directory: string;
  // The worktree's changes, and the repository's commits and branches: each is read again only
  // once the server tells that it may have changed, so that what an agent saves doesn't have what's
  // committed read again, and one that can't be read doesn't keep the other from being.
  changes: Followed;
  commits: Followed;
}

// Shows the directory's changes, and its commits, as they are whenever the server tells that they
// may have changed, as while an agent edits its files, or commits them, once they're first read. It
// subscribes only once the changes are, as the server looks at the files at once for a new
// subscriber, which beside the read's look would slow both where git status is slow. The server
// tells of the versions anew each time it's subscribed to, as once Paseo is connected again, or a
// while after the server stopped telling. Shows nothing itself.
export function RefreshOnChanges({
  directory,
  changes,
  commits,
}: RefreshOnChangesProps): ReactElement | null {
  const followingChanges = useFollowing(changes);
  const followingCommits = useFollowing(commits);

  return changes.from === undefined ? null : (
    <Subscribed
      contract={watchRpc}
      input={{ directory }}
      onEvent={(told) => {
        followingChanges.current?.told(told.version);
        followingCommits.current?.told(told.commits);
      }}
    />
  );
}
