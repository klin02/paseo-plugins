// What answers a request about a directory.
type Answer<Input extends { directory: string }, Output> = (input: Input) => Promise<Output>;

// What answers requests in turn.
interface Turns {
  // Answers as the function does, with what waits for it waiting until it has.
  first: <Input extends { directory: string }, Output>(
    answer: Answer<Input, Output>,
  ) => Answer<Input, Output>;
  // Answers as the function does, once all of the first that reached it before, of the directory,
  // are answered, whether or not they could be.
  after: <Input extends { directory: string }, Output>(
    answer: Answer<Input, Output>,
  ) => Answer<Input, Output>;
}

// Waits until both are done, whether or not the one answering can be.
async function settled(
  before: Promise<void> | undefined,
  answering: Promise<unknown>,
): Promise<void> {
  await Promise.allSettled([answering]);
  await before;
}

// Has some requests about a directory answered before others that reach the server while they're
// still being answered, as a file marked as reviewed, and then staged at once, is marked as its diff
// showed it, which staging it changes.
export function turns(): Turns {
  const answered = new Map<string, Promise<void>>();

  return {
    first: (answer) => async (input) => {
      const { directory } = input;
      const answering = answer(input);

      answered.set(directory, settled(answered.get(directory), answering));

      const output = await answering;

      return output;
    },
    after: (answer) => async (input) => {
      await answered.get(input.directory);

      const output = await answer(input);

      return output;
    },
  };
}
