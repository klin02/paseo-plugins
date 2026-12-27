import type { ReactElement } from "react";
import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import type { ViewProps } from "react-native";
import { View } from "react-native";

import type { BarRequests } from "./bar-requests";
import { KeyboardFocusContext } from "./focus";
import type { HunkEnd } from "./focus";
import type { OpenFile } from "./groups";
import type { Cursor } from "./line-cursor";
import { useLatest } from "./web";

// A hunk whose bar keys move focus to, and whose lines they select.
export interface FocusedHunk {
  index: number;
  file: OpenFile;
  // Its file's index in the view.
  fileIndex: number;
  // What asks the hunk's lines to show the bar over them, as once the keyboard selects them, or to
  // start a comment on them, and what asks for focus back in them.
  requests: BarRequests;
  // Called with the hunk's index to scroll the view to show the hunk from its start.
  onShow: (hunk: number) => void;
}

interface HunkFocusProps extends FocusedHunk, ViewProps {
  // What selects the hunk's lines.
  lines: { enter: (end: HunkEnd) => void; select: (lines: Cursor) => void };
}

// The hunk's bar itself, which the panel's keyboard focus moves to, showing the hunk or selecting its
// lines, and which takes focus back into them once a comment on them asks.
export function HunkFocus({
  file: { group, path },
  fileIndex,
  index,
  requests,
  onShow,
  lines,
  ...bar
}: HunkFocusProps): ReactElement {
  const element = useRef<View>(null);
  const focus = useContext(KeyboardFocusContext);
  const latest = useLatest(lines);

  useLayoutEffect(
    () =>
      focus.addStop({
        file: { group, path },
        at: [fileIndex, index],
        focus: () => {
          element.current?.focus();
        },
        show: () => {
          onShow(index);
        },
        enter: (end) => {
          latest.current.enter(end);
        },
      }),
    [focus, group, path, fileIndex, index, onShow, latest],
  );

  useEffect(
    () =>
      requests.onEnter(index, (entered) => {
        focus.toBarAt([fileIndex, index]);

        if (entered !== undefined) {
          latest.current.select(entered);
        }
      }),
    [focus, requests, fileIndex, index, latest],
  );

  return (
    <View
      ref={element}
      tabIndex={-1}
      role="group"
      accessibilityLabel={`Hunk ${index + 1} of ${path}`}
      {...bar}
    />
  );
}
