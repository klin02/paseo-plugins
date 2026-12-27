// Runs a task once fewer than so many of those given before it are running, which is its turn, and
// answers with what it does. One whose signal says to stop by its turn isn't run, and fails.
type Limited = <Result>(task: () => Promise<Result>, signal?: AbortSignal) => Promise<Result>;

// What runs the tasks it's given so many at a time at most, the others in the order given, as what
// each asks of the host would otherwise all be asked at once.
export function atMost(most: number): Limited {
  let running = 0;
  const waiting: (() => void)[] = [];

  // Once it's the turn of the task that waits.
  async function turn(): Promise<void> {
    if (running < most) {
      running += 1;

      return;
    }

    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  }

  return async (task, signal) => {
    await turn();

    try {
      if (signal?.aborted === true) {
        throw new Error("The task was told to stop before its turn.");
      }

      return await task();
    } finally {
      const next = waiting.shift();

      // The next to wait takes its turn over, so as many are running.
      if (next === undefined) {
        running -= 1;
      } else {
        next();
      }
    }
  };
}
