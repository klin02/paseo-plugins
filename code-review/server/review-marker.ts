const marker = /^<!-- better-diff:(?<attempt>[\da-f-]+) -->$/u;

// The text of a review that Better Diff is posting, while only whoever posts it sees that, by which it
// knows its own again: a comment that GitHub shows nobody, with the ID of the attempt to post it.
export function markerOf(attempt: string): string {
  return `<!-- better-diff:${attempt} -->`;
}

// The attempt a review with the text is of, or undefined where Better Diff didn't make it.
export function attemptOf(body: string): string | undefined {
  const { attempt } = marker.exec(body.trim())?.groups ?? {};

  return attempt;
}
