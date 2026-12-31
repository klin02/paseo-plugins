import { describe, expect, it } from "vitest";

import type { AiReviewDocument, ReviewAnnotation } from "../../shared/ai-review";
import {
  buildVerificationFeedbackHint,
  busySendBehaviorOf,
  defaultDiffModeOf,
  defaultExplanationPlacementOf,
  ignoreWhitespaceOf,
  verificationDelegationOf,
} from "../../shared/settings";
import { contextGaps } from "../lines";
import {
  buildGitHubFileTree,
  commitGraphRows,
  compareGitHubDiffPath,
  detectReviewUpdates,
  diffstatBlocksOf,
  draftItemsOf,
  formatBranchRangeLabel,
  formatReviewFeedbackPrompt,
  gitTargetsFromReview,
  isAnnotationAwaitingReply,
  isGlobalAwaitingReply,
  isLineCommentAwaitingReply,
  isReviewQueueMessageFor,
  matchAnnotationsToHunks,
  parseManualGitTargetInput,
  parseReviewAssistantMessage,
  parseReviewFeedbackMessage,
  sectionGuideItemsOf,
  sectionSourceCacheKey,
  shortSectionTabLabel,
  shouldSendOnKey,
  sourceBadgeLabel,
  splitThreadReplies,
  summarizeReviewToolCall,
  unansweredSentFeedbackOf,
} from "./review-helpers";

function sampleAnnotation(overrides: Partial<ReviewAnnotation>): ReviewAnnotation {
  return {
    id: "ann-1",
    sectionId: "sec-a",
    path: "src/app.ts",
    side: "new",
    startLine: 12,
    endLine: 14,
    title: "改用批量刷新",
    body: "减少锁竞争并降低尾延迟。",
    category: "design",
    order: 1,
    resolved: false,
    createdAt: 100,
    updatedAt: 100,
    replies: [],
    ...overrides,
  };
}

describe("matchAnnotationsToHunks", () => {
  it("groups file-level, in-hunk, and out-of-hunk annotations without dropping any", () => {
    const hunks = [
      {
        oldStart: 10,
        newStart: 10,
        lines: [
          { kind: "context" as const, text: "a", newline: true, runs: [] },
          { kind: "removed" as const, text: "b", newline: true, runs: [] },
          { kind: "added" as const, text: "b2", newline: true, runs: [] },
          { kind: "added" as const, text: "c", newline: true, runs: [] },
          { kind: "context" as const, text: "d", newline: true, runs: [] },
        ],
      },
    ];

    const fileOverview = sampleAnnotation({
      id: "ann-file",
      startLine: undefined,
      endLine: undefined,
      title: "文件总览",
    });
    const inHunk = sampleAnnotation({ id: "ann-hunk", startLine: 11, endLine: 12 });
    const outside = sampleAnnotation({ id: "ann-out", startLine: 99, endLine: 100 });

    const layout = matchAnnotationsToHunks([fileOverview, inHunk, outside], [], hunks);

    expect(layout.fileLevel.map((a) => a.id)).toEqual(["ann-file"]);
    expect(layout.byHunk.get(0)?.annotations.map((a) => a.id)).toEqual(["ann-hunk"]);
    expect(layout.unmatchedAnnotations.map((a) => a.id)).toEqual(["ann-out"]);
  });
});

describe("formatReviewFeedbackPrompt", () => {
  it("formats grouped multi-subdirectory feedback referencing original explanations", () => {
    const review: AiReviewDocument = {
      id: "rev-1",
      workspaceId: "wks-1",
      sourceAgentId: "agent-1",
      sourceAgentTitle: "Main",
      title: "多目录联调修改",
      summary: "总结",
      sections: [
        { id: "sec-a", label: "XiangShan", directory: "XiangShan", source: { kind: "working" } },
        { id: "sec-b", label: "difftest", directory: "difftest", source: { kind: "working" } },
      ],
      annotations: [
        sampleAnnotation({
          replies: [
            {
              id: "rep-1",
              author: "user",
              body: "请补充一下满队列时的反压处理。",
              createdAt: 200,
              status: "draft",
            },
          ],
        }),
      ],
      lineComments: [
        {
          id: "cmt-1",
          sectionId: "sec-b",
          path: "csrc/dpi.cpp",
          side: "new",
          startLine: 40,
          endLine: 40,
          body: "这里忘释放 buffer 了。",
          createdAt: 250,
          status: "draft",
        },
      ],
      generalReplies: [],
      createdAt: 100,
      updatedAt: 250,
    };

    const drafts = draftItemsOf(review);

    expect(drafts).toHaveLength(2);

    const prompt = formatReviewFeedbackPrompt(review, drafts, "整体方向 OK，顺便补下单测。");

    expect(prompt).toContain("### 全局意见");
    expect(prompt).toContain("整体方向 OK，顺便补下单测。");
    expect(prompt).toContain("### XiangShan (`XiangShan`)");
    expect(prompt).toContain("### difftest (`difftest`)");
    expect(prompt).toContain("annotationId: `ann-1`");
    expect(prompt).toContain("请补充一下满队列时的反压处理。");
    expect(prompt).toContain("这里忘释放 buffer 了。");
    expect(prompt).toContain("code_review_update");
    expect(prompt).toContain("globalReply");

    const globalOnly = formatReviewFeedbackPrompt(review, [], "先只发一条全局意见。");

    expect(globalOnly).toContain("### 全局意见");
    expect(globalOnly).toContain("先只发一条全局意见。");
  });
});

describe("sectionGuideItemsOf", () => {
  it("orders AI annotations by walkthrough order and appends user line comments", () => {
    const a2 = sampleAnnotation({ id: "ann-2", order: 2, title: "第二步", startLine: 50 });
    const a1 = sampleAnnotation({ id: "ann-1", order: 1, title: "第一步", startLine: 10 });
    const cmt = {
      id: "cmt-1",
      sectionId: "sec-a",
      path: "src/app.ts",
      side: "new" as const,
      startLine: 20,
      endLine: 20,
      body: "补充检查边界条件",
      createdAt: 300,
      status: "draft" as const,
    };

    const items = sectionGuideItemsOf([a2, a1], [cmt]);

    expect(items.map((item) => item.key)).toEqual(["ann:ann-1", "ann:ann-2", "cmt:cmt-1"]);
    expect(items[2]?.hasDraft).toBe(true);
  });
});

describe("detectReviewUpdates", () => {
  it("flags new AI replies, revised explanations, and new global replies while ignoring user drafts", () => {
    const base: AiReviewDocument = {
      id: "rev-1",
      workspaceId: "wks-1",
      sourceAgentId: "agent-1",
      sourceAgentTitle: "Main",
      title: "T",
      summary: "old summary",
      sections: [{ id: "sec-a", label: "A", directory: "a", source: { kind: "working" } }],
      annotations: [sampleAnnotation({ id: "ann-1" }), sampleAnnotation({ id: "ann-2" })],
      lineComments: [],
      generalReplies: [],
      createdAt: 1,
      updatedAt: 1,
    };

    const next: AiReviewDocument = {
      ...base,
      annotations: [
        sampleAnnotation({
          id: "ann-1",
          replies: [
            { id: "rep-agent", author: "agent", body: "已修改", createdAt: 10, status: "sent" },
          ],
        }),
        sampleAnnotation({
          id: "ann-2",
          replies: [
            { id: "rep-user", author: "user", body: "用户草稿", createdAt: 11, status: "draft" },
          ],
        }),
      ],
      generalReplies: [
        { id: "rep-g", author: "agent", body: "全局已同步", createdAt: 12, status: "sent" },
      ],
    };

    const updates = detectReviewUpdates(base, next);

    expect(updates.updatedAnnotationIds).toEqual(["ann-1"]);
    expect(updates.newAgentReplyAnnotationIds).toEqual(["ann-1"]);
    expect(updates.updatedGlobal).toBe(true);

    // Toggling resolved on an annotation is a local user action and must not mark unread AI updates.
    const resolvedOnly: AiReviewDocument = {
      ...base,
      annotations: [
        sampleAnnotation({ id: "ann-1", resolved: true }),
        sampleAnnotation({ id: "ann-2" }),
      ],
    };

    expect(detectReviewUpdates(base, resolvedOnly)).toEqual({
      updatedAnnotationIds: [],
      newAgentReplyAnnotationIds: [],
      updatedCommentIds: [],
      newAgentReplyCommentIds: [],
      updatedGlobal: false,
    });

    // AI reply on a standalone line comment is also detected.
    const withCommentBase: AiReviewDocument = {
      ...base,
      lineComments: [
        {
          id: "cmt-1",
          sectionId: "sec-a",
          path: "src/app.ts",
          side: "new",
          startLine: 15,
          endLine: 15,
          body: "这里注释精简一下",
          createdAt: 5,
          status: "sent",
        },
      ],
    };
    const withCommentReply: AiReviewDocument = {
      ...withCommentBase,
      lineComments: [
        {
          ...withCommentBase.lineComments[0]!,
          resolved: true,
          replies: [
            { id: "rep-c1", author: "agent", body: "已精简", createdAt: 20, status: "sent" },
          ],
        },
      ],
    };
    const cmtUpdates = detectReviewUpdates(withCommentBase, withCommentReply);

    expect(cmtUpdates.updatedCommentIds).toEqual(["cmt-1"]);
    expect(cmtUpdates.newAgentReplyCommentIds).toEqual(["cmt-1"]);
  });
});

describe("splitThreadReplies", () => {
  it("folds earlier multi-round exchanges and keeps the latest AI reply visible", () => {
    const replies = [
      { id: "u1", author: "user" as const, body: "q1", createdAt: 1, status: "sent" as const },
      { id: "a1", author: "agent" as const, body: "r1", createdAt: 2, status: "sent" as const },
      { id: "u2", author: "user" as const, body: "q2", createdAt: 3, status: "sent" as const },
      { id: "a2", author: "agent" as const, body: "r2", createdAt: 4, status: "sent" as const },
    ];

    const split = splitThreadReplies(replies);

    expect(split.earlier.map((r) => r.id)).toEqual(["u1", "a1", "u2"]);
    expect(split.visible.map((r) => r.id)).toEqual(["a2"]);

    const pendingFollowUp = splitThreadReplies([
      ...replies,
      { id: "u3", author: "user" as const, body: "q3", createdAt: 5, status: "sent" as const },
    ]);

    expect(pendingFollowUp.earlier.map((r) => r.id)).toEqual(["u1", "a1", "u2"]);
    expect(pendingFollowUp.visible.map((r) => r.id)).toEqual(["a2", "u3"]);
  });
});

describe("shouldSendOnKey", () => {
  const base = {
    key: "Enter",
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
  };

  it("sends on Enter and inserts newline on Shift+Enter in default send mode", () => {
    expect(shouldSendOnKey(base, "send")).toBe(true);
    expect(shouldSendOnKey({ ...base, ctrlKey: true }, "send")).toBe(true);
    expect(shouldSendOnKey({ ...base, metaKey: true }, "send")).toBe(true);
    expect(shouldSendOnKey({ ...base, shiftKey: true }, "send")).toBe(false);
    expect(shouldSendOnKey({ ...base, altKey: true }, "send")).toBe(false);
    expect(shouldSendOnKey({ ...base, isComposing: true }, "send")).toBe(false);
    expect(shouldSendOnKey({ ...base, keyCode: 229 }, "send")).toBe(false);
  });

  it("inserts newline on Enter and sends on Ctrl/Cmd+Enter in newline mode", () => {
    expect(shouldSendOnKey(base, "newline")).toBe(false);
    expect(shouldSendOnKey({ ...base, shiftKey: true }, "newline")).toBe(false);
    expect(shouldSendOnKey({ ...base, ctrlKey: true }, "newline")).toBe(true);
    expect(shouldSendOnKey({ ...base, metaKey: true }, "newline")).toBe(true);
    expect(shouldSendOnKey({ ...base, ctrlKey: true, shiftKey: true }, "newline")).toBe(false);
  });
});

describe("timeline folding parsers", () => {
  it("recognizes new and legacy Code Review feedback messages and ignores normal user prompts", () => {
    const modern = parseReviewFeedbackMessage(
      "[Code Review] 「多目录修改」（全局意见 + 1 条局部意见，reviewId: `rev-1`）\n\n### 全局意见\n整体 OK\n\n### XiangShan (`XiangShan`)\n1. **`src/app.ts` (L10)** — 回复「缓存」\n   意见：补一下释放逻辑",
    );

    expect(modern?.title).toBe("多目录修改");
    expect(modern?.summary).toBe("全局意见 + 1 条意见");
    expect(modern?.preview).toBe("补一下释放逻辑");

    const legacy = parseReviewFeedbackMessage(
      "针对你在 Code Review 面板中发布的「旧评审」（reviewId: `rev-0`），我有以下回复 / 修改意见：\n\n### 全局意见\n先合并吧",
    );

    expect(legacy?.title).toBe("旧评审");
    expect(legacy?.summary).toBe("全局意见");
    expect(legacy?.preview).toBe("先合并吧");

    expect(parseReviewFeedbackMessage("请帮我看看这个报错怎么修")).toBeNull();
  });

  it("summarizes code_review_* tool calls and ignores unrelated tools", () => {
    const pub = summarizeReviewToolCall({
      name: "mcp_paseo_code_review_publish",
      status: "completed",
      detail: {
        type: "unknown",
        input: { title: "DMA 改造", sections: [{}, {}], annotations: [{}, {}, {}] },
        output: "Published local Code Review",
      },
    });

    expect(pub?.tool).toBe("publish");
    expect(pub?.label).toBe("已发布 Code Review");
    expect(pub?.summary).toBe("「DMA 改造」 · 2 个目录 · 3 条解释");

    const upd = summarizeReviewToolCall({
      name: "code_review_update",
      status: "completed",
      detail: {
        type: "unknown",
        input: { aiReplies: [{}], globalReply: "收到" },
        output: "Updated",
      },
    });

    expect(upd?.tool).toBe("update");
    expect(upd?.summary).toBe("1 条答复 · 1 条全局答复");

    const titledUpd = summarizeReviewToolCall({
      name: "Code review update",
      status: "completed",
      detail: { type: "unknown", input: { aiReplies: [{}] }, output: "Updated" },
    });

    expect(titledUpd?.tool).toBe("update");

    expect(
      summarizeReviewToolCall({ name: "run_command", status: "completed", detail: {} }),
    ).toBeNull();
  });

  it("folds [Code Review] prefixed assistant replies and leaves normal assistant replies untouched", () => {
    const folded = parseReviewAssistantMessage(
      "[Code Review] 已按 2 条意见修改反压逻辑并同步答复，详见 Code Review 面板。\n\n补充：单测已通过。",
      "complete",
    );

    expect(folded?.summary).toBe("已按 2 条意见修改反压逻辑并同步答复，详见 Code Review 面板。");
    expect(folded?.fullText).toContain("补充：单测已通过。");

    const boldPrefix = parseReviewAssistantMessage(
      "**[Code Review]** 已更新解释卡片。",
      "streaming",
    );

    expect(boldPrefix?.summary).toBe("已更新解释卡片。");
    expect(boldPrefix?.phase).toBe("streaming");

    expect(parseReviewAssistantMessage("好的，我来帮你修这个编译报错。", "complete")).toBeNull();
  });
});

describe("queue coalescing and unanswered feedback reminders", () => {
  const baseReview: AiReviewDocument = {
    id: "rev-merge",
    workspaceId: "wks-1",
    sourceAgentId: "agent-1",
    sourceAgentTitle: "Main",
    title: "三仓改造",
    summary: "总览",
    sections: [
      { id: "sec-a", label: "XiangShan", directory: "XiangShan", source: { kind: "working" } },
      { id: "sec-b", label: "difftest", directory: "difftest", source: { kind: "working" } },
    ],
    annotations: [
      sampleAnnotation({
        id: "ann-1",
        sectionId: "sec-a",
        path: "src/a.scala",
        title: "第一处",
        replies: [
          {
            id: "r1",
            author: "user",
            body: "这里能改成懒加载吗？",
            createdAt: 100,
            status: "sent",
          },
        ],
      }),
      sampleAnnotation({
        id: "ann-2",
        sectionId: "sec-a",
        path: "src/b.scala",
        title: "第二处",
        replies: [
          {
            id: "r2",
            author: "user",
            body: "补一下空指针判断。",
            createdAt: 200,
            status: "sent",
          },
        ],
      }),
      sampleAnnotation({
        id: "ann-answered",
        sectionId: "sec-a",
        path: "src/c.scala",
        title: "已回复",
        replies: [
          { id: "r3", author: "user", body: "旧问题", createdAt: 50, status: "sent" },
          { id: "r4", author: "agent", body: "已处理", createdAt: 60, status: "sent" },
        ],
      }),
      sampleAnnotation({
        id: "ann-resolved",
        sectionId: "sec-a",
        path: "src/d.scala",
        title: "已解决",
        resolved: true,
        replies: [{ id: "r5", author: "user", body: "不用管了", createdAt: 70, status: "sent" }],
      }),
      sampleAnnotation({
        id: "ann-3",
        sectionId: "sec-b",
        path: "csrc/x.cpp",
        title: "第三处",
        replies: [],
      }),
    ],
    lineComments: [],
    generalReplies: [
      { id: "g1", author: "user", body: "旧全局问题", createdAt: 10, status: "sent" },
      { id: "g2", author: "agent", body: "已答复", createdAt: 20, status: "sent" },
      { id: "g3", author: "user", body: "还有一个未答复的全局建议", createdAt: 150, status: "sent" },
    ],
    createdAt: 1,
    updatedAt: 200,
  };

  it("matches queued messages belonging to the same reviewId only", () => {
    const msg = formatReviewFeedbackPrompt(baseReview, [], "测试", {
      includeUnansweredReminder: false,
    });

    expect(isReviewQueueMessageFor(msg, "rev-merge")).toBe(true);
    expect(isReviewQueueMessageFor(msg, "rev-other")).toBe(false);
    expect(isReviewQueueMessageFor("普通消息 reviewId: `rev-merge`", "rev-merge")).toBe(false);
  });

  it("merges withdrawn queued messages with new feedback into one renumbered message", () => {
    const first = formatReviewFeedbackPrompt(
      baseReview,
      [
        {
          kind: "annotation-reply",
          id: "r1",
          sectionId: "sec-a",
          sectionLabel: "XiangShan",
          sectionDirectory: "XiangShan",
          path: "src/a.scala",
          side: "new",
          startLine: 10,
          endLine: 15,
          annotationId: "ann-1",
          annotationTitle: "第一处",
          body: "这里能改成懒加载吗？",
          createdAt: 100,
        },
      ],
      undefined,
      { includeUnansweredReminder: false },
    );

    const merged = formatReviewFeedbackPrompt(
      baseReview,
      [
        {
          kind: "annotation-reply",
          id: "r2",
          sectionId: "sec-a",
          sectionLabel: "XiangShan",
          sectionDirectory: "XiangShan",
          path: "src/b.scala",
          side: "new",
          startLine: 20,
          endLine: 25,
          annotationId: "ann-2",
          annotationTitle: "第二处",
          body: "补一下空指针判断。",
          createdAt: 200,
        },
        {
          kind: "annotation-reply",
          id: "r6",
          sectionId: "sec-b",
          sectionLabel: "difftest",
          sectionDirectory: "difftest",
          path: "csrc/x.cpp",
          side: "new",
          startLine: 30,
          endLine: 35,
          annotationId: "ann-3",
          annotationTitle: "第三处",
          body: "顺便检查下内存释放。",
          createdAt: 300,
        },
      ],
      undefined,
      {
        mergedQueuedTexts: [first],
        includeUnansweredReminder: true,
        delegationHint:
          buildVerificationFeedbackHint(
            verificationDelegationOf({ delegateVerificationTasks: true }),
          ) ?? undefined,
      },
    );

    expect(merged).toContain("3 条局部意见");
    expect(merged).toContain("1. **`src/a.scala` (L10–L15)**");
    expect(merged).toContain("2. **`src/b.scala` (L20–L25)**");
    expect(merged).toContain("### difftest (`difftest`)\n1. **`csrc/x.cpp` (L30–L35)**");
    // ann-1 and ann-2 are already merged in main body so they should NOT be duplicated in reminder,
    // while the unanswered global reply g3 SHOULD be reminded!
    expect(merged).toContain("此前已发送、尚未收到回复的意见");
    expect(merged).toContain("还有一个未答复的全局建议");
    expect(merged).not.toContain("- **[XiangShan] `src/a.scala`");
    expect(merged).not.toContain("已回复");
    expect(merged).not.toContain("不用管了");
    expect(merged).toContain("默认派给子代理（配置：与当前对话相同的 AI）");

    // Timeline parser still folds the merged message cleanly.
    const parsed = parseReviewFeedbackMessage(merged);

    expect(parsed?.title).toBe("三仓改造");
    expect(parsed?.summary).toBe("3 条意见");
  });

  it("finds unanswered sent feedback excluding resolved, answered, and already covered items", () => {
    const summary = unansweredSentFeedbackOf(baseReview, new Set(["ann-2"]), new Set());

    expect(summary.annotations.map((a) => a.annotationId)).toEqual(["ann-1"]);
    expect(summary.globalBodies).toEqual(["还有一个未答复的全局建议"]);
  });

  it("identifies annotations and global threads awaiting an AI reply", () => {
    expect(isAnnotationAwaitingReply(sampleAnnotation({}))).toBe(false);
    expect(
      isAnnotationAwaitingReply(
        sampleAnnotation({
          replies: [
            { id: "d1", author: "user", body: "还没发", createdAt: 1, status: "draft" },
          ],
        }),
      ),
    ).toBe(false);
    expect(
      isAnnotationAwaitingReply(
        sampleAnnotation({
          replies: [
            { id: "s1", author: "user", body: "已发等回复", createdAt: 2, status: "sent" },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      isAnnotationAwaitingReply(
        sampleAnnotation({
          replies: [
            { id: "s1", author: "user", body: "已发等回复", createdAt: 2, status: "sent" },
            { id: "d2", author: "user", body: "补充草稿", createdAt: 3, status: "draft" },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      isAnnotationAwaitingReply(
        sampleAnnotation({
          replies: [
            { id: "s1", author: "user", body: "问题", createdAt: 2, status: "sent" },
            { id: "a1", author: "agent", body: "已处理", createdAt: 3, status: "sent" },
          ],
        }),
      ),
    ).toBe(false);
    expect(
      isAnnotationAwaitingReply(
        sampleAnnotation({
          resolved: true,
          replies: [
            { id: "s1", author: "user", body: "已发", createdAt: 2, status: "sent" },
          ],
        }),
      ),
    ).toBe(false);

    expect(isGlobalAwaitingReply(baseReview)).toBe(true);
    expect(
      isGlobalAwaitingReply({
        ...baseReview,
        generalReplies: [
          ...baseReview.generalReplies,
          { id: "g4", author: "agent", body: "全局已回复", createdAt: 200, status: "sent" },
        ],
      }),
    ).toBe(false);

    expect(
      isLineCommentAwaitingReply({
        id: "cmt-1",
        sectionId: "sec-a",
        path: "a.scala",
        side: "new",
        startLine: 10,
        endLine: 10,
        body: "未发草稿",
        createdAt: 1,
        status: "draft",
      }),
    ).toBe(false);
    expect(
      isLineCommentAwaitingReply({
        id: "cmt-2",
        sectionId: "sec-a",
        path: "a.scala",
        side: "new",
        startLine: 10,
        endLine: 10,
        body: "已发等 AI 回复",
        createdAt: 1,
        status: "sent",
      }),
    ).toBe(true);
    expect(
      isLineCommentAwaitingReply({
        id: "cmt-3",
        sectionId: "sec-a",
        path: "a.scala",
        side: "new",
        startLine: 10,
        endLine: 10,
        body: "AI 已解决",
        createdAt: 1,
        status: "sent",
        resolved: true,
        replies: [{ id: "r1", author: "agent", body: "已处理", createdAt: 2, status: "sent" }],
      }),
    ).toBe(false);

    expect(
      shortSectionTabLabel({
        id: "u",
        label: "Utility#170 — VerificationLayers API & 工具类分层隔离",
        directory: "XiangShan/utility",
        source: { kind: "working" },
      }),
    ).toBe("Utility#170");
    expect(
      shortSectionTabLabel({
        id: "d",
        label: "my-repo",
        directory: "my-repo",
        source: { kind: "working" },
      }),
    ).toBe("my-repo");
    expect(
      shortSectionTabLabel({
        id: "dt",
        label: "OpenXiangShan/difftest#1081 (OPEN) — 单 SOC_GATED_CLK 复用",
        directory: "jobs/20261216-pr-cleanup/difftest-50m",
        source: { kind: "working" },
      }),
    ).toBe("difftest#1081");

    expect(
      formatBranchRangeLabel(
        "da4612734aa12bef10789ca8e1ad085e24c3fd91",
        "feat-sim-verification-layers",
        "feat-sim-verification-layers",
      ),
    ).toBe("feat-sim-verification-layers");
    expect(
      formatBranchRangeLabel("origin/master", "feat-sim-verification-layers"),
    ).toBe("origin/master..feat-sim-verification-layers");
    expect(
      sourceBadgeLabel({
        kind: "range",
        from: "da4612734aa12bef10789ca8e1ad085e24c3fd91",
        to: "WORKTREE",
      }),
    ).toBe("分支改动");
  });

  it("builds panel-only verification subagent hints for disabled, same, profile, provider, and custom", () => {
    const def = verificationDelegationOf({});

    expect(def).toEqual({ enabled: false, target: "same", custom: "" });
    expect(buildVerificationFeedbackHint(def)).toBeNull();

    const same = verificationDelegationOf({ delegateVerificationTasks: true });

    expect(buildVerificationFeedbackHint(same)).toContain("与当前对话相同的 AI");

    const prof = verificationDelegationOf({
      delegateVerificationTasks: true,
      verificationSubagent: "profile:dsh-worker",
    });

    expect(buildVerificationFeedbackHint(prof)).toContain("Profile「dsh-worker」");
    expect(buildVerificationFeedbackHint(prof)).toContain("list_profiles");
    expect(buildVerificationFeedbackHint(prof)).toContain("create_agent");

    const prov = verificationDelegationOf({
      delegateVerificationTasks: true,
      verificationSubagent: "provider:codex",
    });

    expect(buildVerificationFeedbackHint(prov)).toContain("配置：codex");
    expect(buildVerificationFeedbackHint(prov)).toContain("inspect_provider");

    const custom = verificationDelegationOf({
      delegateVerificationTasks: true,
      verificationSubagent: "custom",
      verificationSubagentCustom: "codex/gpt-6.3-astra",
    });

    expect(buildVerificationFeedbackHint(custom)).toContain("codex/gpt-6.3-astra");
    expect(buildVerificationFeedbackHint(custom)).toContain("create_agent");

    const off = verificationDelegationOf({
      delegateVerificationTasks: false,
      verificationSubagent: "profile:dsh-worker",
    });

    expect(buildVerificationFeedbackHint(off)).toBeNull();

    expect(busySendBehaviorOf({})).toBe("steer");
    expect(busySendBehaviorOf({ busySendBehavior: "queue" })).toBe("queue");
    expect(busySendBehaviorOf({ busySendBehavior: "interrupt" })).toBe("interrupt");

    expect(defaultDiffModeOf({})).toBe("inline");
    expect(defaultDiffModeOf({ defaultDiffMode: "auto" })).toBe("auto");
    expect(defaultDiffModeOf({ defaultDiffMode: "split" })).toBe("split");
    expect(defaultExplanationPlacementOf({})).toBe("inline");
    expect(defaultExplanationPlacementOf({ defaultExplanationPlacement: "beside" })).toBe("beside");
  });

  it("derives Local Git targets from review sections and parses manual worktree/ref inputs", () => {
    const targets = gitTargetsFromReview({
      ...baseReview,
      sections: [
        {
          id: "u",
          label: "Utility",
          directory: "XiangShan/utility",
          source: { kind: "range", from: "origin/master", to: "feat/vl" },
          git: { worktree: "worktrees/wt-1/XiangShan/utility" },
        },
        {
          id: "x",
          label: "XiangShan",
          directory: "XiangShan",
          source: { kind: "working" },
          git: { worktree: "/dev/shm/ship", branch: "feat/vl", baseBranch: "master" },
        },
      ],
    });

    expect(targets).toEqual([
      {
        label: "Utility",
        directory: "XiangShan/utility",
        worktree: "worktrees/wt-1/XiangShan/utility",
        branch: "feat/vl",
        baseBranch: "origin/master",
        fromAi: true,
      },
      {
        label: "XiangShan",
        directory: "XiangShan",
        worktree: "/dev/shm/ship",
        branch: "feat/vl",
        baseBranch: "master",
        fromAi: true,
      },
    ]);

    expect(parseManualGitTargetInput("worktrees/a/XiangShan")).toEqual({
      directory: "worktrees/a/XiangShan",
      worktree: "worktrees/a/XiangShan",
    });
    expect(
      parseManualGitTargetInput("worktrees/a/XiangShan @ origin/master..feat/vl"),
    ).toEqual({
      directory: "worktrees/a/XiangShan",
      worktree: "worktrees/a/XiangShan",
      branch: "feat/vl",
      baseBranch: "origin/master",
    });
    expect(parseManualGitTargetInput("XiangShan/utility @ feat/vl")).toEqual({
      directory: "XiangShan/utility",
      worktree: "XiangShan/utility",
      branch: "feat/vl",
    });
    expect(parseManualGitTargetInput("   ")).toBeNull();
  });
});

describe("GitHub ?w=1 defaults, file tree, path ordering, and diffstat blocks", () => {
  it("defaults ignoreWhitespace to true while respecting explicit false", () => {
    expect(ignoreWhitespaceOf({})).toBe(true);
    expect(ignoreWhitespaceOf({ ignoreWhitespace: false })).toBe(false);
    expect(ignoreWhitespaceOf({ ignoreWhitespace: true })).toBe(true);
  });

  it("sorts main diff paths in strict GitHub ASCII order", () => {
    const paths = ["src/b.ts", "Makefile", "src/A.ts", "README.md", "src/a.ts"];

    expect(paths.toSorted(compareGitHubDiffPath)).toEqual([
      "Makefile",
      "README.md",
      "src/A.ts",
      "src/a.ts",
      "src/b.ts",
    ]);
  });

  it("builds a compacted GitHub-style directory tree with folders before files", () => {
    const files = [
      { path: "Makefile" },
      { path: "src/main/scala/utility/VerificationLayers.scala" },
      { path: "src/main/scala/utility/TLUtils/TLLogger.scala" },
      { path: "src/main/scala/utility/ChiselDB.scala" },
      { path: "README.md" },
    ];
    const tree = buildGitHubFileTree(files);

    // Root directory comes before root files, and single-child dirs compact into one label.
    expect(tree.map((n) => `${n.kind}:${n.name}`)).toEqual([
      "dir:src/main/scala/utility",
      "file:Makefile",
      "file:README.md",
    ]);

    const utilityDir = tree[0];

    expect(utilityDir?.kind).toBe("dir");

    if (utilityDir?.kind === "dir") {
      expect(utilityDir.fileCount).toBe(3);
      expect(utilityDir.children.map((c) => `${c.kind}:${c.name}`)).toEqual([
        "dir:TLUtils",
        "file:ChiselDB.scala",
        "file:VerificationLayers.scala",
      ]);
    }
  });

  it("computes GitHub 5-block diffstat bars accurately", () => {
    expect(diffstatBlocksOf(0, 0)).toEqual([
      "neutral",
      "neutral",
      "neutral",
      "neutral",
      "neutral",
    ]);
    expect(diffstatBlocksOf(2, 1)).toEqual(["added", "added", "removed", "neutral", "neutral"]);
    expect(diffstatBlocksOf(10, 0)).toEqual(["added", "added", "added", "added", "added"]);
    expect(diffstatBlocksOf(0, 8)).toEqual(["removed", "removed", "removed", "removed", "removed"]);
    // Mixed large change always reserves at least 1 block for each non-zero side.
    expect(diffstatBlocksOf(99, 1)).toEqual(["added", "added", "added", "added", "removed"]);
    expect(diffstatBlocksOf(33, 29)).toEqual(["added", "added", "added", "removed", "removed"]);
  });
});

describe("absorbed helpers: sectionSourceCacheKey, commitGraphRows, contextGaps", () => {
  it("builds stable cache keys for patch sources including fileContents length", () => {
    const k1 = sectionSourceCacheKey({ kind: "patch", patch: "diff --git a/x b/x" });
    const k2 = sectionSourceCacheKey({
      kind: "patch",
      patch: "diff --git a/x b/x",
      fileContents: [{ path: "x", text: "hello" }],
    });

    expect(k1).not.toBe(k2);
    expect(sectionSourceCacheKey({ kind: "range", from: "main", to: "HEAD" })).toBe(
      "range:main..HEAD",
    );
  });

  it("computes commit graph lanes newest-first and ignores parents outside the loaded window", () => {
    const rows = commitGraphRows([
      { hash: "c1", short: "c1", subject: "base", author: "a", authoredAt: 1, parents: ["outside"] },
      { hash: "c2", short: "c2", subject: "side", author: "a", authoredAt: 2, parents: ["c1"] },
      { hash: "c3", short: "c3", subject: "main", author: "a", authoredAt: 3, parents: ["c1"] },
      { hash: "c4", short: "c4", subject: "merge", author: "a", authoredAt: 4, parents: ["c3", "c2"] },
    ]);

    expect(rows.map((r) => r.commit.hash)).toEqual(["c4", "c3", "c2", "c1"]);
    expect(rows[0]?.lane).toBe(0);
    expect(rows[0]?.parents).toEqual([0, 1]);
    expect(rows[3]?.parents).toEqual([]);
  });

  it("computes context gaps between hunks and tracks old-side offset when whitespace is exact", () => {
    const hunks = [
      {
        oldStart: 5,
        newStart: 5,
        lines: [
          { kind: "context" as const, text: "a", newline: true, runs: [] },
          { kind: "added" as const, text: "b", newline: true, runs: [] },
        ],
      },
      {
        oldStart: 10,
        newStart: 11,
        lines: [{ kind: "context" as const, text: "z", newline: true, runs: [] }],
      },
    ];

    const gaps = contextGaps(hunks, 15, true);

    expect(gaps).toHaveLength(3);
    expect(gaps[0]).toEqual({
      start: 1,
      end: 4,
      oldStart: 1,
      hasPreviousHunk: false,
      hasNextHunk: true,
    });
    expect(gaps[1]).toEqual({
      start: 7,
      end: 10,
      oldStart: 6,
      hasPreviousHunk: true,
      hasNextHunk: true,
    });
    expect(gaps[2]).toEqual({
      start: 12,
      end: 15,
      oldStart: 11,
      hasPreviousHunk: true,
      hasNextHunk: false,
    });

    expect(contextGaps(hunks, 15, false)[1]?.oldStart).toBeUndefined();
  });
});
