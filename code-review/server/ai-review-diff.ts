import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import type {
  GitRepoTargetInput,
  ReviewSection,
  SectionCommit,
  SectionFileDiff,
  SectionGitTarget,
  WorkspaceGitRepo,
  aiReviewGitReposRpc,
  aiReviewSectionCommitsRpc,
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

function effectiveGitTarget(
  section: ReviewSection,
  override?: SectionGitTarget | undefined,
): SectionGitTarget {
  return {
    worktree: override?.worktree ?? section.git?.worktree,
    branch: override?.branch ?? section.git?.branch,
    baseBranch: override?.baseBranch ?? section.git?.baseBranch,
  };
}

export async function readAiReviewSectionDiff({
  workspaceDirectory,
  section,
  hideWhitespace,
  commitHash,
  gitOverride,
}: RpcInput<typeof aiReviewSectionDiffRpc>): Promise<RpcOutput<typeof aiReviewSectionDiffRpc>> {
  const mergedGit = effectiveGitTarget(section, gitOverride);
  const resolvedDirectory = resolveSectionDirectory(
    workspaceDirectory,
    mergedGit.worktree ?? section.directory,
  );
  const trimmedCommit = commitHash?.trim();
  const isSingleCommit = trimmedCommit !== undefined && trimmedCommit.length > 0;
  const filterSet =
    !isSingleCommit && section.files !== undefined && section.files.length > 0
      ? new Set(section.files.map(normalizeRelPath))
      : undefined;

  if (!isSingleCommit && section.source.kind === "patch") {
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
    const effectiveSource: Exclude<ReviewSection["source"], { kind: "patch" }> = isSingleCommit
      ? { kind: "commit", commit: trimmedCommit }
      : section.source.kind === "patch"
        ? { kind: "working" }
        : section.source;
    const { baseArgs, entries } = await listGitFilesForSection(resolvedDirectory, effectiveSource);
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
  "worktrees",
  "jobs",
  "artifacts",
  "bitstream",
  "ready-to-run",
  "reference",
  "tmp",
  "runtime",
]);

const commitHashPattern = /^[0-9a-f]{7,64}$/u;

async function gitMarkerKind(dir: string): Promise<"dir" | "file" | null> {
  try {
    const info = await lstat(join(dir, ".git"));

    return info.isDirectory() ? "dir" : "file";
  } catch {
    return null;
  }
}

async function resolveGitRefToPickable(
  repoDir: string,
  refName: string | undefined,
): Promise<string | undefined> {
  const trimmed = refName?.trim();

  if (trimmed === undefined || trimmed.length === 0) {
    return undefined;
  }

  if (trimmed === "worktree" || trimmed === "WORKTREE") {
    return "worktree";
  }

  if (trimmed === "default") {
    return "default";
  }

  const symbolic = (
    await git(repoDir, "rev-parse", ["--verify", "--symbolic-full-name", trimmed]).catch(() =>
      Buffer.alloc(0),
    )
  )
    .toString("utf8")
    .split("\n")[0]
    ?.trim();

  if (symbolic !== undefined && symbolic.startsWith("refs/")) {
    return symbolic;
  }

  const verifiedHash = (
    await git(repoDir, "rev-parse", ["--verify", `${trimmed}^{commit}`]).catch(() => Buffer.alloc(0))
  )
    .toString("utf8")
    .split("\n")[0]
    ?.trim();

  if (verifiedHash !== undefined && commitHashPattern.test(verifiedHash)) {
    return verifiedHash;
  }

  return undefined;
}

function displayPathFromWorkspace(workspaceDirectory: string, repoDir: string): string {
  const rel = relative(resolve(workspaceDirectory), resolve(repoDir)).replace(/\\/gu, "/");

  if (rel === "") {
    return ".";
  }

  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    return rel;
  }

  return resolve(repoDir);
}

async function inspectGitTarget(
  workspaceDirectory: string,
  target: GitRepoTargetInput,
): Promise<WorkspaceGitRepo | null> {
  try {
    const rawPath = target.worktree ?? target.directory;
    const candidateDir = resolveSectionDirectory(workspaceDirectory, rawPath);
    const info = await stat(candidateDir);

    if (!info.isDirectory()) {
      return null;
    }

    const topOut = (await git(candidateDir, "rev-parse", ["--show-toplevel"]))
      .toString("utf8")
      .split("\n")[0]
      ?.trim();

    if (topOut === undefined || topOut.length === 0) {
      return null;
    }

    const repoDir = resolve(topOut);
    const [marker, branchBuf, pickedHead, pickedBase] = await Promise.all([
      gitMarkerKind(repoDir),
      git(repoDir, "rev-parse", ["--abbrev-ref", "HEAD"]).catch(() =>
        git(repoDir, "rev-parse", ["--short", "HEAD"]).catch(() => Buffer.from("HEAD")),
      ),
      resolveGitRefToPickable(repoDir, target.branch),
      resolveGitRefToPickable(repoDir, target.baseBranch),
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

    const relativePath = displayPathFromWorkspace(workspaceDirectory, repoDir);
    const label =
      target.label !== undefined && target.label.trim().length > 0
        ? target.label.trim()
        : relativePath;

    const reqParts: string[] = [];

    if (target.baseBranch !== undefined && target.baseBranch.trim().length > 0) {
      reqParts.push(target.baseBranch.trim());
    }

    if (target.branch !== undefined && target.branch.trim().length > 0) {
      reqParts.push(target.branch.trim());
    }

    const requestedRefLabel =
      reqParts.length === 2
        ? `${reqParts[0]}..${reqParts[1]}`
        : reqParts.length === 1
          ? target.baseBranch !== undefined
            ? `vs ${reqParts[0]}`
            : reqParts[0]
          : undefined;

    // When the requested branch is the exact branch currently checked out in this worktree, keep
    // `pickedHead: "worktree"` so Better Diff shows both uncommitted changes and every commit on
    // the branch (identical to the live worktree state used by AI Review).
    const effectivePickedHead =
      pickedHead === `refs/heads/${branch}` ? "worktree" : pickedHead;

    const realDir = await realpath(repoDir).catch(() => repoDir);
    const id = `${realDir}|${pickedBase ?? ""}|${effectivePickedHead ?? ""}`;

    return {
      id,
      label,
      relativePath,
      directory: repoDir,
      branch,
      ...(effectivePickedHead !== undefined ? { pickedHead: effectivePickedHead } : {}),
      ...(pickedBase !== undefined ? { pickedBase } : {}),
      ...(requestedRefLabel !== undefined ? { requestedRefLabel } : {}),
      ...(target.fromAi === true ? { fromAi: true } : {}),
      ...(marker === "file" ? { isWorktree: true } : {}),
    };
  } catch {
    return null;
  }
}

async function verifyCommitRef(repoDir: string, ref: string): Promise<boolean> {
  const out = (
    await git(repoDir, "rev-parse", ["--verify", "--quiet", `${ref}^{commit}`]).catch(() =>
      Buffer.alloc(0),
    )
  )
    .toString("utf8")
    .split("\n")[0]
    ?.trim();

  return out !== undefined && commitHashPattern.test(out);
}

function parseLogCommitsZ(buf: Buffer): SectionCommit[] {
  const records = buf.toString("utf8").split("\0");
  const commits: SectionCommit[] = [];

  for (const raw of records) {
    const record = raw.trim();

    if (record.length === 0) {
      continue;
    }

    const parts = record.split("\x1f");
    const hash = parts[0]?.trim() ?? "";
    const short = parts[1]?.trim() ?? "";
    const subject = parts[2]?.trim() ?? "";
    const author = parts[3]?.trim() ?? "";
    const authoredAt = Number.parseInt(parts[4]?.trim() ?? "0", 10);

    if (hash.length === 0) {
      continue;
    }

    commits.push({
      hash,
      short: short || hash.slice(0, 8),
      subject: subject || "(no subject)",
      author,
      authoredAt: Number.isFinite(authoredAt) ? authoredAt : 0,
    });
  }

  return commits;
}

export async function listAiReviewSectionCommits({
  workspaceDirectory,
  section,
  gitOverride,
}: RpcInput<typeof aiReviewSectionCommitsRpc>): Promise<
  RpcOutput<typeof aiReviewSectionCommitsRpc>
> {
  const mergedGit = effectiveGitTarget(section, gitOverride);
  const resolvedDirectory = resolveSectionDirectory(
    workspaceDirectory,
    mergedGit.worktree ?? section.directory,
  );

  try {
    const info = await stat(resolvedDirectory);

    if (!info.isDirectory()) {
      return {
        resolvedDirectory,
        commits: [],
        error: `目录不存在或不是文件夹: ${resolvedDirectory}`,
      };
    }
  } catch {
    return {
      resolvedDirectory,
      commits: [],
      error: `无法访问目录: ${resolvedDirectory}`,
    };
  }

  try {
    const topOut = (await git(resolvedDirectory, "rev-parse", ["--show-toplevel"]))
      .toString("utf8")
      .split("\n")[0]
      ?.trim();

    if (topOut === undefined || topOut.length === 0) {
      return {
        resolvedDirectory,
        commits: [],
        error: "该目录不是 Git 仓库，无法读取提交列表。",
      };
    }

    const repoDir = resolve(topOut);
    const branchRaw = (
      await git(repoDir, "rev-parse", ["--abbrev-ref", "HEAD"]).catch(() => Buffer.from("HEAD"))
    )
      .toString("utf8")
      .split("\n")[0]
      ?.trim();
    const branch = branchRaw && branchRaw.length > 0 ? branchRaw : "HEAD";

    const requestedHead =
      mergedGit.branch?.trim() ||
      (section.source.kind === "range" &&
      section.source.to !== undefined &&
      section.source.to !== "WORKTREE"
        ? section.source.to
        : section.source.kind === "commit"
          ? section.source.commit
          : undefined);
    const headRef = requestedHead && requestedHead.length > 0 ? requestedHead : "HEAD";

    if (!(await verifyCommitRef(repoDir, headRef))) {
      return {
        resolvedDirectory: repoDir,
        branch,
        headRef,
        commits: [],
        error: `找不到目标分支或提交引用: ${headRef}`,
      };
    }

    const requestedBase =
      mergedGit.baseBranch?.trim() ||
      (section.source.kind === "range"
        ? section.source.from
        : section.source.kind === "commit"
          ? `${section.source.commit}^`
          : undefined);

    let resolvedBase: string | undefined;

    if (requestedBase !== undefined && requestedBase.length > 0) {
      if (await verifyCommitRef(repoDir, requestedBase)) {
        resolvedBase = requestedBase;
      } else if (section.source.kind !== "commit") {
        return {
          resolvedDirectory: repoDir,
          branch,
          headRef,
          baseRef: requestedBase,
          commits: [],
          error: `找不到基准分支或提交引用: ${requestedBase}`,
        };
      }
    } else {
      const candidates = ["@{u}", "origin/HEAD", "origin/master", "origin/main", "master", "main"];

      for (const candidate of candidates) {
        if (candidate === branch || candidate === headRef) {
          continue;
        }

        if (await verifyCommitRef(repoDir, candidate)) {
          resolvedBase = candidate;
          break;
        }
      }
    }

    const logFormat = "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at";
    const logArgs =
      resolvedBase !== undefined
        ? ["--reverse", "--no-merges", "--max-count=100", logFormat, `${resolvedBase}..${headRef}`]
        : section.source.kind === "commit"
          ? ["-n", "1", logFormat, headRef]
          : ["--reverse", "--no-merges", "--max-count=20", logFormat, headRef];

    const out = await git(repoDir, "log", logArgs);
    const commits = parseLogCommitsZ(out);

    return {
      resolvedDirectory: repoDir,
      branch,
      ...(resolvedBase !== undefined ? { baseRef: resolvedBase } : {}),
      headRef,
      commits,
    };
  } catch (error) {
    return {
      resolvedDirectory,
      commits: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function discoverWorkspaceGitRepos({
  workspaceDirectory,
  targets = [],
  extraDirectories = [],
  scanWorkspace,
}: RpcInput<typeof aiReviewGitReposRpc>): Promise<RpcOutput<typeof aiReviewGitReposRpc>> {
  const root = resolve(workspaceDirectory);
  const explicitTargets: GitRepoTargetInput[] = [
    ...targets,
    ...extraDirectories.map((directory) => ({ directory })),
  ];

  // Inspect explicit targets (AI sections + user-pinned worktrees) first; each takes only a few
  // milliseconds because we avoid running `git status --porcelain` across NFS trees.
  const explicitInspected = await Promise.all(
    explicitTargets.map((target) => inspectGitTarget(root, target)),
  );

  const repos: WorkspaceGitRepo[] = [];
  const seenIds = new Set<string>();
  const seenDirs = new Set<string>();

  for (const repo of explicitInspected) {
    if (repo === null || seenIds.has(repo.id)) {
      continue;
    }

    seenIds.add(repo.id);
    seenDirs.add(await realpath(repo.directory).catch(() => repo.directory));
    repos.push(repo);
  }

  // Only scan shallow top-level subdirectories when explicitly requested or when no explicit target
  // resolved, and always skip worktree/job/artifact swamps.
  const shouldScan = scanWorkspace ?? repos.length === 0;

  if (shouldScan) {
    const scanDirs: string[] = [];

    if ((await gitMarkerKind(root)) !== null) {
      scanDirs.push(root);
    }

    try {
      const entries = await readdir(root, { withFileTypes: true });

      for (const entry of entries) {
        if (scanDirs.length >= 16) {
          break;
        }

        if (
          !entry.isDirectory() ||
          entry.name.startsWith(".") ||
          skippedRepoScanDirs.has(entry.name)
        ) {
          continue;
        }

        const child = join(root, entry.name);

        if ((await gitMarkerKind(child)) !== null) {
          scanDirs.push(child);
        }
      }
    } catch {
      // Ignore unreadable workspace directory.
    }

    const scanned = await Promise.all(
      scanDirs.map((directory) => inspectGitTarget(root, { directory })),
    );

    const extraScanned: WorkspaceGitRepo[] = [];

    for (const repo of scanned) {
      if (repo === null) {
        continue;
      }

      const realDir = await realpath(repo.directory).catch(() => repo.directory);

      if (seenDirs.has(realDir) || seenIds.has(repo.id)) {
        continue;
      }

      seenDirs.add(realDir);
      seenIds.add(repo.id);
      extraScanned.push(repo);
    }

    extraScanned.sort((a, b) => {
      if (a.relativePath === ".") {
        return -1;
      }

      if (b.relativePath === ".") {
        return 1;
      }

      return a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0;
    });

    repos.push(...extraScanned);
  }

  return { repos };
}
