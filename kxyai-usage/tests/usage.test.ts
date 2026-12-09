import assert from "node:assert/strict";
import test from "node:test";
import { fetchUsage, keyFromDshCredentials, modelCostRanges, subscriptionReport } from "../server/usage.ts";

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

test("sorts model fees by actual cost and keeps quotas when model stats are absent or malformed", async () => {
  const quota = {
    isValid: true,
    unit: "USD",
    subscription: { daily_limit_usd: 100, daily_usage_usd: 15 },
  };
  const read = (extra: object) => fetchUsage("test-key", async () => Response.json({ ...quota, ...extra }));
  const report = await read({ model_stats: [
    { model: "flash", cost: 40, actual_cost: 0.002 },
    { model: "sol", cost: 20, actual_cost: 10 },
  ] });
  assert.equal(report.status, "available");
  assert.deepEqual(report.modelCosts, [{ model: "sol", cost: 10 }, { model: "flash", cost: 0.002 }]);

  for (const extra of [{}, { model_stats: [{ model: "sol", actual_cost: "10" }] }]) {
    const report = await read(extra);
    assert.equal(report.status, "available");
    assert.equal(report.modelCosts, undefined);
    assert.equal(report.balances?.[0].used, 15);
  }
});

test("uses Shanghai calendar boundaries for today's and this month's model costs", async () => {
  assert.deepEqual(modelCostRanges(new Date("2026-11-30T15:59:59Z")), {
    today: "2026-11-30", month: "2026-11-01",
  });
  const ranges = modelCostRanges(new Date("2026-11-30T16:00:00Z"));
  assert.deepEqual(ranges, { today: "2026-12-01", month: "2026-12-01" });
  await fetchUsage("test-key", async (url) => {
    assert.equal(url, "https://api.kxyai.top/v1/usage?start_date=2026-12-01");
    return new Response(null, { status: 401 });
  }, ranges.month);
});

test("reports today's actual cost independently of the subscription counter", async () => {
  const costs = { isValid: true, unit: "USD", usage: { today: { actual_cost: 431.85 } } };
  const read = (data: object) => fetchUsage("test-key", async () => Response.json(data));
  const report = await read({
    ...costs, subscription: { daily_limit_usd: 360, daily_usage_usd: 360.05 },
  });
  assert.equal(report.status, "available");
  assert.equal(report.todayActualCost, 431.85);
  assert.equal(report.balances?.[0].used, 360.05);
  assert.equal((await read(costs)).todayActualCost, 431.85);
  assert.equal((await read({ ...costs, isValid: false })).todayActualCost, undefined);
});
