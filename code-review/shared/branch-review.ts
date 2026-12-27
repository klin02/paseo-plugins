import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

import { diff, hideWhitespace } from "./diff";
import { bases } from "./kept-base";
import { pullRequest } from "./pull-request";
import { mergeBase } from "./review";

// How the branch checked out changes the files at the paths, since it left the default base, as
// comparison.read works that out by the bases and the pull request it's given too, for a review to
// tell which of the lines HEAD has the branch added, and which the merge base has, and to send the
// comments on those as a review of the branch against its base.
export const branchReviewRpc = defineRpc({
  name: "review.branch",
  input: z.object({
    directory: z.string(),
    paths: z.array(z.string()).readonly(),
    hideWhitespace,
    bases,
    pullRequest: pullRequest.nullable(),
  }),
  output: z.object({
    // None without a base, while HEAD has no commit, or where the two have no common history.
    branch: z
      .object({
        // The base, by its name, a remote branch's with its remote, as `origin/main`.
        base: z.string(),
        // Where the branch left it.
        mergeBase,
        // Each of the files, by its path in HEAD, or in the merge base once it's deleted, with the
        // hunks of its diff, as `git diff base...HEAD` has it, none where the branch changes none of
        // its lines, and every line of HEAD's version, whose lines aren't highlighted, as the agent
        // isn't sent that. One whose diff can't be read isn't among them.
        files: z.array(diff.pick({ hunks: true, contents: true }).extend({ path: z.string() })),
      })
      .nullable(),
  }),
});
