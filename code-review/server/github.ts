import { z } from "zod";

import type { GitHubFailure } from "../shared/github";
import type { PullRequest } from "../shared/pull-request";
import { ask } from "./gh";
import type { Answer } from "./gh";

type Question<T> = Parameters<typeof ask<T>>[0];

type Unanswered = Exclude<Answer<never>, { kind: "answered" }>;

// What came of asking, as the client's told of it: each reason GitHub gives, once.
export function failureOf(answer: Unanswered): GitHubFailure {
  return answer.kind === "refused"
    ? {
        kind: "refused",
        reason: [...new Set(answer.errors.map(({ message }) => message))].join("\n"),
      }
    : answer;
}

// Thrown where what's asked needs an answer it didn't get, for whoever asked to say so.
class NoAnswer extends Error {
  readonly answer: Unanswered;

  constructor(answer: Unanswered) {
    super(`GitHub gave no answer: ${answer.kind}`);
    this.answer = answer;
  }
}

// Asks GitHub, and gives the data of its answer, or fails without one.
export async function dataOf<T>(question: Question<T>): Promise<T> {
  const answer = await ask(question);

  if (answer.kind !== "answered") {
    throw new NoAnswer(answer);
  }

  return answer.data;
}

// What's read of GitHub, or why it can't be, where any of the answers it takes didn't come.
export async function readOrFailure<T>(read: () => Promise<T>): Promise<T | GitHubFailure> {
  try {
    const all = await read();

    return all;
  } catch (error) {
    if (error instanceof NoAnswer) {
      return failureOf(error.answer);
    }

    throw error;
  }
}

// How GitHub's asked for a pull request.
export function pullVariables({
  repository,
  number,
}: Pick<PullRequest, "repository" | "number">): Question<unknown>["variables"] {
  const slash = repository.indexOf("/");

  return { owner: repository.slice(0, slash), name: repository.slice(slash + 1), number };
}

// What a page of anything is asked for with, beside its nodes.
export const pageInfo = "pageInfo { hasNextPage endCursor }";

export interface Page<T> {
  nodes: T[];
  // Where the next page goes on from: none after the last.
  next: string | null;
}

export function pageOf<T>(node: z.ZodType<T>): z.ZodType<Page<T>> {
  return z
    .object({
      nodes: z.array(node),
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    })
    .transform(({ nodes, pageInfo: { hasNextPage, endCursor } }) => ({
      nodes,
      next: hasNextPage ? endCursor : null,
    }));
}

// Everything on the page, and on those after it, in order.
export async function allFrom<T>(
  { nodes, next }: Page<T>,
  read: (after: string) => Promise<Page<T>>,
): Promise<T[]> {
  if (next === null) {
    return nodes;
  }

  const rest = await allFrom(await read(next), read);

  return [...nodes, ...rest];
}
