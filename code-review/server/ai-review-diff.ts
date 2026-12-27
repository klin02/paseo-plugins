import { readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type {
  ReviewSection,
  SectionFileDiff,
  WorkspaceGitRepo,
  aiReviewGitReposRpc,
  aiReviewSectionDiffRpc,
} from "../shared/ai-review";
import { diffOf } from "./diff";
import { ignoringWhitespace, type Changes } from "./file-changes";
import { git } from "./git";
import { highlightedTogether, type UnhighlightedDiff } from "./highlight";
import { isRename } from "./patch";
import { emptyTree } from "./repository";
import { versionOf } from "./version";

function normalizeRelPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function resolveSectionDirectory(workspaceDirectory: string, sectionDirectory: string): string {
  return isAbsolute(sectionDirectory)
    ? sectionDirectory
    : resolve(workspaceDirectory, sectionDirectory);
}

async function hasHeadCommit(directory: string): Promise<boolean> {
  const out = await git(directory, "rev-parse", ["--verify", "--quiet", "HEAD"]).catch(
    () => Buffer.alloc(0),
  );

  return out.length > 0;
}

async function resolveCommitParent(directory: string, commit: string): Promise<string> {
  const parent = await git(directory, "rev-parse", ["--verify", "--quiet", `${commit}^`]).catch(
    () => Buffer.alloc(0),
  );
  const text = parent.toString("utf8").trim();

  if (text.length > 0) {
    return text;
  }

  return emptyTree(directory);
}

interface ListedPath {
  path: string;
  renamedFrom?: string | undefined;
  untracked?: boolean | undefined;
}

function parseNameStatusZ(output: Buffer): ListedPath[] {
  const tokens = output.toString("utf8").split("\0");
  const files: ListedPath[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];

    if (status === undefined || status.length === 0) {
      continue;
    }

    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];

      if (oldPath !== undefined && newPath !== undefined) {
        files.push({
          path: normalizeRelPath(newPath),
          renamedFrom: normalizeRelPath(oldPath),
        });
      }

      i += 2;
    } else {
      const filePath = tokens[i + 1];

      if (filePath !== undefined && filePath.length > 0) {
        files.push({ path: normalizeRelPath(filePath) });
      }

      i += 1;
    }
  }

  return files;
}

async function listUntrackedPaths(directory: string): Promise<string[]> {
  const out = await git(directory, "ls-files", ["--others", "--exclude-standard"]);

  return out
    .toString("utf8")
    .split("\0")
    .map(normalizeRelPath)
    .filter((item) => item.length > 0);
}

function makeChanges(
  diff: Buffer,
  path: string,
  renamedFrom: string | undefined,
  untracked: boolean,
): Changes {
  return {
    diff,
    renamedFrom,
    paths: renamedFrom === undefined ? [path] : [renamedFrom, path],
    untracked,
    intentToAdd: false,
    repository: undefined,
  };
}

async function readSingleGitDiff(
  directory: string,
  baseArgs: readonly string[],
  entry: ListedPath,
  hideWhitespace: boolean | undefined,
): Promise<UnhighlightedDiff> {
  const ws = hideWhitespace === true ? ignoringWhitespace : [];

  if (entry.untracked === true) {
    const diff = await git(directory, "diff", ["--no-index", ...ws], ["/dev/null", entry.path]);

    return diffOf(makeChanges(diff, entry.path, undefined, true));
  }

  if (entry.renamedFrom !== undefined) {
    const renamed = await git(directory, "diff", [...baseArgs, ...ws], [
      entry.renamedFrom,
      entry.path,
    ]);

    if (isRename(renamed)) {
      return diffOf(makeChanges(renamed, entry.path, entry.renamedFrom, false));
    }
  }

  const diff = await git(directory, "diff", [...baseArgs, ...ws], [entry.path]);

  return diffOf(makeChanges(diff, entry.path, undefined, false));
}

interface ParsedPatchFile {
  path: string;
  diff: UnhighlightedDiff;
}

const standardHunkHeader =
  /^@@ -(?<oldStart>\d+)(?:,(?<oldCount>\d+))? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@/u;

function stripGitPrefix(raw: string): string {
  const cleaned = raw.trim().replace(/^"(.*)"$/u, "$1");

  if (cleaned.startsWith("a/") || cleaned.startsWith("b/")) {
    return normalizeRelPath(cleaned.slice(2));
  }

  return normalizeRelPath(cleaned);
}

export function parseRawUnifiedPatch(patchText: string): ParsedPatchFile[] {
  const rawLines = patchText.replaceAll("\r\n", "\n").split("\n");
  const blocks: string[][] = [];
  let current: string[] = [];

  for (const line of rawLines) {
    if (
      line.startsWith("diff --git ") ||
      (line.startsWith("--- ") && current.some((prev) => prev.startsWith("@@ ")))
    ) {
      if (current.length > 0) {
        blocks.push(current);
      }

      current = [line];
    } else {
      current.push(line);
    }
  }

  if (current.length > 0) {
    blocks.push(current);
  }

  const results: ParsedPatchFile[] = [];

  for (const block of blocks) {
    let oldPath: string | undefined;
    let newPath: string | undefined;
    let renamedFrom: string | undefined;
    let oldMode: string | undefined;
    let newMode: string | undefined;
    let isBinary = false;

    const hunks: UnhighlightedDiff["hunks"] = [];
    let currentHunk: UnhighlightedDiff["hunks"][number] | undefined;

    for (let i = 0; i < block.length; i += 1) {
      const line = block[i] ?? "";

      if (currentHunk === undefined) {
        if (line.startsWith("rename from ")) {
          renamedFrom = normalizeRelPath(line.slice("rename from ".length).trim());
        } else if (line.startsWith("rename to ")) {
          newPath = normalizeRelPath(line.slice("rename to ".length).trim());
        } else if (line.startsWith("old mode ")) {
          oldMode = line.slice("old mode ".length).trim();
        } else if (line.startsWith("new mode ")) {
          newMode = line.slice("new mode ".length).trim();
        } else if (line.startsWith("Binary files ")) {
          isBinary = true;
        } else if (line.startsWith("--- ")) {
          const parsed = line.slice(4).trim();

          if (parsed !== "/dev/null") {
            oldPath = stripGitPrefix(parsed);
          }
        } else if (line.startsWith("+++ ")) {
          const parsed = line.slice(4).trim();

          if (parsed !== "/dev/null") {
            newPath = stripGitPrefix(parsed);
          }
        }
      }

      const headerMatch = standardHunkHeader.exec(line);

      if (headerMatch?.groups !== undefined) {
        currentHunk = {
          oldStart: Number(headerMatch.groups["oldStart"] ?? "1"),
          newStart: Number(headerMatch.groups["newStart"] ?? "1"),
          lines: [],
        };
        hunks.push(currentHunk);
        continue;
      }

      if (currentHunk === undefined) {
        continue;
      }

      if (line.startsWith("\\")) {
        continue;
      }

      const prefix = line.charAt(0);
      const nextIsNoNewline = (block[i + 1] ?? "").startsWith("\\");

      if (prefix === "+" || prefix === "-" || prefix === " ") {
        const kind = prefix === "+" ? "added" : prefix === "-" ? "removed" : "context";

        currentHunk.lines.push({
          kind,
          text: line.slice(1),
          newline: !nextIsNoNewline,
        });
      }
    }

    const filePath = newPath ?? oldPath;

    if (filePath === undefined) {
      continue;
    }

    const allLines = hunks.flatMap((h) => h.lines);
    const added = allLines.filter((l) => l.kind === "added").length;
    const removed = allLines.filter((l) => l.kind === "removed").length;

    // Pad contents arrays so syntax highlighter indices align with 1-based hunk line numbers.
    const oldLines: string[] = [];
    const newLines: string[] = [];

    for (const hunk of hunks) {
      let oldIdx = Math.max(0, hunk.oldStart - 1);
      let newIdx = Math.max(0, hunk.newStart - 1);

      for (const line of hunk.lines) {
        if (line.kind !== "added") {
          while (oldLines.length < oldIdx) {
            oldLines.push("");
          }

          oldLines[oldIdx] = line.text;
          oldIdx += 1;
        }

        if (line.kind !== "removed") {
          while (newLines.length < newIdx) {
            newLines.push("");
          }

          newLines[newIdx] = line.text;
          newIdx += 1;
        }
      }
    }

    results.push({
      path: filePath,
      diff: {
        version: versionOf(block.join("\n")),
        kind: isBinary ? "binary" : hunks.length > 0 ? "text" : "unchanged",
        ...(renamedFrom !== undefined ? { renamedFrom } : {}),
        ...(oldMode !== undefined && newMode !== undefined
          ? { mode: { old: oldMode, new: newMode } }
          : {}),
        added,
        removed,
        hunks,
        contents: { old: oldLines, new: newLines },
      },
    });
  }

  return results;
}

async function listGitFilesForSection(
  directory: string,
  source: Exclude<ReviewSection["source"], { kind: "patch" }>,
): Promise<{ baseArgs: string[]; entries: ListedPath[] }> {
  switch (source.kind) {
    case "working": {
      const base = (await hasHeadCommit(directory)) ? "HEAD" : await emptyTree(directory);
      const baseArgs = [base];
      const [trackedRaw, untracked] = await Promise.all([
        git(directory, "diff", ["--name-status", "-z", ...baseArgs]),
        listUntrackedPaths(directory),
      ]);
      const tracked = parseNameStatusZ(trackedRaw);
      const trackedSet = new Set(tracked.map((item) => item.path));
      const extra: ListedPath[] = untracked
        .filter((item) => !trackedSet.has(item))
        .map((path) => ({ path, untracked: true }));

      return { baseArgs, entries: [...tracked, ...extra] };
    }

    case "staged": {
      const base = (await hasHeadCommit(directory)) ? "HEAD" : await emptyTree(directory);
      const baseArgs = ["--cached", base];
      const raw = await git(directory, "diff", ["--name-status", "-z", ...baseArgs]);

      return { baseArgs, entries: parseNameStatusZ(raw) };
    }

    case "unstaged": {
      const baseArgs: string[] = [];
      const [trackedRaw, untracked] = await Promise.all([
        git(directory, "diff", ["--name-status", "-z"]),
        listUntrackedPaths(directory),
      ]);
      const tracked = parseNameStatusZ(trackedRaw);
      const trackedSet = new Set(tracked.map((item) => item.path));
      const extra: ListedPath[] = untracked
        .filter((item) => !trackedSet.has(item))
        .map((path) => ({ path, untracked: true }));

      return { baseArgs, entries: [...tracked, ...extra] };
    }

    case "commit": {
      const parent = await resolveCommitParent(directory, source.commit);
      const baseArgs = [parent, source.commit];
      const raw = await git(directory, "diff", ["--name-status", "-z", ...baseArgs]);

      return { baseArgs, entries: parseNameStatusZ(raw) };
    }

    case "range": {
      const to = source.to ?? "HEAD";
      const isWorktree = to === "WORKTREE";
      const baseArgs = isWorktree ? [source.from] : [source.from, to];
      const [trackedRaw, untracked] = await Promise.all([
        git(directory, "diff", ["--name-status", "-z", ...baseArgs]),
        isWorktree ? listUntrackedPaths(directory) : Promise.resolve([]),
      ]);
      const tracked = parseNameStatusZ(trackedRaw);
      const trackedSet = new Set(tracked.map((item) => item.path));
      const extra: ListedPath[] = untracked
        .filter((item) => !trackedSet.has(item))
        .map((path) => ({ path, untracked: true }));

      return { baseArgs, entries: [...tracked, ...extra] };
    }
  }
}

export async function readAiReviewSectionDiff({
  workspaceDirectory,
  section,
  hideWhitespace,
}: RpcInput<typeof aiReviewSectionDiffRpc>): Promise<RpcOutput<typeof aiReviewSectionDiffRpc>> {
  const resolvedDirectory = resolveSectionDirectory(workspaceDirectory, section.directory);
  const filterSet =
    section.files !== undefined && section.files.length > 0
      ? new Set(section.files.map(normalizeRelPath))
      : undefined;

  if (section.source.kind === "patch") {
    const parsed = parseRawUnifiedPatch(section.source.patch).filter(
      (item) => filterSet === undefined || filterSet.has(item.path),
    );
    const files: SectionFileDiff[] = await highlightedTogether((highlight) =>
      parsed.map(async ({ path, diff }) => {
        const shown = await highlight(diff, path, false);

        return { ...shown, path };
      }),
    );

    return { resolvedDirectory, files };
  }

  try {
    const info = await stat(resolvedDirectory);

    if (!info.isDirectory()) {
      return {
        resolvedDirectory,
        files: [],
        error: `目录不存在或不是文件夹: ${resolvedDirectory}`,
      };
    }
  } catch {
    return {
      resolvedDirectory,
      files: [],
      error: `无法访问目录: ${resolvedDirectory}`,
    };
  }

  try {
    const { baseArgs, entries } = await listGitFilesForSection(resolvedDirectory, section.source);
    const filtered =
      filterSet === undefined
        ? entries
        : entries.filter((entry) => filterSet.has(entry.path));

    // Include files explicitly requested by AI even if git diff didn't list them (e.g. unchanged/missing)
    const listedPaths = new Set(filtered.map((item) => item.path));

    if (filterSet !== undefined) {
      for (const wanted of filterSet) {
        if (!listedPaths.has(wanted)) {
          filtered.push({ path: wanted });
        }
      }
    }

    const rawResults = await Promise.all(
      filtered.map(async (entry) => {
        try {
          const read = await readSingleGitDiff(resolvedDirectory, baseArgs, entry, hideWhitespace);

          return { path: entry.path, read };
        } catch (error) {
          return {
            path: entry.path,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );

    const files: SectionFileDiff[] = await highlightedTogether((highlight) =>
      rawResults.map(async (item) => {
        if ("error" in item && item.error !== undefined) {
          return { path: item.path, error: item.error };
        }

        const shown = await highlight(item.read, item.path, false);

        return { ...shown, path: item.path };
      }),
    );

    return { resolvedDirectory, files };
  } catch (error) {
    return {
      resolvedDirectory,
      files: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const skippedRepoScanDirs = new Set([
  "node_modules",
  "build",
  "out",
  "dist",
  "target",
  "workloads",
  "__pycache__",
]);

async function hasGitMarker(dir: string): Promise<boolean> {
  try {
    await stat(join(dir, ".git"));

    return true;
  } catch {
    return false;
  }
}

async function inspectGitRepo(
  workspaceDirectory: string,
  repoDir: string,
): Promise<WorkspaceGitRepo | null> {
  try {
    const info = await stat(repoDir);

    if (!info.isDirectory()) {
      return null;
    }

    const topOut = (await git(repoDir, "rev-parse", ["--show-toplevel"]))
      .toString("utf8")
      .split("\n")[0]
      ?.trim();

    if (topOut === undefined || topOut.length === 0) {
      return null;
    }

    const [realTop, realRepo] = await Promise.all([
      realpath(resolve(topOut)),
      realpath(resolve(repoDir)),
    ]);

    if (realTop !== realRepo) {
      return null;
    }

    const [branchBuf, statusBuf, aheadBuf] = await Promise.all([
      git(repoDir, "rev-parse", ["--abbrev-ref", "HEAD"]).catch(() =>
        git(repoDir, "rev-parse", ["--short", "HEAD"]).catch(() => Buffer.from("HEAD")),
      ),
      git(repoDir, "status", ["--porcelain", "--untracked-files=normal"]).catch(() =>
        Buffer.from(""),
      ),
      git(repoDir, "rev-list", ["--count", "@{u}..HEAD"]).catch(() => Buffer.from("0")),
    ]);

    const branchTrimmed = branchBuf.toString("utf8").split("\n")[0]?.trim() ?? "";
    const branch =
      branchTrimmed === "HEAD"
        ? (
            (
              await git(repoDir, "rev-parse", ["--short", "HEAD"]).catch(() => Buffer.from("HEAD"))
            )
              .toString("utf8")
              .split("\n")[0]
              ?.trim() ?? "HEAD"
          )
        : branchTrimmed || "HEAD";

    // `git(..., "status")` passes `-z`, so porcelain records are NUL-separated (renames use 2 fields).
    const statusParts = statusBuf.toString("utf8").split("\0");
    let dirtyCount = 0;

    for (let i = 0; i < statusParts.length; i += 1) {
      const entry = statusParts[i];

      if (entry === undefined || entry.length < 3) {
        continue;
      }

      dirtyCount += 1;

      const x = entry[0];
      const y = entry[1];

      if (x === "R" || x === "C" || y === "R" || y === "C") {
        i += 1;
      }
    }

    const parsedAhead = Number.parseInt(aheadBuf.toString("utf8").trim(), 10);
    const aheadCount = Number.isFinite(parsedAhead) && parsedAhead > 0 ? parsedAhead : 0;
    const normalizedRepoDir = resolve(repoDir);
    const rel = relative(resolve(workspaceDirectory), normalizedRepoDir).replace(/\\/gu, "/");

    return {
      relativePath: rel === "" ? "." : rel,
      directory: normalizedRepoDir,
      branch,
      dirtyCount,
      aheadCount,
    };
  } catch {
    return null;
  }
}

export async function discoverWorkspaceGitRepos({
  workspaceDirectory,
  extraDirectories = [],
}: RpcInput<typeof aiReviewGitReposRpc>): Promise<RpcOutput<typeof aiReviewGitReposRpc>> {
  const root = resolve(workspaceDirectory);
  const candidateDirs = new Set<string>();

  if (await hasGitMarker(root)) {
    candidateDirs.add(root);
  }

  for (const extra of extraDirectories) {
    const resolved = resolveSectionDirectory(root, extra);

    if (await hasGitMarker(resolved)) {
      candidateDirs.add(resolved);
    }
  }

  async function scanChildren(dir: string, depth: number): Promise<void> {
    if (depth > 2 || candidateDirs.size >= 24) {
      return;
    }

    let entries;

    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (candidateDirs.size >= 24) {
        break;
      }

      if (
        !entry.isDirectory() ||
        entry.name.startsWith(".") ||
        skippedRepoScanDirs.has(entry.name)
      ) {
        continue;
      }

      const child = join(dir, entry.name);

      if (await hasGitMarker(child)) {
        candidateDirs.add(child);
      }

      if (depth < 2) {
        await scanChildren(child, depth + 1);
      }
    }
  }

  await scanChildren(root, 1);

  const inspected = await Promise.all([...candidateDirs].map((dir) => inspectGitRepo(root, dir)));
  const seen = new Set<string>();
  const repos: WorkspaceGitRepo[] = [];

  for (const repo of inspected) {
    if (repo === null || seen.has(repo.directory)) {
      continue;
    }

    seen.add(repo.directory);
    repos.push(repo);
  }

  repos.sort((a, b) => {
    if (a.relativePath === ".") {
      return -1;
    }

    if (b.relativePath === ".") {
      return 1;
    }

    return a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0;
  });

  return { repos };
}
