import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// The pull request of a workspace's branch, as Paseo has read it.
export const pullRequest = z.object({
  number: z.int().positive(),
  // The branch it's of, by the name it has in the worktree.
  branch: z.string(),
  // The branch it's into, by its name in the repository the pull request is in.
  base: z.string(),
  // That repository, as `owner/name`, and the host it's on, as `github.com`.
  repository: z.string(),
  host: z.string(),
  // Whether that's GitHub's, whose review threads show, rather than GitLab's or Gitea's, which give
  // the base alone.
  isGitHub: z.boolean(),
});

export type PullRequest = z.infer<typeof pullRequest>;

export const pullRequestRpc = defineRpc({
  name: "pull-request.read",
  input: z.object({ workspace: z.string() }),
  output: z.object({
    // Whether Paseo has read the worktree's git state, which it does only once a client shows the
    // workspace: until it has, whether there's a pull request isn't known.
    read: z.boolean(),
    // None where the branch checked out has none, or Paseo isn't signed in to the host it's on.
    pullRequest: pullRequest.nullable(),
  }),
});
