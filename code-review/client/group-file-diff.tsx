import type { RpcOutput } from "@getpaseo/plugin";
import type { UseQueryOptions, UseQueryResult } from "@tanstack/react-query";
import { memo, useCallback, useMemo } from "react";
import type { ReactElement } from "react";

import type { diffRpc, groupRpc } from "../shared/diff";
import { DiffBody } from "./diff-body";
import type { DiffBodyProps } from "./diff-body";
import { useCollapsedFile } from "./find-page";
import type { GroupName, OpenFile } from "./groups";
import { Failed, Queried } from "./queried";

type Diff = RpcOutput<typeof diffRpc>;

type GroupRead = RpcOutput<typeof groupRpc>;

type DiffQuery = UseQueryOptions<Diff, Error, Diff, (string | boolean)[]>;

type ShownDiffProps = Omit<DiffBodyProps, "diff" | "scrolls">;

interface ExpandedDiffProps extends ShownDiffProps {
  diff: UseQueryResult<Diff>;
}

function ExpandedDiff({ diff, theme, ...shown }: ExpandedDiffProps): ReactElement {
  return (
    <Queried query={diff} theme={theme}>
      {(data) => <DiffBody diff={data} scrolls={false} theme={theme} {...shown} />}
    </Queried>
  );
}

interface GroupFileDiffProps extends Omit<
  ShownDiffProps,
  "file" | "onExpand" | "onReviewed" | "entireQuery"
> {
  group: GroupName;
  // The query of a file's diff with its lines, and with every line of the file where `entire` says.
  query: (file: OpenFile, entire: boolean) => DiffQuery;
  // The file as the group's read has it.
  read: GroupRead["files"][number];
  // Its diff read again with its lines, once they're asked for.
  expanded: UseQueryResult<Diff> | undefined;
  // Asks for the lines of the collapsed diff of the file at the path.
  onExpand: (path: string) => void;
  // Marks the file at the index as reviewed, or unmarks it, while this one can be marked.
  onReviewed: ((index: number) => void) | undefined;
}

// In place of the diff of a file marked as reviewed, which the find bar counts among those it
// doesn't find in.
function FoldedDiff({ view, fileIndex }: Pick<ShownDiffProps, "view" | "fileIndex">): null {
  useCollapsedFile(view, fileIndex, true);

  return null;
}

// The file's diff as the group's read has it, or why it couldn't be read, or as read again with its
// lines once they're asked for.
function FileOfGroup({
  group,
  query,
  read,
  expanded,
  onExpand,
  onReviewed,
  theme,
  ...shown
}: GroupFileDiffProps): ReactElement {
  const { fileIndex } = shown;
  const file = useMemo(() => ({ group, path: read.path }), [group, read.path]);

  const review = useMemo(
    () =>
      onReviewed &&
      (() => {
        onReviewed(fileIndex);
      }),
    [onReviewed, fileIndex],
  );

  const expand = useCallback(() => {
    onExpand(read.path);
  }, [onExpand, read.path]);

  const entireQuery = query(file, true);

  if (expanded !== undefined) {
    return (
      <ExpandedDiff
        diff={expanded}
        file={file}
        entireQuery={entireQuery}
        onExpand={expand}
        onReviewed={review}
        theme={theme}
        {...shown}
      />
    );
  }

  if ("error" in read) {
    return <Failed message={read.error} theme={theme} />;
  }

  return (
    <DiffBody
      diff={read}
      file={file}
      scrolls={false}
      entireQuery={entireQuery}
      onExpand={expand}
      onReviewed={review}
      theme={theme}
      {...shown}
    />
  );
}

interface MaybeFoldedProps extends GroupFileDiffProps {
  // Whether only its bar shows, as it's marked as reviewed.
  folded: boolean | undefined;
}

function DiffOfGroupFile({ folded, ...file }: MaybeFoldedProps): ReactElement {
  return folded === true ? (
    <FoldedDiff view={file.view} fileIndex={file.fileIndex} />
  ) : (
    <FileOfGroup {...file} />
  );
}

// Rendered again only once what it's rendered with changes, as the text selection reaching into the
// file or leaving it does, and not as it changes in the group's other files.
export const GroupFileDiff = memo(DiffOfGroupFile);
