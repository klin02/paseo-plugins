import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAccountReader } from "../server/account.ts";

test("account metrics renew the private session, use the configured key, and limit detail polling", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "kxyai-account-"));
  const file = join(directory, "session.json");
  const json = (data: unknown) => Response.json({ code: 0, data });
  let refreshes = 0;
  let concurrencyReads = 0;
  let usageReads = 0;
  let channelReads = 0;
  let errorReads = 0;
  let fundsReads = 0;
  let failFunds = false;
  let failDaily = false;
  let failMonthly = false;
  let failHistory = false;
  let afterClear = false;
  let failUsage = false;
  let emptyUsage = false;
  let now = 1_000_000;
  context.mock.method(Date, "now", () => now);
  const fetchAccount: typeof fetch = async (url, init) => {
    const request = new URL(String(url));
    assert.equal(request.origin, "https://kxyai.top");
    assert.equal(init?.redirect, "error");
    if (request.pathname === "/api/v1/auth/refresh") {
      refreshes++;
      assert.deepEqual(JSON.parse(String(init?.body)), { refresh_token: "old-refresh" });
      return json({ access_token: "new-access", refresh_token: "new-refresh" });
    }
    const bearer = new Headers(init?.headers).get("Authorization");
    if (bearer === "Bearer old-access") return new Response(null, { status: 401 });
    assert.equal(bearer, "Bearer new-access");
    switch (request.pathname) {
      case "/api/v1/usage/stats": {
        assert.deepEqual([...request.searchParams], [
          ["start_date", "2026-12-16"], ["end_date", "2026-12-16"], ["timezone", "Asia/Shanghai"],
        ]);
        return failDaily ? new Response(null, { status: 503 }) : json({ total_cost: 729, total_actual_cost: 0 });
      }
      case "/api/v1/usage/dashboard/models": {
        const start = request.searchParams.get("start_date");
        assert.ok(start === "2026-12-01" || start === "2026-12-16");
        assert.deepEqual([...request.searchParams], [
          ["start_date", start], ["end_date", "2026-12-16"], ["timezone", "Asia/Shanghai"],
        ]);
        if (start === "2026-12-01" && failMonthly) return new Response(null, { status: 503 });
        return json({ start_date: start, end_date: "2026-12-16", models: start === "2026-12-16" ? [] : [
          { model: "low", actual_cost: 12, cost: 280 }, { model: "high", actual_cost: 60, cost: 61 },
        ] });
      }
      case "/api/v1/auth/me":
        fundsReads++;
        return failFunds ? new Response(null, { status: 503 }) : json({
          balance: afterClear ? 950 : 2900, total_recharged: afterClear ? 4000 : 3000,
        });
      case "/api/v1/redeem/history": {
        const page = Number(request.searchParams.get("page"));
        if (page === 2 && failHistory) return new Response(null, { status: 503 });
        if (afterClear) {
          const items = page === 1 ? [
            { type: "admin_balance", value: -20, used_at: "2026-12-11T18:00:00+08:00", notes: "管理员扣减" },
            { type: "admin_balance", value: -2600, used_at: "2026-12-11T12:48:29+08:00",
              notes: "历史余额清理（北京时间 2026-12-11 00:00 前余额失效，保留当日已兑换且尚未消费的余额）" },
          ] : [
            { type: "balance", value: 1000, used_at: "2026-12-10T16:00:00Z" },
            { type: "balance", value: 3000, used_at: "2026-12-10T23:59:59+08:00" },
          ];
          return json({ items, page, pages: 2, total: 4 });
        }
        const items = page === 1
          ? [{ type: "admin_balance", value: -80 }, { type: "admin_balance", value: 500 }]
          : [{ type: "balance", value: -5 }, { type: "admin_concurrency", value: -10 }];
        return json({ items, page, pages: 2, total: 4 });
      }
      case "/api/v1/keys": return json({ items: [{ id: 1, key: "other" }, { id: 2, key: "configured" }] });
      case "/api/v1/keys/2": return json({ current_concurrency: 4 + concurrencyReads++ });
      case "/api/v1/usage":
        usageReads++;
        assert.equal(request.searchParams.get("api_key_id"), "2");
        if (failUsage) return Response.json({ message: "Invalid usage response" });
        if (emptyUsage) return json({ items: [] });
        return json({ items: [{
          model: "Model", content_timing: { request_phases: { user_upload_ms: 1200 } },
          first_token_ms: 500, duration_ms: 1_000, output_tokens: 42,
        }] });
      case "/api/v1/usage/errors":
        errorReads++;
        assert.equal(request.searchParams.get("api_key_id"), "2");
        return json({ items: [] });
      case "/api/v1/channel-monitors":
        channelReads++;
        return new Response(null, { status: 403 });
      default: throw new Error("Unexpected endpoint");
    }
  };
  const { readTelemetry: read, readCosts } = createAccountReader(file, fetchAccount);
  try {
    assert.deepEqual(await read("configured"), { status: "unauthorized" });
    await writeFile(file, JSON.stringify({ access_token: "old-access", refresh_token: "old-refresh" }), { mode: 0o600 });
    const first = read("configured");
    assert.equal(read("configured"), first);
    const date = new Date("2026-12-15T16:00:00Z");
    const [result, costs] = await Promise.all([first, readCosts(date)]);
    assert.deepEqual(costs, {
      todayActualCost: 0,
      modelCosts: { today: [], month: [{ model: "high", cost: 60 }, { model: "low", cost: 12 }] },
      stale: { spending: false, today: false, month: false },
    });
    failDaily = failMonthly = true;
    assert.deepEqual(await readCosts(date), {
      ...costs, stale: { spending: true, today: false, month: true },
    });
    const fresh = createAccountReader(file, fetchAccount);
    assert.deepEqual(await fresh.readCosts(date), {
      todayActualCost: undefined, modelCosts: { today: [], month: undefined },
      stale: { spending: false, today: false, month: false },
    });
    assert.equal(result.status, "ready");
    assert.equal(result.concurrency, 4);
    assert.equal(result.averageUploadMs, 1200);
    assert.equal(result.averageFirstMs, 500);
    assert.equal(result.averageTps, 42);
    assert.equal(result.channels, null);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.addOnFunds, { balance: 2900, used: 15 });
    assert.equal(refreshes, 1);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { access_token: "new-access", refresh_token: "new-refresh" });
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    now += 15_000;
    const polled = read("configured");
    const manual = read("configured", true);
    assert.deepEqual(await polled, { ...result, concurrency: 5 });
    assert.deepEqual(await manual, { ...result, concurrency: 6 });
    assert.equal(fundsReads, 2);
    assert.deepEqual([usageReads, channelReads, errorReads], [2, 2, 2]);
    now += 299_999;
    await read("configured");
    assert.deepEqual([usageReads, channelReads, errorReads], [2, 2, 2]);
    now++;
    failUsage = true;
    failFunds = true;
    const stale = await read("configured");
    assert.deepEqual(stale, {
      ...result, concurrency: 8, stale: { usage: true, channels: false, errors: false, addOnFunds: true },
    });
    assert.deepEqual([usageReads, channelReads, errorReads], [3, 3, 3]);
    assert.deepEqual(await read("configured"), { ...stale, concurrency: 9 });
    assert.deepEqual([usageReads, channelReads, errorReads], [3, 3, 3]);
    failUsage = false;
    failFunds = false;
    assert.deepEqual(await read("configured", true), { ...result, concurrency: 10 });
    assert.deepEqual([usageReads, channelReads, errorReads], [4, 4, 4]);
    assert.deepEqual(await read("absent-key"), { status: "unauthorized" });

    const performanceFile = join(directory, "performance.json");
    assert.equal((await stat(performanceFile)).mode & 0o777, 0o600);
    const { readTelemetry: restarted } = createAccountReader(file, fetchAccount);
    failUsage = true;
    const staleUsage = { ...stale, stale: { ...stale.stale, addOnFunds: false } };
    assert.deepEqual(await restarted("configured"), { ...staleUsage, concurrency: 11 });
    failUsage = false;
    emptyUsage = true;
    assert.deepEqual(await restarted("configured", true), { ...staleUsage, concurrency: 12 });
    emptyUsage = false;
    assert.deepEqual(await restarted("configured", true), { ...result, concurrency: 13 });

    failHistory = true;
    const partial = await restarted("configured", true);
    assert.equal(partial.status, "ready");
    assert.deepEqual(partial.addOnFunds, { balance: 2900, used: null });

    failHistory = false;
    afterClear = true;
    const currentCycle = await restarted("configured", true);
    assert.equal(currentCycle.status, "ready");
    assert.deepEqual(currentCycle.addOnFunds, { balance: 950, used: 30 });
  } finally {
    await rm(directory, { recursive: true });
  }
});
