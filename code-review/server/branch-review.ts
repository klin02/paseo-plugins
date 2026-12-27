import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";

import type { branchReviewRpc } from "../shared/branch-review";
import { hash, listedAt } from "../shared/comparison";
import { listCommittedFiles, readOfEach } from "./committed";
import { readComparison } from "./comparison";
import { diffOf } from "./diff";
import { withEveryLine } from "./every-line";
import type { UnhighlightedDiff } from "./highlight";

// A comparison of the branch checked out with a base it left: the two have a commit in common.
const leftBase = z.object({
  base: z.object({ name: z.string(), ref: z.string() }),
  mergeBase: hash,
  worktree: z.object({ commit: hash }),
});

type LeftBase = z.infer<typeof leftBase>;

type Input = RpcInput<typeof branchReviewRpc>;

// The branch checked out compared with the base it's reviewed against, the default one, if it left
// it.
async function comparedToReview({
  directory,
  bases,
  pullRequest,
}: Omit<Input, "paths">): Promise<LeftBase | undefined> {
  const given = { directory, bases, pullRequest };

  // Stryker disable next-line StringLiteral: anything else that names neither a branch nor a commit is compared as the default base and the worktree are.
  const comparison = await readComparison({ ...given, base: "default", head: "worktree" });

  return leftBase.safeParse(comparison).data;
}

type BranchFile = NonNullable<RpcOutput<typeof branchReviewRpc>["branch"]>["files"][number];

// The lines of the file's diff, and of the version it goes to, without highlighting.
function plain(path: string, { hunks, contents }: UnhighlightedDiff): BranchFile {
  return {
    path,
    hunks: hunks.map((hunk) => ({
      ...hunk,
      lines: hunk.lines.map((line) => ({ ...line, runs: [] })),
    })),
    contents: contents.new.map((text) => ({ text, runs: [] })),
  };
}

export async function readBranch({
  directory,
  paths,
  hideWhitespace,
  ...given
}: Input): Promise<RpcOutput<typeof branchReviewRpc>> {
  const comparison = await comparedToReview({ directory, ...given });

  if (comparison === undefined) {
    return { branch: null };
  }

  const { base, mergeBase: from, worktree } = comparison;
  const to = worktree.commit;
  const { files } = await listCommittedFiles({ directory, from, to });

  const read = await readOfEach(
    directory,
    { options: [from, to] },
    paths.map((path) => listedAt(files, path)),
    hideWhitespace,
    async (changes, { path }) => {
      const version = { path, to: { commit: to } };
      const entire = await withEveryLine(directory, version, changes, diffOf(changes));

      return entire;
    },
  );

  return {
    branch: {
      base: base.name,
      mergeBase: { ref: base.ref, commit: from },
      files: read.flatMap((file) => ("error" in file ? [] : [plain(file.path, file.read)])),
    },
  };
}
