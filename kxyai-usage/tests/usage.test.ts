import assert from "node:assert/strict";
import test from "node:test";
import { fetchUsage, keyFromDshCredentials, subscriptionReport } from "../server/usage.ts";

test("reads only the SUB2API key from the DSH refs block", () => {
  assert.equal(keyFromDshCredentials("refs:\n  SUB2API_API_KEY: 'test-key'\n"), "test-key");
  assert.equal(keyFromDshCredentials("other:\n  SUB2API_API_KEY: wrong\n"), undefined);
  assert.equal(keyFromDshCredentials("refs:\n  SUB2API_API_KEY: \"bad key\"\n"), undefined);
});

test("reports actual spending against each subscription limit, even when over quota", () => {
  const report = subscriptionReport({
    isValid: true, unit: "USD", planName: "Test", remaining: 0,
    subscription: {
      daily_limit_usd: 100, daily_usage_usd: 125,
      weekly_limit_usd: 200, weekly_usage_usd: 150,
      monthly_limit_usd: 500, monthly_usage_usd: 250,
    },
  });
  assert.equal(report.status, "available");
  assert.deepEqual(report.windows.map(({ id, usedPct }) => [id, usedPct]), [
    ["daily", 100], ["weekly", 75], ["monthly", 50],
  ]);
  assert.deepEqual(report.balances, [
    { id: "daily", label: "Daily", used: 125, limit: 100, unit: "usd" },
    { id: "weekly", label: "Weekly", used: 150, limit: 200, unit: "usd" },
    { id: "monthly", label: "Monthly", used: 250, limit: 500, unit: "usd" },
  ]);
});

test("omits unset limits and rejects malformed or unrelated reports", () => {
  const report = subscriptionReport({
    isValid: true, unit: "USD", remaining: 100,
    subscription: { daily_limit_usd: null, weekly_limit_usd: 100, weekly_usage_usd: 0 },
  });
  assert.equal(report.status, "available");
  assert.deepEqual(report.windows.map(({ id }) => id), ["weekly"]);
  assert.equal(subscriptionReport({ isValid: true, unit: "USD", balance: 70 }).status, "unavailable");
  assert.equal(subscriptionReport({
    isValid: true, unit: "USD", subscription: { daily_usage_usd: "100" },
  }).status, "error");
});

test("sends the bearer only to the usage endpoint and reports rejected credentials", async () => {
  const report = await fetchUsage("test-key", async (url, init) => {
    assert.equal(url, "https://api.kxyai.top/v1/usage");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-key");
    assert.equal(init?.redirect, "error");
    return new Response(null, { status: 401 });
  });
  assert.deepEqual(report, { status: "unavailable", problem: { kind: "rejected", status: 401 } });
});
