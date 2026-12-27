import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import { pullRequest } from "../shared/pull-request";
import type { PullRequest, pullRequestRpc } from "../shared/pull-request";
import { repositoryAt } from "../shared/remote-urls";
import { remotesConfigured, remotesFetched } from "./remotes";

// What of a workspace, as Paseo's API gives it, says which pull request its branch has. It has
// neither part until Paseo has read the worktree's git state, and no pull request where the branch
// has none, or Paseo isn't signed in to the host it's on.
interface WorkspaceRead {
  // What the host it's on runs, as `github` or `gitlab`. A Paseo that reads only GitHub's doesn't say.
  forge?: string | undefined;
  gitRuntime?: { currentBranch?: string | null | undefined } | null | undefined;
  githubRuntime?:
    | {
        pullRequest?:
          | {
              number?: number | undefined;
              // Its page's, on its host.
              url: string;
              // `open`, `merged`, or `closed` without being merged.
              state: string;
              baseRefName: string;
              repoOwner?: string | undefined;
              repoName?: string | undefined;
            }
          | null
          | undefined;
      }
    | null
    | undefined;
}

// What of Paseo's API the plugin's server reads a workspace with.
interface Host {
  workspaces: { ref: (workspace: string) => { refresh: () => Promise<WorkspaceRead | null> } };
}

// The pull request of the workspace's branch, but for one closed without being merged, as its
// branch isn't going into its base any more.
function pullRequestOf({
  forge = "github",
  gitRuntime,
  githubRuntime,
}: WorkspaceRead): PullRequest | null {
  const read = githubRuntime?.pullRequest;

  if (!read) {
    return null;
  }

  const { number, url, state, baseRefName, repoOwner, repoName } = read;

  const repository =
    repoOwner === undefined || repoName === undefined ? undefined : `${repoOwner}/${repoName}`;

  const found = pullRequest.safeParse({
    number,
    branch: gitRuntime?.currentBranch,
    base: baseRefName,
    repository,
    host: repositoryAt(url)?.host,
    isGitHub: forge === "github",
  });

  return found.success && state !== "closed" ? found.data : null;
}

export async function readPullRequest(
  { workspace }: RpcInput<typeof pullRequestRpc>,
  { paseo }: { paseo: Host },
): Promise<RpcOutput<typeof pullRequestRpc>> {
  const read = (await paseo.workspaces.ref(workspace).refresh()) ?? {};

  return {
    read: Boolean(read.gitRuntime && read.githubRuntime),
    pullRequest: pullRequestOf(read),
  };
}

// The branches here with the name of the pull request's base, by their full names, the likeliest
// first. Those known to be it, as last fetched, are of the remotes whose URLs name the repository the
// pull request is in, on the host it's on: by the name its own URL has for that, or `origin`'s, by
// which Paseo finds the pull request, as ssh can have another name for the host. A remote's URL is
// the one the config gives it, or the one its `insteadOf` writes for that, as either can be the one
// that names the repository: the first for one fetched through a proxy, the second for one whose URL
// is shortened. Then come its namesakes, which may not be it: those of the remotes whose URLs name
// the repository on another host, as a mirror's, or on the same one by another of ssh's names for
// it, `origin`'s, which is another repository's where that's a fork, but the same one where the URL
// goes by another name, as one from before it was renamed, and the local one, which can have been
// left where it was long ago.
export async function pullRequestBases(
  directory: string,
  { base, repository, host }: PullRequest,
): Promise<["pullRequest" | "namesake", string][]> {
  const [configured, fetched] = await Promise.all([
    remotesConfigured(directory),
    remotesFetched(directory),
  ]);

  const remotes = [...configured, ...fetched].map(({ remote, url }) => ({
    remote,
    at: repositoryAt(url),
  }));

  const origins = remotes.filter(({ remote }) => remote === "origin");
  const hosts = new Set([host, ...origins.map(({ at }) => at?.host)]);

  const named = remotes.flatMap(({ remote, at }) =>
    at?.name === repository.toLowerCase() ? [{ remote, isKnown: hosts.has(at.host) }] : [],
  );

  // Each once, though several of its URLs name the repository.
  const known = new Set(named.flatMap(({ remote, isKnown }) => (isKnown ? [remote] : [])));

  const elsewhere = new Set(named.flatMap(({ remote }) => (known.has(remote) ? [] : [remote])));

  return [
    ...[...known].map((remote): ["pullRequest", string] => [
      "pullRequest",
      `refs/remotes/${remote}/${base}`,
    ]),
    ...[...elsewhere, "origin"].map((remote): ["namesake", string] => [
      "namesake",
      `refs/remotes/${remote}/${base}`,
    ]),
    ["namesake", `refs/heads/${base}`],
  ];
}
