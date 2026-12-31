import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  discoverWorkspaceGitRepos,
  listAiReviewSectionCommits,
  parseRawUnifiedPatch,
  readAiReviewFileLines,
  readAiReviewSectionDiff,
  resolveAiReviewSectionLinks,
  searchAiReview,
} from "./ai-review-diff";
import {
  clearAiReview,
  handleAiReviewMarkSent,
  handleAiReviewReply,
  listAiReviews,
  publishAiReview,
  updateAiReview,
} from "./ai-review-store";
import { buildReviewSystemInstruction } from "./ai-review-tools";

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
}

describe("parseRawUnifiedPatch", () => {
  it("parses multi-file standard unified diff patches", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +10,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " export { a, b };",
      "diff --git a/src/b.ts b/src/b.ts",
      "--- /dev/null",
      "+++ b/src/b.ts",
      "@@ -0,0 +1,2 @@",
      "+export const hello = 'world';",
      "+export const n = 42;",
    ].join("\n");

    const files = parseRawUnifiedPatch(patch);

    expect(files).toHaveLength(2);
    expect(files[0]?.path).toBe("src/a.ts");
    expect(files[0]?.diff.added).toBe(2);
    expect(files[0]?.diff.removed).toBe(1);
    expect(files[0]?.diff.hunks[0]?.newStart).toBe(10);
    expect(files[1]?.path).toBe("src/b.ts");
    expect(files[1]?.fileStatus).toBe("added");
    expect(files[1]?.diff.added).toBe(2);
  });

  it("ignores whitespace-only changes like GitHub ?w=1 and sorts paths in GitHub ASCII order", () => {
    const patch = [
      "diff --git a/src/z.scala b/src/z.scala",
      "--- a/src/z.scala",
      "+++ b/src/z.scala",
      "@@ -1,3 +1,3 @@",
      " object Z {",
      "-  val a = 1",
      "+    val a = 1",
      " }",
      "diff --git a/Makefile b/Makefile",
      "--- a/Makefile",
      "+++ b/Makefile",
      "@@ -1,4 +1,4 @@",
      " all:",
      "-  echo hi",
      "+    echo hi",
      "-  echo old",
      "+  echo new",
      " done:",
    ].join("\n");

    const files = parseRawUnifiedPatch(patch, true);

    expect(files.map((f) => f.path)).toEqual(["Makefile", "src/z.scala"]);
    expect(files[0]?.diff.added).toBe(1);
    expect(files[0]?.diff.removed).toBe(1);
    expect(files[1]?.diff.kind).toBe("whitespace");
    expect(files[1]?.diff.added).toBe(0);
    expect(files[1]?.diff.removed).toBe(0);
  });
});

describe("readAiReviewSectionDiff across multiple subdirectories", () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const dir of tempRoots.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads working changes, commit diffs, file whitelists, and raw patches from subdirectories", async () => {
    const parent = mkdtempSync(join(tmpdir(), "paseo-ai-review-"));

    tempRoots.push(parent);

    // Subdirectory A: uncommitted working changes + untracked file
    const subA = join(parent, "sub-a");

    initRepo(subA);
    writeFileSync(join(subA, "core.ts"), "export const x = 1;\nexport const y = 2;\n");
    writeFileSync(join(subA, "ignored-noise.ts"), "export const noise = 1;\n");
    execFileSync("git", ["add", "."], { cwd: subA });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: subA });

    writeFileSync(join(subA, "core.ts"), "export const x = 10;\nexport const y = 2;\n");
    writeFileSync(join(subA, "ignored-noise.ts"), "export const noise = 999;\n");
    writeFileSync(join(subA, "added.ts"), "export const fresh = true;\n");

    // Subdirectory B: committed change
    const subB = join(parent, "sub-b");

    initRepo(subB);
    writeFileSync(join(subB, "iface.h"), "int ping(void);\n");
    execFileSync("git", ["add", "."], { cwd: subB });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: subB });
    writeFileSync(join(subB, "iface.h"), "int ping(int timeout_ms);\n");
    execFileSync("git", ["add", "."], { cwd: subB });
    execFileSync("git", ["commit", "-q", "-m", "add timeout"], { cwd: subB });

    const diffA = await readAiReviewSectionDiff({
      workspaceDirectory: parent,
      section: {
        id: "sub-a",
        label: "Sub A",
        directory: "sub-a",
        source: { kind: "working" },
        files: ["core.ts", "added.ts"],
      },
    });

    expect(diffA.error).toBeUndefined();
    expect(diffA.files.map((f) => f.path).toSorted()).toEqual(["added.ts", "core.ts"]);

    const diffB = await readAiReviewSectionDiff({
      workspaceDirectory: parent,
      section: {
        id: "sub-b",
        label: "Sub B",
        directory: "sub-b",
        source: { kind: "commit", commit: "HEAD" },
      },
    });

    expect(diffB.error).toBeUndefined();
    expect(diffB.files).toHaveLength(1);
    expect(diffB.files[0]?.path).toBe("iface.h");

    const diffPatch = await readAiReviewSectionDiff({
      workspaceDirectory: parent,
      section: {
        id: "patch-sec",
        label: "Virtual Patch",
        directory: "non-git-dir",
        source: {
          kind: "patch",
          patch: "--- a/note.txt\n+++ b/note.txt\n@@ -1,1 +1,2 @@\n line1\n+line2\n",
        },
      },
    });

    expect(diffPatch.files).toHaveLength(1);
    expect(diffPatch.files[0]?.path).toBe("note.txt");

    // Large (>1000 changed lines) and generated lockfiles collapse by default to save client memory,
    // while preserving line stats and expanding on demand via expandPaths.
    const bigLines = Array.from({ length: 1050 }, (_, idx) => `export const v${String(idx)} = ${String(idx)};`).join("\n");

    writeFileSync(join(subA, "huge.ts"), `${bigLines}\n`);
    writeFileSync(join(subA, "package-lock.json"), '{"lockfileVersion":3}\n');
    execFileSync("git", ["add", "huge.ts", "package-lock.json"], { cwd: subA });

    const collapsedDiff = await readAiReviewSectionDiff({
      workspaceDirectory: parent,
      section: {
        id: "sub-a-large",
        label: "Sub A Large",
        directory: "sub-a",
        source: { kind: "staged" },
      },
    });

    const hugeFile = collapsedDiff.files.find((f) => f.path === "huge.ts");
    const lockFile = collapsedDiff.files.find((f) => f.path === "package-lock.json");

    expect(hugeFile && !("error" in hugeFile) && hugeFile.collapsed).toBe("large");
    expect(hugeFile && !("error" in hugeFile) && hugeFile.hunks).toEqual([]);
    expect(hugeFile && !("error" in hugeFile) && hugeFile.added).toBe(1050);
    expect(lockFile && !("error" in lockFile) && lockFile.collapsed).toBe("generated");
    expect(lockFile && !("error" in lockFile) && lockFile.hunks).toEqual([]);

    const expandedDiff = await readAiReviewSectionDiff({
      workspaceDirectory: parent,
      section: {
        id: "sub-a-large",
        label: "Sub A Large",
        directory: "sub-a",
        source: { kind: "staged" },
      },
      expandPaths: ["huge.ts"],
    });
    const expandedHuge = expandedDiff.files.find((f) => f.path === "huge.ts");

    expect(expandedHuge && !("error" in expandedHuge) && expandedHuge.collapsed).toBeUndefined();
    expect(expandedHuge && !("error" in expandedHuge) && expandedHuge.hunks.length).toBeGreaterThan(0);

    // GitHub ?w=1 behavior on real git repo: whitespace-only files mark kind "whitespace" with
    // +0 -0, mixed files hide indentation-only changes, fileStatus is preserved, and paths are
    // sorted in GitHub ASCII order.
    const subWs = join(parent, "sub-ws");

    initRepo(subWs);
    writeFileSync(join(subWs, "Makefile"), "all:\n  echo a\n  echo b\n");
    writeFileSync(join(subWs, "indent-only.scala"), "object A {\n  val x = 1\n}\n");
    writeFileSync(join(subWs, "removed.txt"), "bye\n");
    execFileSync("git", ["add", "."], { cwd: subWs });
    execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: subWs });
    const baseBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: subWs,
      encoding: "utf8",
    }).trim();

    execFileSync("git", ["checkout", "-q", "-b", "feat/ws"], { cwd: subWs });
    writeFileSync(join(subWs, "Makefile"), "all:\n    echo a\n  echo c\n");
    writeFileSync(join(subWs, "indent-only.scala"), "object A {\n      val x = 1\n}\n");
    rmSync(join(subWs, "removed.txt"));
    writeFileSync(join(subWs, "added.scala"), "object Added\n");
    execFileSync("git", ["add", "-A"], { cwd: subWs });
    execFileSync("git", ["commit", "-q", "-m", "ws + real change"], { cwd: subWs });

    const wsSection = {
      id: "ws-sec",
      label: "WS",
      directory: "sub-ws",
      source: { kind: "range" as const, from: baseBranch, to: "HEAD" },
    };

    const diffWs = await readAiReviewSectionDiff({
      workspaceDirectory: parent,
      section: wsSection,
      hideWhitespace: true,
    });

    expect(diffWs.files.map((f) => f.path)).toEqual([
      "Makefile",
      "added.scala",
      "indent-only.scala",
      "removed.txt",
    ]);
    const mk = diffWs.files[0];
    const addedF = diffWs.files[1];
    const indentF = diffWs.files[2];
    const removedF = diffWs.files[3];

    expect(mk && !("error" in mk) && { status: mk.fileStatus, added: mk.added, removed: mk.removed }).toEqual({
      status: "modified",
      added: 1,
      removed: 1,
    });
    expect(addedF && !("error" in addedF) && addedF.fileStatus).toBe("added");
    expect(indentF && !("error" in indentF) && { kind: indentF.kind, added: indentF.added, removed: indentF.removed }).toEqual({
      kind: "whitespace",
      added: 0,
      removed: 0,
    });
    expect(removedF && !("error" in removedF) && removedF.fileStatus).toBe("deleted");

    const commitsWithWs = await listAiReviewSectionCommits({
      workspaceDirectory: parent,
      section: wsSection,
      hideWhitespace: true,
    });
    const commitsRaw = await listAiReviewSectionCommits({
      workspaceDirectory: parent,
      section: wsSection,
      hideWhitespace: false,
    });

    expect(commitsWithWs.baseStats).toEqual({ files: 3, added: 2, removed: 2 });
    expect(commitsRaw.baseStats).toEqual({ files: 4, added: 4, removed: 4 });
  });
});

describe("discoverWorkspaceGitRepos", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves explicit AI worktree/branch targets without blind-scanning worktrees/ or jobs/", async () => {
    const parent = mkdtempSync(join(tmpdir(), "ai-review-repos-"));
    dirs.push(parent);

    const repoA = join(parent, "XiangShan");
    const wtNoise = join(parent, "worktrees", "old-run");
    const wtActive = join(parent, "worktrees", "active-layer");

    initRepo(repoA);
    writeFileSync(join(repoA, "README.md"), "base\n");
    execFileSync("git", ["add", "."], { cwd: repoA });
    execFileSync("git", ["commit", "-q", "-m", "init a"], { cwd: repoA });
    const baseBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repoA,
      encoding: "utf8",
    }).trim();

    // Create a real git worktree on a new local branch under worktrees/active-layer
    execFileSync("git", ["worktree", "add", "-q", "-b", "feat/layers", wtActive], { cwd: repoA });
    writeFileSync(join(wtActive, "README.md"), "updated on layer branch\n");
    execFileSync("git", ["add", "."], { cwd: wtActive });
    execFileSync("git", ["commit", "-q", "-m", "layer change"], { cwd: wtActive });

    // Create unrelated noise repo under worktrees/old-run (must be skipped during workspace scan)
    initRepo(wtNoise);
    writeFileSync(join(wtNoise, "old.txt"), "noise\n");
    execFileSync("git", ["add", "."], { cwd: wtNoise });
    execFileSync("git", ["commit", "-q", "-m", "old"], { cwd: wtNoise });

    // 1. Explicit AI target resolves worktree + branch + baseBranch without scanning workspace
    const explicit = await discoverWorkspaceGitRepos({
      workspaceDirectory: parent,
      targets: [
        {
          label: "XiangShan#7260",
          directory: "XiangShan",
          worktree: "worktrees/active-layer",
          branch: "feat/layers",
          baseBranch,
          fromAi: true,
        },
      ],
      scanWorkspace: false,
    });

    expect(explicit.repos).toHaveLength(1);
    expect(explicit.repos[0]?.label).toBe("XiangShan#7260");
    expect(explicit.repos[0]?.relativePath).toBe("worktrees/active-layer");
    expect(explicit.repos[0]?.branch).toBe("feat/layers");
    // Checked-out branch maps to "worktree" so uncommitted edits + per-commit history both show.
    expect(explicit.repos[0]?.pickedHead).toBe("worktree");
    expect(explicit.repos[0]?.pickedBase).toBe(`refs/heads/${baseBranch}`);
    expect(explicit.repos[0]?.requestedRefLabel).toBe(`${baseBranch}..feat/layers`);
    expect(explicit.repos[0]?.fromAi).toBe(true);
    expect(explicit.repos[0]?.isWorktree).toBe(true);

    // Asking for a different (non-checked-out) branch on repoA resolves to refs/heads/<branch>.
    const otherBranch = await discoverWorkspaceGitRepos({
      workspaceDirectory: parent,
      targets: [
        {
          label: "XiangShan branch ref",
          directory: "XiangShan",
          branch: "feat/layers",
          baseBranch,
        },
      ],
      scanWorkspace: false,
    });

    expect(otherBranch.repos[0]?.pickedHead).toBe("refs/heads/feat/layers");

    // 2. Workspace scan finds top-level XiangShan and skips worktrees/old-run
    const scanned = await discoverWorkspaceGitRepos({
      workspaceDirectory: parent,
      scanWorkspace: true,
    });

    expect(scanned.repos.map((r) => r.relativePath)).toEqual(["XiangShan"]);

    // 3. Per-section commit listing returns ONLY the feature branch's commits (ignoring base commits & untracked files)
    writeFileSync(join(wtActive, "untracked-noise.log"), "ignore me\n");
    writeFileSync(join(wtActive, "second.scala"), "object Second\n");
    execFileSync("git", ["add", "second.scala"], { cwd: wtActive });
    execFileSync("git", ["commit", "-q", "-m", "second layer commit"], { cwd: wtActive });

    const section = {
      id: "xs",
      label: "XiangShan#7260",
      directory: "XiangShan",
      source: { kind: "patch" as const, patch: "" },
      git: {
        worktree: "worktrees/active-layer",
        branch: "feat/layers",
        baseBranch,
      },
    };
    const listed = await listAiReviewSectionCommits({
      workspaceDirectory: parent,
      section,
    });

    expect(listed.error).toBeUndefined();
    expect(listed.baseRef).toBe(baseBranch);
    expect(listed.headRef).toBe("feat/layers");
    expect(listed.baseStats).toEqual({ files: 2, added: 2, removed: 1 });
    expect(listed.totalCommits).toBe(2);
    expect(listed.commits.map((c) => c.subject)).toEqual([
      "layer change",
      "second layer commit",
    ]);

    // Without explicit git.branch/baseBranch, resolves actual local dev branch name (not literal
    // "HEAD") and ignores `@{u}` when it points to the pushed copy of the same PR branch.
    const autoBranchSection = {
      id: "xs-auto",
      label: "XiangShan#7260",
      directory: "worktrees/active-layer",
      source: { kind: "working" as const },
    };
    const autoListed = await listAiReviewSectionCommits({
      workspaceDirectory: parent,
      section: autoBranchSection,
    });

    expect(autoListed.error).toBeUndefined();
    expect(autoListed.headRef).toBe("feat/layers");
    expect(autoListed.baseRef).toBe(baseBranch);
    expect(autoListed.baseStats).toEqual({ files: 2, added: 2, removed: 1 });
    expect(autoListed.totalCommits).toBe(2);
    expect(autoListed.commits).toHaveLength(2);

    // Even when section.source.kind === "commit", still counts all commits on the branch vs base.
    const commitSourceListed = await listAiReviewSectionCommits({
      workspaceDirectory: parent,
      section: {
        id: "xs-commit-src",
        label: "XiangShan#7260",
        directory: "worktrees/active-layer",
        source: { kind: "commit" as const, commit: "HEAD" },
      },
    });

    expect(commitSourceListed.error).toBeUndefined();
    expect(commitSourceListed.baseRef).toBe(baseBranch);
    expect(commitSourceListed.totalCommits).toBe(2);
    expect(commitSourceListed.commits).toHaveLength(2);

    // Reading a single commit diff reads only that commit's tracked changes (never untracked-noise.log).
    const secondCommitHash = listed.commits[1]?.hash;
    const singleCommitDiff = await readAiReviewSectionDiff({
      workspaceDirectory: parent,
      section,
      commitHash: secondCommitHash,
    });

    expect(singleCommitDiff.error).toBeUndefined();
    expect(singleCommitDiff.files.map((f) => f.path)).toEqual(["second.scala"]);

    // 4. Local git remote + #number resolves clickable PR links offline (zero network)
    execFileSync("git", ["remote", "add", "origin", "https://github.com/OpenXiangShan/XiangShan.git"], {
      cwd: repoA,
    });
    const prLinks = await resolveAiReviewSectionLinks({
      workspaceDirectory: parent,
      sections: [
        section,
        {
          id: "explicit",
          label: "Utility#170 — VerificationLayers API",
          directory: "missing-dir",
          source: { kind: "working" },
          prUrl: "https://github.com/OpenXiangShan/Utility/pull/170",
        },
      ],
    });

    expect(prLinks.links).toEqual([
      {
        sectionId: "xs",
        label: "XiangShan#7260",
        url: "https://github.com/OpenXiangShan/XiangShan/pull/7260",
      },
      {
        sectionId: "explicit",
        label: "Utility#170",
        url: "https://github.com/OpenXiangShan/Utility/pull/170",
      },
    ]);
  });
});

describe("ai-review-store lifecycle", () => {
  const testWorkspace = `test-wks-${String(Date.now())}`;

  afterEach(async () => {
    const listed = await listAiReviews({ workspaceId: testWorkspace });

    for (const review of listed.reviews) {
      await clearAiReview(testWorkspace, review.id);
    }

    rmSync(join(homedir(), ".paseo", "ai-code-review", `${testWorkspace}.json`), { force: true });
  });

  it("publishes, records user replies, marks sent, and preserves threads on AI updates", async () => {
    const published = await publishAiReview({
      workspaceId: testWorkspace,
      sourceAgentId: "agent-main-1",
      sourceAgentTitle: "Main Coding Session",
      title: "跨子目录协议升级",
      summary: "同步修改了 sub-a 与 sub-b。",
      sections: [
        { id: "a", label: "Sub A", directory: "sub-a", source: { kind: "working" } },
        { id: "b", label: "Sub B", directory: "sub-b", source: { kind: "commit", commit: "HEAD" } },
      ],
      annotations: [
        {
          id: "ann-1",
          sectionId: "a",
          path: "core.ts",
          startLine: 1,
          endLine: 1,
          title: "调整常量默认值",
          body: "把 `x` 从 1 改为 10 以匹配新协议。",
          category: "design",
          order: 1,
        },
      ],
    });

    expect(published.sourceAgentId).toBe("agent-main-1");
    expect(published.annotations).toHaveLength(1);

    const autoDraft1 = await handleAiReviewReply({
      workspaceId: testWorkspace,
      reviewId: published.id,
      action: {
        kind: "set-annotation-draft",
        annotationId: "ann-1",
        body: "初步意见",
      },
    });

    expect(autoDraft1.review.annotations[0]?.replies).toHaveLength(1);
    expect(autoDraft1.review.annotations[0]?.replies[0]?.body).toBe("初步意见");

    const addedReply = await handleAiReviewReply({
      workspaceId: testWorkspace,
      reviewId: published.id,
      action: {
        kind: "set-annotation-draft",
        annotationId: "ann-1",
        body: "这里改成 10 会不会影响旧版测试？",
      },
    });

    expect(addedReply.createdId).toBe(autoDraft1.createdId);
    expect(addedReply.review.annotations[0]?.replies).toHaveLength(1);
    expect(addedReply.review.annotations[0]?.replies[0]?.status).toBe("draft");

    const sent = await handleAiReviewMarkSent({
      workspaceId: testWorkspace,
      reviewId: published.id,
      replyIds: [addedReply.createdId ?? ""],
      commentIds: [],
      generalMessage: "整体思路没问题，注意两个子目录命名保持一致。",
    });

    expect(sent.review.annotations[0]?.replies[0]?.status).toBe("sent");
    expect(sent.review.generalReplies).toHaveLength(1);
    expect(sent.review.generalReplies[0]?.author).toBe("user");

    const updated = await updateAiReview({
      workspaceId: testWorkspace,
      sourceAgentId: "agent-main-1",
      sourceAgentTitle: "Main Coding Session",
      reviewId: published.id,
      aiReplies: [
        {
          annotationId: "ann-1",
          body: "已补充兼容配置，旧版测试全部通过。",
          resolve: true,
        },
      ],
      globalReply: "已统一两个子目录里的命名。",
    });

    expect(updated.annotations[0]?.resolved).toBe(true);
    expect(updated.annotations[0]?.replies).toHaveLength(2);
    expect(updated.annotations[0]?.replies[1]?.author).toBe("agent");
    expect(updated.generalReplies).toHaveLength(2);
    expect(updated.generalReplies[1]?.author).toBe("agent");

    // A new AI reply on an already-resolved annotation cancels resolved so gray/checkmark clears.
    const reopenedByAi = await updateAiReview({
      workspaceId: testWorkspace,
      sourceAgentId: "agent-main-1",
      sourceAgentTitle: "Main Coding Session",
      reviewId: published.id,
      aiReplies: [
        {
          annotationId: "ann-1",
          body: "补充说明：还同步更新了边界测试。",
          resolve: true,
        },
      ],
    });

    expect(reopenedByAi.annotations[0]?.resolved).toBe(false);
    expect(reopenedByAi.annotations[0]?.replies).toHaveLength(3);

    // Standalone line comment can be replied to & resolved by AI via commentReplies.
    const addedComment = await handleAiReviewReply({
      workspaceId: testWorkspace,
      reviewId: published.id,
      action: {
        kind: "add-line-comment",
        sectionId: "a",
        path: "core.ts",
        side: "new",
        startLine: 2,
        endLine: 2,
        body: "这里注释精简一下",
      },
    });
    const cmtId = addedComment.createdId ?? "";

    await handleAiReviewMarkSent({
      workspaceId: testWorkspace,
      reviewId: published.id,
      replyIds: [],
      commentIds: [cmtId],
    });

    const solvedComment = await updateAiReview({
      workspaceId: testWorkspace,
      sourceAgentId: "agent-main-1",
      sourceAgentTitle: "Main Coding Session",
      reviewId: published.id,
      commentReplies: [{ commentId: cmtId, body: "已精简注释。", resolve: true }],
    });

    expect(solvedComment.lineComments[0]?.resolved).toBe(true);
    expect(solvedComment.lineComments[0]?.replies?.[0]?.author).toBe("agent");

    // A follow-up AI reply on the now-resolved line comment also cancels resolved.
    const reopenedComment = await updateAiReview({
      workspaceId: testWorkspace,
      sourceAgentId: "agent-main-1",
      sourceAgentTitle: "Main Coding Session",
      reviewId: published.id,
      commentReplies: [{ commentId: cmtId, body: "顺便也调整了另一行注释。" }],
    });

    expect(reopenedComment.lineComments[0]?.resolved).toBe(false);
    expect(reopenedComment.lineComments[0]?.replies).toHaveLength(2);
  });
});

describe("buildReviewSystemInstruction", () => {
  it("keeps Code Review opt-in and does not inject global build/test verification delegation", () => {
    const instruction = buildReviewSystemInstruction();

    expect(instruction).toContain("code_review_publish");
    expect(instruction).toContain("Do NOT open or publish to the Code Review panel by default");
    expect(instruction).toContain("do NOT invoke Code Review tools or trigger Code Review verification flows");
    expect(instruction).not.toContain("Configured subagent AI for build/test tasks");
  });
});

describe("absorbed search, full-file context, and patch hunk parsing fixes", () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const dir of tempRoots.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not split a unified patch on removed lines starting with '--- ' inside a hunk", () => {
    const patch = [
      "diff --git a/doc.md b/doc.md",
      "--- a/doc.md",
      "+++ b/doc.md",
      "@@ -1,3 +1,2 @@",
      " title",
      "---- ",
      " body",
    ].join("\n");

    const files = parseRawUnifiedPatch(patch);

    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe("doc.md");
    expect(files[0]?.diff.removed).toBe(1);
    expect(files[0]?.diff.hunks[0]?.lines).toHaveLength(3);
  });

  it("searches added and removed lines across local git and patch sections with paging and literal matching", async () => {
    const root = mkdtempSync(join(tmpdir(), "paseo-search-"));

    tempRoots.push(root);
    const repo = join(root, "repo");

    initRepo(repo);
    writeFileSync(join(repo, "app.ts"), "const keep = 'needle.regex';\nconst oldVal = 'foo(bar)';\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
    writeFileSync(join(repo, "app.ts"), "const keep = 'needle.regex';\nconst newVal = 'FOO(BAR)';\n");
    const manyLines = Array.from({ length: 55 }, (_, i) => `+export const item${String(i)} = 'batchToken';`).join("\n");
    const patch = [
      "diff --git a/gen.ts b/gen.ts",
      "--- /dev/null",
      "+++ b/gen.ts",
      "@@ -0,0 +1,55 @@",
      manyLines,
    ].join("\n");

    // Regex metacharacters match literally and context lines are skipped.
    const literalRes = await searchAiReview({
      workspaceDirectory: root,
      sections: [
        { section: { id: "git-sec", label: "Git", directory: "repo", source: { kind: "working" } } },
        { section: { id: "missing-sec", label: "Missing", directory: "nope", source: { kind: "working" } } },
      ],
      query: "foo(bar)",
      offset: 0,
    });

    expect(literalRes.lineCount).toBe(2);
    expect(literalRes.fileCount).toBe(1);
    expect(literalRes.unavailableSections).toEqual(["missing-sec"]);
    expect(literalRes.hits.map((h) => `${h.side}:${String(h.line)}:${h.match}`)).toEqual([
      "old:2:foo(bar)",
      "new:2:FOO(BAR)",
    ]);

    const contextOnly = await searchAiReview({
      workspaceDirectory: root,
      sections: [
        { section: { id: "git-sec", label: "Git", directory: "repo", source: { kind: "working" } } },
      ],
      query: "needle.regex",
      offset: 0,
    });

    expect(contextOnly.lineCount).toBe(0);

    const page1 = await searchAiReview({
      workspaceDirectory: root,
      sections: [{ section: { id: "p", label: "Patch", directory: ".", source: { kind: "patch", patch } } }],
      query: "batchToken",
      offset: 0,
    });
    const page2 = await searchAiReview({
      workspaceDirectory: root,
      sections: [{ section: { id: "p", label: "Patch", directory: ".", source: { kind: "patch", patch } } }],
      query: "batchToken",
      offset: 50,
    });

    expect(page1.lineCount).toBe(55);
    expect(page1.hits).toHaveLength(50);
    expect(page2.hits).toHaveLength(5);
    expect(page2.hits[0]?.line).toBe(51);
  });

  it("reads full-file context for git working/commit/deleted files, subdir untracked files, and patch fileContents with safety checks", async () => {
    const root = mkdtempSync(join(tmpdir(), "paseo-file-lines-"));

    tempRoots.push(root);
    const repo = join(root, "repo");
    const sub = join(repo, "sub");

    initRepo(repo);
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(repo, "a.ts"), "l1\nl2\nl3\nl4\nl5\n");
    writeFileSync(join(repo, "gone.ts"), "old1\nold2\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });

    writeFileSync(join(repo, "a.ts"), "l1\nl2\nchanged\nl4\nl5\n");
    rmSync(join(repo, "gone.ts"));
    writeFileSync(join(sub, "untracked.txt"), "u1\nu2\n");

    const section = { id: "r", label: "Repo", directory: "repo", source: { kind: "working" as const } };
    const diffRes = await readAiReviewSectionDiff({ workspaceDirectory: root, section });
    const fileA = diffRes.files.find((f) => f.path === "a.ts");
    const versionA = fileA && !("error" in fileA) ? fileA.version : undefined;

    const readA = await readAiReviewFileLines({
      workspaceDirectory: root,
      section,
      path: "a.ts",
      version: versionA,
      startLine: 1,
      limit: 5,
    });

    expect(readA.status).toBe("read");
    if (readA.status === "read") {
      expect(readA.side).toBe("new");
      expect(readA.totalLines).toBe(5);
      expect(readA.lines.map((l) => l.text)).toEqual(["l1", "l2", "changed", "l4", "l5"]);
    }

    const mismatch = await readAiReviewFileLines({
      workspaceDirectory: root,
      section,
      path: "a.ts",
      version: "stale-version",
      startLine: 1,
      limit: 2,
    });

    expect(mismatch.status).toBe("unavailable");

    const deleted = await readAiReviewFileLines({
      workspaceDirectory: root,
      section,
      path: "gone.ts",
      startLine: 1,
      limit: 5,
    });

    expect(deleted.status).toBe("read");
    if (deleted.status === "read") {
      expect(deleted.side).toBe("old");
      expect(deleted.lines.map((l) => l.text)).toEqual(["old1", "old2"]);
    }

    const untrackedInSub = await readAiReviewFileLines({
      workspaceDirectory: root,
      section: { id: "sub", label: "Sub", directory: "repo/sub", source: { kind: "working" } },
      path: "untracked.txt",
      startLine: 1,
      limit: 5,
    });

    expect(untrackedInSub.status).toBe("read");
    if (untrackedInSub.status === "read") {
      expect(untrackedInSub.lines.map((l) => l.text)).toEqual(["u1", "u2"]);
    }

    const modifiedPatch = [
      "diff --git a/p.txt b/p.txt",
      "--- a/p.txt",
      "+++ b/p.txt",
      "@@ -2,1 +2,1 @@",
      "-b",
      "+B",
    ].join("\n");
    const patchNoContents = await readAiReviewFileLines({
      workspaceDirectory: root,
      section: { id: "p", label: "Patch", directory: ".", source: { kind: "patch", patch: modifiedPatch } },
      path: "p.txt",
      startLine: 1,
      limit: 3,
    });

    expect(patchNoContents.status).toBe("unavailable");

    const patchWithContents = await readAiReviewFileLines({
      workspaceDirectory: root,
      section: {
        id: "p",
        label: "Patch",
        directory: ".",
        source: {
          kind: "patch",
          patch: modifiedPatch,
          fileContents: [{ path: "p.txt", text: "a\nB\nc\n" }],
        },
      },
      path: "p.txt",
      startLine: 1,
      limit: 3,
    });

    expect(patchWithContents.status).toBe("read");
    if (patchWithContents.status === "read") {
      expect(patchWithContents.lines.map((l) => l.text)).toEqual(["a", "B", "c"]);
    }

    const addedPatch = [
      "diff --git a/new.txt b/new.txt",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1,2 @@",
      "+x",
      "+y",
    ].join("\n");
    const addedRead = await readAiReviewFileLines({
      workspaceDirectory: root,
      section: { id: "pa", label: "Added", directory: ".", source: { kind: "patch", patch: addedPatch } },
      path: "new.txt",
      startLine: 1,
      limit: 5,
    });

    expect(addedRead.status).toBe("read");
    if (addedRead.status === "read") {
      expect(addedRead.lines.map((l) => l.text)).toEqual(["x", "y"]);
    }
  });
});
