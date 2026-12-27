import type { PullRequest } from "../shared/pull-request";
import { hashOf, mergeBaseOf } from "./commits";
import { git } from "./git";

// How long a fetch may take, in milliseconds, before it's given up, as from a host that never
// answers.
const longest = 60_000;

// Those of the commits that the repository hasn't.
async function missingOf(directory: string, commits: readonly string[]): Promise<string[]> {
  const found = await Promise.all(
    commits.map(async (commit) => {
      const hash = await hashOf(directory, commit);

      return hash === undefined ? [commit] : [];
    }),
  );

  return found.flat();
}

// Fetches the commits by their hashes from the pull request's repository, and answers why it
// couldn't, if it couldn't.
async function fetchAll(
  directory: string,
  { host, repository }: Pick<PullRequest, "host" | "repository">,
  commits: readonly string[],
  patience: number,
): Promise<string | null> {
  const url = `https://${host}/${repository}.git`;
  const signal = AbortSignal.timeout(patience);

  try {
    await git(directory, "fetch", [url, ...commits], [], { signal });

    return null;
  } catch (error) {
    return signal.aborted ? `${host} didn't answer in time` : String(error);
  }
}

// Fetches those of the commits that the repository hasn't from the pull request's repository, as
// whoever `gh` is signed in as, and answers why some of them couldn't be, or null once they're all
// here. A commit that the host hasn't any more, as one force-pushed over long ago, leaves the others
// to be fetched. Nothing's asked of the host where they're all here.
export async function fetchCommits(
  directory: string,
  pullRequest: Pick<PullRequest, "host" | "repository">,
  commits: readonly string[],
  patience = longest,
): Promise<string | null> {
  const missing = await missingOf(directory, commits);

  if (missing.length === 0) {
    return null;
  }

  const reason = await fetchAll(directory, pullRequest, missing, patience);
  // A host refuses the whole fetch for the first commit it hasn't.
  const others = missing.filter((commit) => reason?.includes(`not our ref ${commit}`) !== true);

  // Once more without that one, but not where it refused for something else.
  if (others.length < missing.length) {
    await fetchCommits(directory, pullRequest, others, patience);
  }

  return reason;
}

// The commit GitHub's diff of the pull request goes from: the merge base of the one its branch is
// at, its head, and the one its base was at. None while either isn't here, or where they have none
// here, as in a shallow clone, which hasn't the commits back to it.
export async function pullBaseOf(
  directory: string,
  { head, base }: { head: string; base: string },
): Promise<string | null> {
  const missing = await missingOf(directory, [head, base]);
  const found = missing.length === 0 ? await mergeBaseOf(directory, head, base) : null;

  return found;
}
