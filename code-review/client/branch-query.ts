import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { keepPreviousData } from "@tanstack/react-query";

import type { branchReviewRpc } from "../shared/branch-review";
import type { Branch } from "./branch-review";
import type { GivenBases } from "./comparison";
import { commitsOf } from "./refresh";

type Input = RpcInput<typeof branchReviewRpc>;

type ReadBranch = (input: Input) => Promise<RpcOutput<typeof branchReviewRpc>>;

// What how the branch changes files is read by, besides their paths.
interface BranchRead extends GivenBases {
  directory: string;
  hideWhitespace: boolean;
}

interface BranchQuery {
  queryKey: (string | boolean)[];
  queryFn: () => Promise<Branch | null>;
  enabled: boolean;
  staleTime: number;
  placeholderData: typeof keepPreviousData;
}

// What asks how the branch checked out changes the files at the paths since it left the default
// base, as a comparison works that out: as for a branch without a pull request, until that's been
// asked for.
export function branchInput(
  { directory, hideWhitespace, bases, pullRequest }: BranchRead,
  paths: readonly string[],
): Input {
  return { directory, paths, hideWhitespace, bases, pullRequest: pullRequest ?? null };
}

// The query of how the branch checked out in the directory changes the files at the paths, which
// comments are on, if any are, and of where it left its base, whose lines can be commented on, read
// again once its commits or its base may have changed, and once the pull request has been asked for,
// as a comparison is. While it's read of other paths, as once a file's first comment is made, or
// against another base, it's as last read.
export function branchQuery(
  given: BranchRead,
  paths: readonly string[],
  readBranch: ReadBranch,
): BranchQuery {
  const input = branchInput(given, paths);

  return {
    queryKey: [
      ...commitsOf(given.directory),
      "branch review",
      given.hideWhitespace,
      JSON.stringify([input.bases, input.pullRequest]),
      ...paths,
    ],
    queryFn: async () => {
      const { branch } = await readBranch(input);

      return branch;
    },
    enabled: given.pullRequest !== undefined,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  };
}
