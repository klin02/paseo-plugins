import type { z } from "zod";

import type { Metadata } from "../shared/kept-review";

// Keys of a workspace's metadata, with what it's to keep under each, or null for it to keep nothing.
export type MetadataPatch = Record<string, z.core.util.JSONType>;

// What of Paseo's API the plugin's server keeps things on the host's workspaces with: a workspace's
// metadata, read anew, and what sets keys of it.
export interface Host {
  workspaces: {
    ref: (workspace: string) => {
      refresh: () => Promise<{ metadata?: Metadata | undefined } | null>;
      setMetadata: (patch: MetadataPatch) => Promise<void>;
    };
  };
}

// The workspace's metadata, read anew, if it has any. Fails where the host hasn't the workspace.
export async function metadataOn(host: Host, workspace: string): Promise<Metadata | undefined> {
  const found = await host.workspaces.ref(workspace).refresh();

  if (found === null) {
    throw new Error(`Paseo has no workspace ${workspace}.`);
  }

  return found.metadata;
}

async function after<Done>(
  before: Promise<void> | undefined,
  task: () => Promise<Done>,
): Promise<Done> {
  await before;

  const done = await task();

  return done;
}

async function over(doing: Promise<unknown>): Promise<void> {
  try {
    await doing;
  } catch {
    // What asked for it hears that it failed.
  }
}

// Does a task with a workspace.
export type InTurn = <Done>(workspace: string, task: () => Promise<Done>) => Promise<Done>;

// Has the tasks with each workspace done one at a time, in the order they're given, each once the
// one before it is over, whether or not that failed, so that none sets what it read of the
// workspace's metadata over what another has set since.
export function inTurns(): InTurn {
  const last = new Map<string, Promise<void>>();

  return async (workspace, task) => {
    const doing = after(last.get(workspace), task);

    last.set(workspace, over(doing));

    const done = await doing;

    return done;
  };
}
