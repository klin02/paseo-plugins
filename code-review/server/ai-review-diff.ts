import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { RpcInput, RpcOutput } from "@getpaseo/plugin";

import {
  reviewSearchPageSize,
  type FileStatus,
  type GitRepoTargetInput,
  type ReviewSearchHit,
  type ReviewSection,
  type SectionCommit,
  type SectionDiffStats,
  type SectionFileDiff,
  type SectionGitTarget,
  type SectionPrLink,
  type WorkspaceGitRepo,
  type aiReviewFileLinesRpc,
  type aiReviewGitReposRpc,
  type aiReviewSearchRpc,
  type aiReviewSectionCommitsRpc,
  type aiReviewSectionDiffRpc,
  type aiReviewSectionLinksRpc,
} from "../shared/ai-review";
import { largestContents } from "../shared/contents";
import { collapsed, generatedPaths } from "./collapse";
import { readContents } from "./contents";
import { diffOf } from "./diff";
import { ignoringWhitespace, type Changes } from "./file-changes";
import { git } from "./git";
import { highlightFileLines, highlightedTogether, type UnhighlightedDiff } from "./highlight";
import { isRename } from "./patch";
import { remotesConfigured } from "./remotes";
import { emptyTree } from "./repository";
import { versionOf } from "./version";

function normalizeRelPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//u, "");
}

// Strict ASCII / code-unit path order matching `git diff` and GitHub PR "Files changed".
function compareGitHubDiffPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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
  fileStatus?: FileStatus | undefined;
  renamedFrom?: string | undefined;
  untracked?: boolean | undefined;
}

function fileStatusFromCode(code: string): FileStatus {
  if (code.startsWith("A")) {
    return "added";
  }

  if (code.startsWith("D")) {
    return "deleted";
  }

  if (code.startsWith("R") || code.startsWith("C")) {
    return "renamed";
  }

  return "modified";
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
          fileStatus: "renamed",
          renamedFrom: normalizeRelPath(oldPath),
        });
      }

      i += 2;
    } else {
      const filePath = tokens[i + 1];

      if (filePath !== undefined && filePath.length > 0) {
        files.push({
          path: normalizeRelPath(filePath),
          fileStatus: fileStatusFromCode(status),
        });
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
  const parsed = diffOf(makeChanges(diff, entry.path, undefined, false));

  if (
    hideWhitespace === true &&
    diff.length === 0 &&
    entry.fileStatus === "modified" &&
    parsed.kind === "unchanged"
  ) {
    return { ...parsed, kind: "whitespace" };
  }

  return parsed;
}

interface ParsedPatchFile {
  path: string;
  fileStatus: FileStatus;
  diff: UnhighlightedDiff;
}

const standardHunkHeader =
  /^@@ -(?<oldStart>\d+)(?:,(?<oldCount>\d+))? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@/u;

function stripAllSpaces(text: string): string {
  return text.replace(/\s+/gu, "");
}

// Filters whitespace-only removed/added pairs inside a raw unified patch (matching GitHub ?w=1)
// and re-narrows hunks to 3 lines of context.
function stripWhitespaceOnlyPatchHunks(
  hunks: UnhighlightedDiff["hunks"],
): UnhighlightedDiff["hunks"] {
  const contextLines = 3;
  const narrowed: UnhighlightedDiff["hunks"] = [];

  for (const hunk of hunks) {
    const rewritten: UnhighlightedDiff["hunks"][number]["lines"] = [];
    let i = 0;

    while (i < hunk.lines.length) {
      const cur = hunk.lines[i];

      if (cur === undefined || cur.kind === "context") {
        if (cur !== undefined) {
          rewritten.push(cur);
        }

        i += 1;
        continue;
      }

      const removedRun: typeof hunk.lines = [];
      const addedRun: typeof hunk.lines = [];

      while (i < hunk.lines.length && hunk.lines[i]?.kind === "removed") {
        const line = hunk.lines[i];

        if (line !== undefined) {
          removedRun.push(line);
        }

        i += 1;
      }

      while (i < hunk.lines.length && hunk.lines[i]?.kind === "added") {
        const line = hunk.lines[i];

        if (line !== undefined) {
          addedRun.push(line);
        }

        i += 1;
      }

      if (removedRun.length === 0 || addedRun.length === 0) {
        rewritten.push(...removedRun, ...addedRun);
        continue;
      }

      // Match removed/added lines in order when their non-whitespace content is identical.
      let rIdx = 0;
      let aIdx = 0;

      while (rIdx < removedRun.length || aIdx < addedRun.length) {
        if (rIdx >= removedRun.length) {
          rewritten.push(...addedRun.slice(aIdx));
          break;
        }

        if (aIdx >= addedRun.length) {
          rewritten.push(...removedRun.slice(rIdx));
          break;
        }

        const rLine = removedRun[rIdx];
        const aLine = addedRun[aIdx];

        if (rLine === undefined || aLine === undefined) {
          break;
        }

        const rKey = stripAllSpaces(rLine.text);
        const aKey = stripAllSpaces(aLine.text);

        if (rKey === aKey) {
          rewritten.push({ kind: "context", text: aLine.text, newline: aLine.newline });
          rIdx += 1;
          aIdx += 1;
          continue;
        }

        // Look ahead slightly to align when extra lines were inserted/removed around a whitespace-only line.
        let matchedAdded = -1;

        for (let k = aIdx + 1; k < addedRun.length; k += 1) {
          const cand = addedRun[k];

          if (cand !== undefined && stripAllSpaces(cand.text) === rKey) {
            matchedAdded = k;
            break;
          }
        }

        let matchedRemoved = -1;

        for (let k = rIdx + 1; k < removedRun.length; k += 1) {
          const cand = removedRun[k];

          if (cand !== undefined && stripAllSpaces(cand.text) === aKey) {
            matchedRemoved = k;
            break;
          }
        }

        if (
          matchedAdded !== -1 &&
          (matchedRemoved === -1 || matchedAdded - aIdx <= matchedRemoved - rIdx)
        ) {
          rewritten.push(...addedRun.slice(aIdx, matchedAdded));
          const paired = addedRun[matchedAdded];

          if (paired !== undefined) {
            rewritten.push({ kind: "context", text: paired.text, newline: paired.newline });
          }

          rIdx += 1;
          aIdx = matchedAdded + 1;
        } else if (matchedRemoved !== -1) {
          rewritten.push(...removedRun.slice(rIdx, matchedRemoved));
          rewritten.push({ kind: "context", text: aLine.text, newline: aLine.newline });
          rIdx = matchedRemoved + 1;
          aIdx += 1;
        } else {
          rewritten.push(rLine, aLine);
          rIdx += 1;
          aIdx += 1;
        }
      }
    }

    // Re-slice rewritten lines into 3-line-context hunks, dropping hunks with no non-ws changes.
    const ranges: [number, number][] = [];

    for (let idx = 0; idx < rewritten.length; idx += 1) {
      if (rewritten[idx]?.kind !== "context") {
        const last = ranges.at(-1);

        if (last !== undefined && idx - last[1] - 1 <= 2 * contextLines) {
          last[1] = idx;
        } else {
          ranges.push([idx, idx]);
        }
      }
    }

    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    let cursor = 0;

    for (const [first, last] of ranges) {
      const start = Math.max(0, first - contextLines);
      const end = Math.min(rewritten.length, last + contextLines + 1);

      for (let k = cursor; k < start; k += 1) {
        const line = rewritten[k];

        if (line !== undefined) {
          if (line.kind !== "added") {
            oldLine += 1;
          }

          if (line.kind !== "removed") {
            newLine += 1;
          }
        }
      }

      const slice = rewritten.slice(start, end);

      narrowed.push({
        oldStart: oldLine,
        newStart: newLine,
        lines: slice,
      });

      for (const line of slice) {
        if (line.kind !== "added") {
          oldLine += 1;
        }

        if (line.kind !== "removed") {
          newLine += 1;
        }
      }

      cursor = end;
    }
  }

  return narrowed;
}

function stripGitPrefix(raw: string): string {
  const cleaned = raw.trim().replace(/^"(.*)"$/u, "$1");

  if (cleaned.startsWith("a/") || cleaned.startsWith("b/")) {
    return normalizeRelPath(cleaned.slice(2));
  }

  return normalizeRelPath(cleaned);
}

export function parseRawUnifiedPatch(
  patchText: string,
  hideWhitespace?: boolean | undefined,
): ParsedPatchFile[] {
  const rawLines = patchText.replaceAll("\r\n", "\n").split("\n");
  const blocks: string[][] = [];
  let current: string[] = [];

  let remainingOld = 0;
  let remainingNew = 0;
  let hasHunk = false;

  for (const line of rawLines) {
    const header = standardHunkHeader.exec(line)?.groups;
    const inHunk = remainingOld > 0 || remainingNew > 0;

    if (!inHunk && (line.startsWith("diff --git ") || (hasHunk && line.startsWith("--- ")))) {
      if (current.length > 0) {
        blocks.push(current);
      }

      current = [];
      hasHunk = false;
    }

    current.push(line);

    if (header !== undefined) {
      remainingOld = Number(header["oldCount"] ?? 1);
      remainingNew = Number(header["newCount"] ?? 1);
      hasHunk = true;
    } else if (inHunk) {
      const kind = line.charAt(0);

      if (kind === "-" || kind === " ") {
        remainingOld -= 1;
      }

      if (kind === "+" || kind === " ") {
        remainingNew -= 1;
      }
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
    let isNewFile = false;
    let isDeletedFile = false;
    let isBinary = false;

    const rawHunks: UnhighlightedDiff["hunks"] = [];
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
        } else if (line.startsWith("new file mode ")) {
          isNewFile = true;
        } else if (line.startsWith("deleted file mode ")) {
          isDeletedFile = true;
        } else if (line.startsWith("Binary files ")) {
          isBinary = true;
        } else if (line.startsWith("--- ")) {
          const parsed = line.slice(4).trim();

          if (parsed === "/dev/null") {
            isNewFile = true;
          } else {
            oldPath = stripGitPrefix(parsed);
          }
        } else if (line.startsWith("+++ ")) {
          const parsed = line.slice(4).trim();

          if (parsed === "/dev/null") {
            isDeletedFile = true;
          } else {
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
        rawHunks.push(currentHunk);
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

    const hadTextChanges = rawHunks.some((h) => h.lines.some((l) => l.kind !== "context"));
    const hunks =
      hideWhitespace === true && !isNewFile && !isDeletedFile
        ? stripWhitespaceOnlyPatchHunks(rawHunks)
        : rawHunks;
    const allLines = hunks.flatMap((h) => h.lines);
    const added = allLines.filter((l) => l.kind === "added").length;
    const removed = allLines.filter((l) => l.kind === "removed").length;
    const fileStatus: FileStatus =
      renamedFrom !== undefined
        ? "renamed"
        : isNewFile
          ? "added"
          : isDeletedFile
            ? "deleted"
            : "modified";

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

    const kind: UnhighlightedDiff["kind"] = isBinary
      ? "binary"
      : hunks.length > 0
        ? "text"
        : hideWhitespace === true && hadTextChanges
          ? "whitespace"
          : renamedFrom !== undefined
            ? "renamed"
            : "unchanged";

    results.push({
      path: filePath,
      fileStatus,
      diff: {
        version: versionOf(
          hideWhitespace === true ? `w=1\n${block.join("\n")}` : block.join("\n"),
        ),
        kind,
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

  return results.toSorted((a, b) => compareGitHubDiffPath(a.path, b.path));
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
        .map((path) => ({ path, fileStatus: "added" as const, untracked: true }));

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
        .map((path) => ({ path, fileStatus: "added" as const, untracked: true }));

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
      const mergeBaseOut = await git(directory, "merge-base", [
        source.from,
        isWorktree ? "HEAD" : to,
      ]).catch(() => Buffer.alloc(0));
      const mergeBase = mergeBaseOut.toString("utf8").split("\n")[0]?.trim() ?? "";
      const effectiveFrom = mergeBase.length > 0 ? mergeBase : source.from;
      const baseArgs = isWorktree ? [effectiveFrom] : [effectiveFrom, to];
      const trackedRaw = await git(directory, "diff", ["--name-status", "-z", ...baseArgs]);
      const tracked = parseNameStatusZ(trackedRaw);

      return { baseArgs, entries: tracked };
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
  expandPaths,
}: RpcInput<typeof aiReviewSectionDiffRpc>): Promise<RpcOutput<typeof aiReviewSectionDiffRpc>> {
  const mergedGit = effectiveGitTarget(section, gitOverride);
  const resolvedDirectory = resolveSectionDirectory(
    workspaceDirectory,
    mergedGit.worktree ?? section.directory,
  );
  const trimmedCommit = commitHash?.trim();
  const isSingleCommit = trimmedCommit !== undefined && trimmedCommit.length > 0;
  const expandedSet = new Set((expandPaths ?? []).map(normalizeRelPath));
  const filterSet =
    !isSingleCommit && section.files !== undefined && section.files.length > 0
      ? new Set(section.files.map(normalizeRelPath))
      : undefined;

  if (!isSingleCommit && section.source.kind === "patch") {
    const parsed = parseRawUnifiedPatch(section.source.patch, hideWhitespace).filter(
      (item) => filterSet === undefined || filterSet.has(item.path),
    );
    const files: SectionFileDiff[] = await highlightedTogether((highlight) =>
      parsed.map(async ({ path, fileStatus, diff }) => {
        const prepared = expandedSet.has(path) ? diff : collapsed(diff, false);
        const shown = await highlight(prepared, path, false);

        return { ...shown, path, fileStatus };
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

    const sortedFiltered = filtered.toSorted((a, b) => compareGitHubDiffPath(a.path, b.path));

    const [generated, rawResults] = await Promise.all([
      sortedFiltered.length > 0
        ? generatedPaths(
            resolvedDirectory,
            sortedFiltered.map((entry) => entry.path),
          ).catch(() => new Set<string>())
        : Promise.resolve(new Set<string>()),
      Promise.all(
        sortedFiltered.map(async (entry) => {
          try {
            const read = await readSingleGitDiff(
              resolvedDirectory,
              baseArgs,
              entry,
              hideWhitespace,
            );

            return { path: entry.path, fileStatus: entry.fileStatus, read };
          } catch (error) {
            return {
              path: entry.path,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      ),
    ]);

    const files: SectionFileDiff[] = await highlightedTogether((highlight) =>
      rawResults.map(async (item) => {
        if ("error" in item && item.error !== undefined) {
          return { path: item.path, error: item.error };
        }

        const prepared = expandedSet.has(item.path)
          ? item.read
          : collapsed(item.read, generated.has(item.path));
        const shown = await highlight(prepared, item.path, false);

        return {
          ...shown,
          path: item.path,
          ...(item.fileStatus !== undefined ? { fileStatus: item.fileStatus } : {}),
        };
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

type FileLinesInput = RpcInput<typeof aiReviewFileLinesRpc>;
type SearchInput = RpcInput<typeof aiReviewSearchRpc>;
type FileSide = "old" | "new";
const textDiffKinds = new Set(["text", "whitespace", "mode", "renamed", "unchanged"]);

function checkedFileText(bytes: Buffer): string {
  if (bytes.length > largestContents) {
    throw new Error("The file is too large to display.");
  }

  if (bytes.subarray(0, 8000).includes(0)) {
    throw new Error("This file is binary.");
  }

  return bytes.toString("utf8");
}

function completePatchText(diff: UnhighlightedDiff, status: FileStatus): string | undefined {
  if (status !== "added" && status !== "deleted") {
    return undefined;
  }

  const side = status === "added" ? "new" : "old";
  let nextLine = 1;
  const text: string[] = [];

  for (const hunk of diff.hunks) {
    const start = side === "new" ? hunk.newStart : hunk.oldStart;
    const lines = hunk.lines.filter(({ kind }) => kind !== (side === "old" ? "added" : "removed"));

    if (lines.length === 0) {
      continue;
    }

    if (start !== nextLine) {
      return undefined;
    }

    nextLine += lines.length;

    for (const line of lines) {
      text.push(line.text + (line.newline ? "\n" : ""));
    }
  }

  return text.join("");
}

function effectiveSectionSource(
  section: ReviewSection,
  commitHash: string | undefined,
): Exclude<ReviewSection["source"], { kind: "patch" }> {
  const trimmedCommit = commitHash?.trim();

  if (trimmedCommit !== undefined && trimmedCommit.length > 0) {
    return { kind: "commit", commit: trimmedCommit };
  }

  return section.source.kind === "patch" ? { kind: "working" } : section.source;
}

async function resolveGitSectionScope(
  workspaceDirectory: string,
  section: ReviewSection,
  gitOverride: SectionGitTarget | undefined,
  commitHash: string | undefined,
): Promise<{
  resolvedDirectory: string;
  repoDir: string;
  baseArgs: string[];
  entries: ListedPath[];
}> {
  const mergedGit = effectiveGitTarget(section, gitOverride);
  const resolvedDirectory = resolveSectionDirectory(
    workspaceDirectory,
    mergedGit.worktree ?? section.directory,
  );
  const effectiveSource = effectiveSectionSource(section, commitHash);
  const [{ baseArgs, entries }, topOut] = await Promise.all([
    listGitFilesForSection(resolvedDirectory, effectiveSource),
    git(resolvedDirectory, "rev-parse", ["--show-toplevel"]),
  ]);
  const repoDir = resolve(topOut.toString("utf8").split("\n")[0]?.trim() || resolvedDirectory);
  const filterSet =
    commitHash === undefined && section.files !== undefined && section.files.length > 0
      ? new Set(section.files.map(normalizeRelPath))
      : undefined;
  const scoped =
    filterSet === undefined ? entries : entries.filter((entry) => filterSet.has(entry.path));

  return { resolvedDirectory, repoDir, baseArgs, entries: scoped };
}

async function localReviewedText(input: FileLinesInput) {
  const { resolvedDirectory, repoDir, baseArgs, entries } = await resolveGitSectionScope(
    input.workspaceDirectory,
    input.section,
    input.gitOverride,
    input.commitHash,
  );
  const entry = entries.find((item) => item.path === input.path);

  if (entry === undefined) {
    throw new Error("This file is no longer in the selected diff.");
  }

  const diff = await readSingleGitDiff(resolvedDirectory, baseArgs, entry, input.hideWhitespace);

  if (!textDiffKinds.has(diff.kind)) {
    throw new Error("This file does not have a text view.");
  }

  const side: FileSide = entry.fileStatus === "deleted" ? "old" : "new";
  const staged = baseArgs[0] === "--cached";
  const ref =
    side === "old"
      ? staged
        ? (baseArgs[1] ?? "")
        : (baseArgs[0] ?? "")
      : staged
        ? ""
        : baseArgs[1];
  const repoPath = side === "old" ? (entry.renamedFrom ?? entry.path) : entry.path;

  if (ref !== undefined) {
    const object = (
      await git(resolvedDirectory, "rev-parse", [
        "--verify",
        "--end-of-options",
        `${ref}:${repoPath}`,
      ])
    )
      .toString("utf8")
      .trim();
    const size = Number(
      (await git(resolvedDirectory, "cat-file", ["-s", object])).toString("utf8"),
    );

    if (size > largestContents) {
      throw new Error("The file is too large to display.");
    }

    const bytes = await git(resolvedDirectory, "cat-file", ["blob", object]);

    return { side, text: checkedFileText(bytes), diff };
  }

  // `git ls-files --others` returns paths relative to cwd (`resolvedDirectory`), while
  // `git diff --name-status` returns paths relative to `repoDir`.
  const baseRoot = entry.untracked === true ? resolvedDirectory : repoDir;
  const filePath = resolve(baseRoot, repoPath);

  if (!(await lstat(filePath)).isFile()) {
    throw new Error("This worktree path is not a regular file.");
  }

  const [physicalRoot, physicalFile] = await Promise.all([realpath(repoDir), realpath(filePath)]);
  const relInside = relative(physicalRoot, physicalFile);

  if (relInside.length === 0 || relInside.startsWith("..") || isAbsolute(relInside)) {
    throw new Error("This file is outside the selected worktree.");
  }

  const contents = await readContents({ directory: physicalRoot, path: relInside });

  if (contents.status !== "read") {
    throw new Error(`The worktree file cannot be displayed (${contents.status}).`);
  }

  return { side, text: contents.text, diff };
}

function storedPatchReviewedText(input: FileLinesInput) {
  const { source } = input.section;

  if (source.kind !== "patch") {
    throw new Error("Expected a patch review source.");
  }

  const filterSet =
    input.section.files !== undefined && input.section.files.length > 0
      ? new Set(input.section.files.map(normalizeRelPath))
      : undefined;

  if (filterSet !== undefined && !filterSet.has(input.path)) {
    throw new Error("This file is outside the selected review section.");
  }

  const file = parseRawUnifiedPatch(source.patch, input.hideWhitespace).find(
    ({ path }) => path === input.path,
  );

  if (file === undefined || !textDiffKinds.has(file.diff.kind)) {
    throw new Error("This patch has no text file at this path.");
  }

  const text =
    source.fileContents?.find(({ path }) => normalizeRelPath(path) === input.path)?.text ??
    completePatchText(file.diff, file.fileStatus);

  if (text === undefined) {
    throw new Error(
      "The supplied patch omits the rest of this file. Include fileContents with the patch to display it.",
    );
  }

  return {
    side: file.fileStatus === "deleted" ? ("old" as const) : ("new" as const),
    text,
    diff: file.diff,
  };
}

export async function readAiReviewFileLines(
  input: FileLinesInput,
): Promise<RpcOutput<typeof aiReviewFileLinesRpc>> {
  try {
    const trimmedCommit = input.commitHash?.trim();
    const isSingleCommit = trimmedCommit !== undefined && trimmedCommit.length > 0;
    const isStoredPatch = input.section.source.kind === "patch" && !isSingleCommit;
    const { side, text, diff } = isStoredPatch
      ? storedPatchReviewedText(input)
      : await localReviewedText(input);

    if (input.version !== undefined && diff.version !== input.version) {
      throw new Error("The file changed. Refresh the diff and try again.");
    }

    if (Buffer.byteLength(text) > largestContents) {
      throw new Error("The file is too large to display.");
    }

    const endsInNewline = text.endsWith("\n");
    const lines = text.length === 0 ? [] : text.split("\n");

    if (endsInNewline) {
      lines.pop();
    }

    for (const hunk of diff.hunks) {
      let index = (side === "new" ? hunk.newStart : hunk.oldStart) - 1;

      for (const line of hunk.lines) {
        if (line.kind === (side === "new" ? "removed" : "added")) {
          continue;
        }

        const actual = lines[index];
        const ignoreSpaces = line.kind === "context" && input.hideWhitespace === true;
        const sameText =
          actual !== undefined &&
          (ignoreSpaces
            ? stripAllSpaces(actual) === stripAllSpaces(line.text)
            : actual.replace(/\r$/u, "") === line.text.replace(/\r$/u, ""));

        if (!sameText) {
          throw new Error(
            "The file contents do not match the displayed diff. Refresh the diff and try again.",
          );
        }

        index += 1;
      }
    }

    const offset = input.startLine - 1;
    const highlighted = await highlightFileLines(lines, input.path, offset, input.limit);

    return {
      status: "read",
      side,
      totalLines: lines.length,
      lines: highlighted.map((line, index) => ({
        ...line,
        number: input.startLine + index,
        newline: endsInNewline || input.startLine + index < lines.length,
      })),
    };
  } catch (error) {
    return {
      status: "unavailable",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

async function* diffsForSearch(
  { workspaceDirectory, hideWhitespace }: SearchInput,
  { section, gitOverride }: SearchInput["sections"][number],
): AsyncGenerator<{ path: string; diff: UnhighlightedDiff | undefined }> {
  const filterSet =
    section.files !== undefined && section.files.length > 0
      ? new Set(section.files.map(normalizeRelPath))
      : undefined;
  const includes = (path: string) => filterSet === undefined || filterSet.has(path);

  if (section.source.kind === "patch") {
    for (const { path, diff } of parseRawUnifiedPatch(section.source.patch, hideWhitespace)) {
      if (includes(path)) {
        yield { path, diff };
      }
    }

    return;
  }

  const { resolvedDirectory, baseArgs, entries } = await resolveGitSectionScope(
    workspaceDirectory,
    section,
    gitOverride,
    undefined,
  );
  const sorted = entries.toSorted((a, b) => compareGitHubDiffPath(a.path, b.path));

  for (let start = 0; start < sorted.length; start += 16) {
    yield* await Promise.all(
      sorted.slice(start, start + 16).map(async (entry) => ({
        path: entry.path,
        diff: await readSingleGitDiff(resolvedDirectory, baseArgs, entry, hideWhitespace).catch(
          () => undefined,
        ),
      })),
    );
  }
}

export async function searchAiReview(
  input: SearchInput,
): Promise<RpcOutput<typeof aiReviewSearchRpc>> {
  const needle = new RegExp(input.query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu");
  const hits: ReviewSearchHit[] = [];
  const unavailableSections: string[] = [];
  let lineCount = 0;
  let fileCount = 0;
  let skippedFiles = 0;

  for (const scope of input.sections) {
    const sectionId = scope.section.id;

    try {
      for await (const { path, diff } of diffsForSearch(input, scope)) {
        if (diff === undefined || !textDiffKinds.has(diff.kind)) {
          skippedFiles += 1;
          continue;
        }

        const previousCount = lineCount;

        for (const [hunkIndex, hunk] of diff.hunks.entries()) {
          let oldLine = hunk.oldStart;
          let newLine = hunk.newStart;

          for (const { kind, text } of hunk.lines) {
            const side = kind === "removed" ? "old" : "new";
            const line = side === "old" ? oldLine : newLine;

            if (kind !== "added") {
              oldLine += 1;
            }

            if (kind !== "removed") {
              newLine += 1;
            }

            if (kind === "context" || line < 1) {
              continue;
            }

            const match = needle.exec(text);

            if (match === null) {
              continue;
            }

            lineCount += 1;

            if (lineCount <= input.offset || hits.length >= reviewSearchPageSize) {
              continue;
            }

            const column = match.index;
            const end = column + match[0].length;
            const from = Math.max(0, column - 64);
            const to = Math.min(text.length, end + 96);

            hits.push({
              sectionId,
              path,
              side,
              line,
              hunkIndex,
              column,
              version: diff.version,
              before: (from === 0 ? "" : "…") + text.slice(from, column),
              match: match[0],
              after: text.slice(end, to) + (to === text.length ? "" : "…"),
            });
          }
        }

        if (lineCount > previousCount) {
          fileCount += 1;
        }
      }
    } catch {
      unavailableSections.push(sectionId);
    }
  }

  return { hits, lineCount, fileCount, skippedFiles, unavailableSections };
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
    const parents = (parts[5]?.trim() ?? "").split(" ").filter(Boolean);

    if (hash.length === 0) {
      continue;
    }

    commits.push({
      hash,
      short: short || hash.slice(0, 8),
      subject: subject || "(no subject)",
      author,
      authoredAt: Number.isFinite(authoredAt) ? authoredAt : 0,
      parents,
    });
  }

  return commits;
}

async function resolveSymbolicName(repoDir: string, ref: string): Promise<string | undefined> {
  const out = (
    await git(repoDir, "rev-parse", ["--abbrev-ref", ref]).catch(() => Buffer.alloc(0))
  )
    .toString("utf8")
    .split("\n")[0]
    ?.trim();

  return out !== undefined && out.length > 0 ? out : undefined;
}

function remoteBranchShortName(remoteRef: string): string {
  const slash = remoteRef.indexOf("/");

  return slash === -1 ? remoteRef : remoteRef.slice(slash + 1);
}

function parseDiffNumstat(buf: Buffer): SectionDiffStats {
  let files = 0;
  let added = 0;
  let removed = 0;

  for (const raw of buf.toString("utf8").split("\n")) {
    const line = raw.trim();

    if (line.length === 0) {
      continue;
    }

    const parts = line.split("\t");

    if (parts.length < 3) {
      continue;
    }

    files += 1;
    const addNum = Number.parseInt(parts[0] ?? "", 10);
    const remNum = Number.parseInt(parts[1] ?? "", 10);

    if (Number.isFinite(addNum)) {
      added += addNum;
    }

    if (Number.isFinite(remNum)) {
      removed += remNum;
    }
  }

  return { files, added, removed };
}

export async function listAiReviewSectionCommits({
  workspaceDirectory,
  section,
  gitOverride,
  hideWhitespace,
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
    const branchRaw = await resolveSymbolicName(repoDir, "HEAD");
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
    const gitHeadRef = requestedHead && requestedHead.length > 0 ? requestedHead : "HEAD";

    if (!(await verifyCommitRef(repoDir, gitHeadRef))) {
      return {
        resolvedDirectory: repoDir,
        branch,
        headRef: gitHeadRef,
        commits: [],
        error: `找不到目标分支或提交引用: ${gitHeadRef}`,
      };
    }

    // Display the actual local development branch name instead of literal "HEAD".
    let displayHeadRef = gitHeadRef;

    if (gitHeadRef === "HEAD") {
      if (branch !== "HEAD") {
        displayHeadRef = branch;
      } else {
        const shortSha = (
          await git(repoDir, "rev-parse", ["--short", "HEAD"]).catch(() => Buffer.alloc(0))
        )
          .toString("utf8")
          .split("\n")[0]
          ?.trim();

        displayHeadRef = shortSha ? `HEAD@${shortSha}` : "HEAD";
      }
    }

    const requestedBase =
      mergedGit.baseBranch?.trim() ||
      (section.source.kind === "range" ? section.source.from : undefined);

    let resolvedBase: string | undefined;

    if (requestedBase !== undefined && requestedBase.length > 0) {
      if (await verifyCommitRef(repoDir, requestedBase)) {
        const prettyBase =
          requestedBase === "@{u}" || requestedBase.endsWith("/HEAD")
            ? ((await resolveSymbolicName(repoDir, requestedBase)) ?? requestedBase)
            : requestedBase;

        resolvedBase = prettyBase;
      } else {
        return {
          resolvedDirectory: repoDir,
          branch,
          headRef: displayHeadRef,
          baseRef: requestedBase,
          commits: [],
          error: `找不到基准分支或提交引用: ${requestedBase}`,
        };
      }
    } else {
      // Only treat `<head>@{u}` as the base branch when its remote branch name differs from the
      // local dev branch (e.g. `feat/foo` tracking `origin/kunminghu-v2`). If `feat/foo` was
      // pushed with `-u` (`origin/feat/foo`), `@{u}` is the same PR branch, NOT the base branch.
      const upstreamQuery = gitHeadRef === "HEAD" ? "@{u}" : `${gitHeadRef}@{u}`;
      const upstreamName = await resolveSymbolicName(repoDir, upstreamQuery);
      const localDevName = displayHeadRef;

      if (
        upstreamName !== undefined &&
        upstreamName !== upstreamQuery &&
        remoteBranchShortName(upstreamName) !== localDevName &&
        (await verifyCommitRef(repoDir, upstreamName))
      ) {
        resolvedBase = upstreamName;
      } else {
        const candidates = [
          "upstream/HEAD",
          "origin/HEAD",
          "upstream/master",
          "origin/master",
          "upstream/main",
          "origin/main",
          "master",
          "main",
        ];

        for (const candidate of candidates) {
          const pretty = candidate.endsWith("/HEAD")
            ? await resolveSymbolicName(repoDir, candidate)
            : candidate;

          if (
            pretty === undefined ||
            pretty.endsWith("/HEAD") ||
            pretty === branch ||
            pretty === displayHeadRef ||
            pretty === gitHeadRef
          ) {
            continue;
          }

          if (await verifyCommitRef(repoDir, pretty)) {
            resolvedBase = pretty;
            break;
          }
        }
      }
    }

    const logFormat = "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at%x1f%P";
    const logArgs =
      resolvedBase !== undefined
        ? ["--reverse", "--no-merges", "--max-count=100", logFormat, `${resolvedBase}..${gitHeadRef}`]
        : section.source.kind === "commit"
          ? ["-n", "1", logFormat, gitHeadRef]
          : ["--reverse", "--no-merges", "--max-count=20", logFormat, gitHeadRef];

    const wsNumstat = hideWhitespace === true ? ignoringWhitespace : [];
    const [out, numstatOut, countOut] = await Promise.all([
      git(repoDir, "log", logArgs),
      resolvedBase !== undefined
        ? git(repoDir, "diff", ["--numstat", ...wsNumstat, `${resolvedBase}...${gitHeadRef}`]).catch(
            () => Buffer.alloc(0),
          )
        : Promise.resolve(Buffer.alloc(0)),
      resolvedBase !== undefined
        ? git(repoDir, "rev-list", ["--count", "--no-merges", `${resolvedBase}..${gitHeadRef}`]).catch(
            () => Buffer.alloc(0),
          )
        : Promise.resolve(Buffer.alloc(0)),
    ]);
    const commits = parseLogCommitsZ(out);
    const baseStats = resolvedBase !== undefined ? parseDiffNumstat(numstatOut) : undefined;
    const parsedTotal = Number.parseInt(countOut.toString("utf8").trim(), 10);
    const totalCommits =
      resolvedBase !== undefined && Number.isFinite(parsedTotal) ? parsedTotal : commits.length;

    let displayBaseRef = resolvedBase;

    if (resolvedBase !== undefined && commitHashPattern.test(resolvedBase)) {
      const refsOut = await git(repoDir, "for-each-ref", [
        "--points-at",
        resolvedBase,
        "--format=%(refname:short)",
        "refs/remotes",
        "refs/heads",
      ]).catch(() => Buffer.alloc(0));
      const matchedRefs = refsOut
        .toString("utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.endsWith("/HEAD"));
      const preferred =
        matchedRefs.find((r) => r.startsWith("upstream/")) ??
        matchedRefs.find((r) => r.startsWith("origin/")) ??
        matchedRefs[0];

      if (preferred !== undefined) {
        displayBaseRef = preferred;
      }
    }

    return {
      resolvedDirectory: repoDir,
      branch,
      ...(displayBaseRef !== undefined ? { baseRef: displayBaseRef } : {}),
      headRef: displayHeadRef,
      ...(baseStats !== undefined ? { baseStats } : {}),
      totalCommits,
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

const remoteUrlPattern =
  /^(?:[a-z+]+:\/\/(?<authority>[^/]+)\/|(?<login>[^/:]+):(?!\/\/))\/*(?<path>.*?)(?:\.git)?\/*$/iu;
const prUrlPattern = /https?:\/\/[^\s)>"'`]+\/(?:pull|merge_requests)\/(\d+)\b[^\s)>"'`]*/giu;

const repoPrPattern = /(?:[a-zA-Z0-9._-]+\/)?(?<repo>[a-zA-Z0-9._-]+)#(?<num>\d+)\b/u;
const urlRepoPrPattern = /\/(?<repo>[^/]+)\/(?:pull|merge_requests)\/(?<num>\d+)\b/iu;

function shortPrLabelOf(section: ReviewSection, prUrl?: string, prNumber?: string): string {
  const trimmed = section.label.trim();
  const labelPr = repoPrPattern.exec(trimmed)?.groups;

  if (labelPr?.["repo"] && labelPr["num"]) {
    return `${labelPr["repo"]}#${labelPr["num"]}`;
  }

  if (prUrl !== undefined) {
    const urlPr = urlRepoPrPattern.exec(prUrl)?.groups;

    if (urlPr?.["repo"] && urlPr["num"]) {
      return `${urlPr["repo"]}#${urlPr["num"]}`;
    }
  }

  const head = trimmed
    .split(/\s+[—–-]\s+|[:：]\s*/u)[0]
    ?.replace(/\s*\((?:OPEN|CLOSED|MERGED|DRAFT)\)\s*$/iu, "")
    .trim();

  if (head !== undefined && head.length > 0 && head.length <= 24) {
    return head;
  }

  if (prNumber !== undefined && prNumber.length > 0) {
    const repoName = section.directory.split("/").filter(Boolean).at(-1) ?? section.id;

    return `${repoName}#${prNumber}`;
  }

  return (head && head.length > 0 ? head : trimmed).slice(0, 24);
}

function prUrlFromRemoteUrl(remoteUrl: string, prNumber: string): string | null {
  const groups = remoteUrlPattern.exec(remoteUrl.trim())?.groups;
  const repoPath = groups?.["path"]?.replace(/^\/+|\/+$/gu, "");

  if (repoPath === undefined || repoPath.length === 0 || !repoPath.includes("/")) {
    return null;
  }

  const rawHost = [groups?.["authority"] ?? "", groups?.["login"] ?? ""]
    .join("")
    .replaceAll(/.*@|:\d*$/gu, "")
    .toLowerCase();

  if (rawHost.length === 0) {
    return null;
  }

  const host = rawHost === "ssh.github.com" ? "github.com" : rawHost;
  const segment = host.includes("gitlab") ? "-/merge_requests" : "pull";

  return `https://${host}/${repoPath}/${segment}/${prNumber}`;
}

function extractPrUrls(text: string): { url: string; number: string }[] {
  const found: { url: string; number: string }[] = [];

  for (const match of text.matchAll(prUrlPattern)) {
    const url = match[0];
    const number = match[1];

    if (url !== undefined && number !== undefined) {
      found.push({ url, number });
    }
  }

  return found;
}

export async function resolveAiReviewSectionLinks({
  workspaceDirectory,
  sections,
  summary,
}: RpcInput<typeof aiReviewSectionLinksRpc>): Promise<RpcOutput<typeof aiReviewSectionLinksRpc>> {
  const summaryUrls = summary !== undefined ? extractPrUrls(summary) : [];
  const links: SectionPrLink[] = [];
  const seenUrls = new Set<string>();

  for (const section of sections) {
    const explicit = section.prUrl?.trim();

    if (explicit !== undefined && /^https?:\/\//iu.test(explicit)) {
      if (!seenUrls.has(explicit)) {
        seenUrls.add(explicit);
        const numMatch = /\/(?:pull|merge_requests)\/(\d+)/iu.exec(explicit);

        links.push({
          sectionId: section.id,
          label: shortPrLabelOf(section, explicit, numMatch?.[1]),
          url: explicit,
        });
      }

      continue;
    }

    const sectionUrls = extractPrUrls(`${section.label}\n${section.summary ?? ""}`);
    const firstInSection = sectionUrls[0];

    if (firstInSection !== undefined) {
      if (!seenUrls.has(firstInSection.url)) {
        seenUrls.add(firstInSection.url);
        links.push({
          sectionId: section.id,
          label: shortPrLabelOf(section, firstInSection.url, firstInSection.number),
          url: firstInSection.url,
        });
      }

      continue;
    }

    const prNumMatch = /#(\d+)\b/u.exec(section.label);
    const prNumber = prNumMatch?.[1];

    if (prNumber === undefined) {
      continue;
    }

    const summaryMatch = summaryUrls.find((item) => item.number === prNumber);

    if (summaryMatch !== undefined) {
      if (!seenUrls.has(summaryMatch.url)) {
        seenUrls.add(summaryMatch.url);
        links.push({
          sectionId: section.id,
          label: shortPrLabelOf(section, summaryMatch.url, prNumber),
          url: summaryMatch.url,
        });
      }

      continue;
    }

    // Strictly local `git config` remote lookup (zero network calls) to turn e.g. Utility#170 into
    // https://github.com/OpenXiangShan/Utility/pull/170 when the local clone has upstream/origin.
    const candidateDir = resolveSectionDirectory(
      workspaceDirectory,
      section.git?.worktree ?? section.directory,
    );
    const remotes = (await remotesConfigured(candidateDir).catch(() => [])).filter(
      (item) => item.remote.length > 0 && item.url.length > 0,
    );
    const orderedRemotes = [
      ...remotes.filter((r) => r.remote === "upstream"),
      ...remotes.filter((r) => r.remote === "origin"),
      ...remotes.filter((r) => r.remote !== "upstream" && r.remote !== "origin"),
    ];

    for (const remote of orderedRemotes) {
      const built = prUrlFromRemoteUrl(remote.url, prNumber);

      if (built !== null) {
        if (!seenUrls.has(built)) {
          seenUrls.add(built);
          links.push({
            sectionId: section.id,
            label: shortPrLabelOf(section, built, prNumber),
            url: built,
          });
        }

        break;
      }
    }
  }

  return { links };
}
