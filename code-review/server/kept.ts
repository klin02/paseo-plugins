import type { Metadata } from "../shared/kept-review";
import { inTurns, metadataOn } from "./workspace-metadata";
import type { Host, InTurn, MetadataPatch } from "./workspace-metadata";

// How a workspace keeps something that its views write to, under a key of its own: how it's read of
// the workspace's metadata, what of the metadata keeps it, what's kept once a view's writes are made in
// it, undefined where it keeps them all already, and what it's called.
interface Keeper<Kept, Sent> {
  keptIn: (metadata: Metadata | undefined) => Kept | "unreadable";
  keeping: (now: Kept) => MetadataPatch;
  writtenBy: (before: Kept, sent: Sent) => Kept | undefined;
  name: string;
}

// What a workspace keeps of something, called the name. Fails where this version of the plugin can't
// read it.
export function readable<Kept>(kept: Kept | "unreadable", name: string, workspace: string): Kept {
  if (kept === "unreadable") {
    throw new Error(`Another version of Better Diff keeps the ${name} of workspace ${workspace}.`);
  }

  return kept;
}

// What the host's workspaces keep of something.
export interface KeptOnWorkspaces<Sent> {
  // Makes the changes of the writes the workspace doesn't keep already, has the workspace keep what
  // comes of all of them at once, and answers. Fails where the host hasn't the workspace, and where the
  // workspace keeps what this version of the plugin can't read, which it leaves as it is.
  change: (sent: Sent, context: { paseo: Host }) => Promise<Record<string, never>>;
}

// What the host's workspaces keep of something that the server has their views change, where the views
// read it, as Paseo tells every client of a workspace's metadata once the workspace keeps it, so a view
// is never told of a change that's then lost. The server makes each change in the order it reaches it,
// whichever view it's from, one at a time, so that one view's change never takes back another's, unless
// it changes the same thing. It makes each in what the workspace keeps then, rather than in what it last
// had it keep, as the host can have another copy of the plugin, with a server of its own that changes it
// too. What else sets the same of a workspace's metadata has to take its turn with these.
export function keptByViews<Kept, Sent extends { workspace: string }>(
  { keptIn, keeping, writtenBy, name }: Keeper<Kept, Sent>,
  inTurn: InTurn = inTurns(),
): KeptOnWorkspaces<Sent> {
  return {
    change: async (sent, { paseo }) => {
      const { workspace } = sent;

      await inTurn(workspace, async () => {
        const before = readable(keptIn(await metadataOn(paseo, workspace)), name, workspace);
        const now = writtenBy(before, sent);

        if (now !== undefined) {
          await paseo.workspaces.ref(workspace).setMetadata(keeping(now));
        }
      });

      return {};
    },
  };
}
