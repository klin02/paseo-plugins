import type { GitHubFailure } from "../shared/github";

// What GitHub answers, or that it didn't, as where the daemon couldn't be reached to ask it.
export async function answered<Answer>(
  ask: () => Promise<Answer>,
): Promise<Answer | Extract<GitHubFailure, { kind: "unanswered" }>> {
  try {
    const answer = await ask();

    return answer;
  } catch (error) {
    return { kind: "unanswered", reason: error instanceof Error ? error.message : String(error) };
  }
}
