import type { RpcOutput } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useCallback, useContext, useState } from "react";

import type { groupRpc } from "../shared/diff";
import { fileBar, KeyboardFocusContext } from "./focus";
import { diffOf } from "./groups";
import type { GroupName } from "./groups";
import { isMarked, MarksContext } from "./marks";
import { useLatest } from "./web";

type GroupRead = RpcOutput<typeof groupRpc>;

// A file of a group's view, as it's marked as reviewed.
interface MarkedInGroup {
  shown: GroupRead["files"][number];
  // Whether it's marked, if it can be.
  reviewed: boolean | undefined;
  // While it's marked, whether its diff shows all the same, and whether only its bar does.
  unfolded: boolean;
  folded: boolean;
  // Marks the file at the index, or unmarks it, with focus in its diff, while this one can be
  // marked.
  onDiffReviewed: ((index: number) => void) | undefined;
}

interface ReviewedInGroupProps {
  group: GroupName;
  files: GroupRead["files"];
  // Called with a file's index just before it's marked.
  onRun: (index: number) => void;
  // The files, with what marks one, or unmarks it, by its index, and what shows a marked one's diff,
  // or hides it again, by its path.
  children: (
    files: MarkedInGroup[],
    onReviewed: (index: number) => void,
    onFold: (path: string) => void,
  ) => ReactElement;
}

// The group's files, as they're marked as reviewed: of one that is, only its bar shows, unless its
// diff was asked for since it was marked. As one's marked, its diff goes, so first `onRun` scrolls
// the view up to its start, and focus, if it's in its diff, moves to its bar.
export function ReviewedInGroup({
  group,
  files,
  onRun,
  children,
}: ReviewedInGroupProps): ReactElement {
  const { marked, toggle } = useContext(MarksContext);
  const focus = useContext(KeyboardFocusContext);
  const [unfolded, setUnfolded] = useState<readonly string[]>([]);

  const reviewed = files.map((file) =>
    isMarked(marked, { group, path: file.path }, diffOf(file)?.kind),
  );

  // One marked again shows only its bar again.
  const still = unfolded.filter((path) => marked[group]?.has(path) === true);

  if (still.length < unfolded.length) {
    setUnfolded(still);
  }

  const latest = useLatest({ files, reviewed });

  const onReviewed = useCallback(
    (index: number) => {
      const now = latest.current;

      if (now.reviewed[index] === false) {
        onRun(index);
      }

      toggle(
        group,
        now.files.slice(index, index + 1).map(({ path }) => path),
      );
    },
    [latest, group, toggle, onRun],
  );

  const onDiffReviewed = useCallback(
    (index: number) => {
      if (latest.current.reviewed[index] === false) {
        focus.toBarAt([index, fileBar]);
      }

      onReviewed(index);
    },
    [latest, focus, onReviewed],
  );

  const onFold = useCallback((path: string) => {
    setUnfolded((paths) =>
      paths.includes(path) ? paths.filter((other) => other !== path) : [...paths, path],
    );
  }, []);

  const inGroup = files.map((shown, index) => ({
    shown,
    reviewed: reviewed[index],
    unfolded: still.includes(shown.path),
    folded: reviewed[index] === true && !still.includes(shown.path),
    onDiffReviewed: reviewed[index] === undefined ? undefined : onDiffReviewed,
  }));

  return <>{children(inGroup, onReviewed, onFold)}</>;
}
