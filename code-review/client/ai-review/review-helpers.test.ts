import { describe, expect, it } from "vitest";

import type { AiReviewDocument, ReviewAnnotation } from "../../shared/ai-review";
import {
  detectReviewUpdates,
  draftItemsOf,
  formatReviewFeedbackPrompt,
  matchAnnotationsToHunks,
  parseReviewAssistantMessage,
  parseReviewFeedbackMessage,
  sectionGuideItemsOf,
  shouldSendOnKey,
  splitThreadReplies,
  summarizeReviewToolCall,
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
      updatedGlobal: false,
    });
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
    expect(shouldSendOnKey({ ...base, shiftKey: true }, "send")).toBe(false);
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
