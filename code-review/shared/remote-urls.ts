// A URL with a scheme and a host, as `https://github.com/owner/name.git`, or a host and a path as
// ssh takes them, as `git@github.com:owner/name.git`, with what follows the host.
const remoteUrl =
  /^(?:[a-z+]+:\/\/(?<authority>[^/]+)\/|(?<login>[^/:]+):(?!\/\/))\/*(?<path>.*?)(?:\.git)?\/*$/iu;

// What a URL can have around its host: the user before it, and the port after it.
const aroundHost = /.*@|:\d*$/gu;

// GitHub's host for ssh by the port of HTTPS, where a firewall lets no other through, which has the
// repositories github.com has.
const sshOverHttps = "ssh.github.com";

// A repository on a host, each in lower case, as hosts take both in either case: the host, as the URL
// has it, which for ssh can be a name only this computer has for it, and its name there, as
// `owner/name`.
interface Repository {
  host: string;
  name: string;
}

// The repository a remote's URL names. None for a path on this computer, or a URL without a path.
export function repositoryAt(url: string): Repository | undefined {
  const { authority, login, path } = remoteUrl.exec(url)?.groups ?? {};

  if (path === undefined || path === "") {
    return undefined;
  }

  // The URL has one of the two.
  const at = [authority, login].join("");
  const host = at.replaceAll(aroundHost, "").toLowerCase();

  return { host: host === sshOverHttps ? "github.com" : host, name: path.toLowerCase() };
}
