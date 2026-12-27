import { z } from "zod";

import { git } from "./git";

// A remote, and a URL it has.
export interface Remote {
  remote: string;
  url: string;
}

// What `git remote --verbose` prints of the URL a remote is fetched from: the remote's name, and
// then the URL, before what a partial clone filters by.
const fetchedFrom = /(?<remote>[^\t\n]+)\t(?<url>.+) \(fetch\)/gu;

const printedRemote = z
  .tuple([z.string(), z.string(), z.string()])
  .transform(([, remote, url]) => ({ remote, url }));

// The remotes, each with the URL it's fetched from, as the config's `insteadOf` has it.
export async function remotesFetched(directory: string): Promise<Remote[]> {
  const output = await git(directory, "remote", ["--verbose"]);

  return Array.from(output.toString().matchAll(fetchedFrom), (printed) =>
    printedRemote.parse(printed),
  );
}

// The remotes, each with the URL the config gives it, before its `insteadOf`, in the config's order.
export async function remotesConfigured(directory: string): Promise<Remote[]> {
  const output = await git(directory, "config", [
    "--null",
    "--get-regexp",
    String.raw`^remote\..*\.url$`,
  ]);

  // Each as `remote.origin.url`, a newline, and its URL.
  return output
    .toString()
    .split("\0")
    .map((entry) => {
      const end = entry.indexOf("\n");

      return {
        remote: entry.slice("remote.".length, end - ".url".length),
        url: entry.slice(end + 1),
      };
    });
}
