import type { ReactElement } from "react";

import { LabelRow } from "./diff-label";
import { useCollapsedFile } from "./find-page";
import { Hunks } from "./hunks";
import type { HunksProps } from "./hunks";
import { labelOf, showsLines } from "./labels";
import { ModeBar } from "./mode-bar";

export interface DiffBodyProps extends HunksProps {
  // Scrolls the view to show the diff of its file at the index from its start.
  onShowFile: (fileIndex: number) => void;
  // Asks for a collapsed diff's lines.
  onExpand: () => void;
}

// What's shown instead of a diff without lines, if it has none, with a button that shows a
// collapsed one's.
function Label({ diff, onExpand, theme }: Pick<DiffBodyProps, "diff" | "onExpand" | "theme">) {
  const label = labelOf(diff);

  return label === undefined ? null : (
    <LabelRow label={label} diff={diff} onExpand={onExpand} theme={theme} />
  );
}

// The diff's mode change, if it has one, above its hunks, or what's shown instead of a diff without
// lines, and under it, for a diff labelled though it's read with its lines, as a rename on its own,
// those of them a comment keeps shown.
export function DiffBody(props: DiffBodyProps): ReactElement {
  const { diff, file, view, fileIndex, onExpand, theme } = props;

  useCollapsedFile(view, fileIndex, diff.collapsed !== undefined);

  return (
    <>
      {diff.mode === undefined ? null : (
        <ModeBar
          mode={diff.mode}
          version={diff.version}
          file={file}
          fileIndex={fileIndex}
          onShow={props.onShowFile}
          onFileRun={props.onFileRun}
          onReviewed={props.onReviewed}
          controls={props.controls}
          theme={theme}
        />
      )}
      <Label diff={diff} onExpand={onExpand} theme={theme} />
      {showsLines(diff) ? <Hunks {...props} /> : null}
    </>
  );
}
