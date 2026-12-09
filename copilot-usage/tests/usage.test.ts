import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quotaReport, fetchUsage } from "../server/usage.ts";

const sample = () => ({
  login: "example", copilot_plan: "individual", token_based_billing: true,
  quota_reset_date_utc: "2026-12-01T00:00:00Z",
  quota_snapshots: {
    premium_interactions: {
      entitlement: 1500, quota_remaining: 1404.5, remaining: 1404,
      credits_used: 95, percent_remaining: 93.6, token_based_billing: true,
      has_quota: true, unlimited: false, quota_reset_at: 0,
    },
    chat: { unlimited: true, entitlement: 0, remaining: 0 },
    completions: { unlimited: true, entitlement: 0, remaining: 0 },
  },
});

test("AI credits preserve fractional remaining and calculate used on the same basis", () => {
  const report = quotaReport(sample());
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.equal(report.windows.length, 1);
  assert.equal(report.windows[0].usedPct, 6.4);
  assert.deepEqual(report.balances?.[0], {
    id: "premium_interactions", label: "AI credits", unit: "credits",
    limit: 1500, remaining: 1404.5, used: 95.5, resetsAt: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(report.details?.find((d) => d.id === "chat")?.value, "Unlimited");
});

test("legacy premium requests retain their own unit", () => {
  const report = quotaReport({ token_based_billing: false, quota_snapshots: {
    premium_interactions: { entitlement: 300, remaining: 225 },
  } });
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.equal(report.balances?.[0].unit, "requests");
  assert.equal(report.balances?.[0].used, 75);
  assert.equal(report.windows[0].remainingPct, 75);
});

test("has_quota false does not discard a valid credits allowance", () => {
  const data = sample(); data.quota_snapshots.premium_interactions.has_quota = false;
  assert.equal(quotaReport(data).status, "available");
});

test("per-quota Unix reset overrides the account reset", () => {
  const data = sample();
  data.quota_snapshots.premium_interactions.quota_reset_at = 1796083200;
  const report = quotaReport(data);
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.equal(report.windows[0].resetsAt, "2026-12-01T00:00:00.000Z");
  data.quota_snapshots.premium_interactions.quota_reset_at = 1796169600;
  const next = quotaReport(data);
  assert.equal(next.status, "available");
  if (next.status === "available") assert.equal(next.windows[0].resetsAt, "2026-12-02T00:00:00.000Z");
});

test("percentage-only data remains usable without fabricated counts", () => {
  const report = quotaReport({ quota_snapshots: { premium_interactions: { percent_remaining: 42 } } });
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.equal(report.windows[0].usedPct, 58);
  assert.deepEqual(report.balances, []);
});

test("missing quota data is unavailable", () => {
  assert.equal(quotaReport({}).status, "unavailable");
});

test("unlimited-only quota stays available without a fabricated zero balance", () => {
  const report = quotaReport({ quota_snapshots: { chat: { unlimited: true, entitlement: 0 } } });
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.deepEqual(report.windows, []);
  assert.deepEqual(report.balances, []);
  assert.deepEqual(report.details, [{ id: "chat", label: "Chat", value: "Unlimited" }]);
});

test("non-finite, negative and non-numeric quota amounts are rejected", () => {
  for (const amount of [NaN, Infinity, -1, "1500"]) {
    assert.throws(() => quotaReport({ quota_snapshots: { premium_interactions: { entitlement: amount } } }));
  }
});

test("fetch handles rejected/failed responses and never includes credentials in reports", async () => {
  const dir = await mkdtemp(join(tmpdir(), "copilot-quota-test-"));
  const locator = join(dir, "hosts.yml");
  const token = "test_credential_for_fixture";
  try {
    await writeFile(locator, `github.com:\n  oauth_token: ${token}\n`, { mode: 0o600 });
    await assert.rejects(
      fetchUsage({ store: "file", locator: join(locator, "not-a-directory") }),
      (error: NodeJS.ErrnoException) => error.code === "ENOTDIR",
    );
    for (const status of [401, 403]) {
      const result = await fetchUsage({ store: "file", locator }, async () => new Response("", { status }));
      assert.deepEqual(result, { status: "unavailable", problem: { kind: "rejected", status } });
    }
    await assert.rejects(fetchUsage({ store: "file", locator }, async () => new Response("", { status: 500 })), /returned 500/);
    const result = await fetchUsage({ store: "file", locator }, async (_url, init) => {
      assert.equal(new Headers(init?.headers).get("Authorization"), `token ${token}`);
      return Response.json(sample());
    });
    assert.equal(result.status, "available");
    assert.equal(JSON.stringify(result).includes(token), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
