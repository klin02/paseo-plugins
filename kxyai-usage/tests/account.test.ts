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
      case "/api/v1/auth/me":
        fundsReads++;
        return failFunds ? new Response(null, { status: 503 }) : json({ balance: 2900, total_recharged: 3000 });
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
  const read = createAccountReader(file, fetchAccount);
  try {
    assert.deepEqual(await read("configured"), { status: "unauthorized" });
    await writeFile(file, JSON.stringify({ access_token: "old-access", refresh_token: "old-refresh" }), { mode: 0o600 });
    const first = read("configured");
    assert.equal(read("configured"), first);
    const result = await first;
    assert.equal(result.status, "ready");
    assert.equal(result.concurrency, 4);
    assert.equal(result.averageUploadMs, 1200);
    assert.equal(result.averageFirstMs, 500);
    assert.equal(result.averageTps, 42);
    assert.equal(result.channels, null);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.addOnFunds, { balance: 2900, totalRecharged: 3000 });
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
    const restarted = createAccountReader(file, fetchAccount);
    failUsage = true;
    const staleUsage = { ...stale, stale: { ...stale.stale, addOnFunds: false } };
    assert.deepEqual(await restarted("configured"), { ...staleUsage, concurrency: 11 });
    failUsage = false;
    emptyUsage = true;
    assert.deepEqual(await restarted("configured", true), { ...staleUsage, concurrency: 12 });
    emptyUsage = false;
    assert.deepEqual(await restarted("configured", true), { ...result, concurrency: 13 });
  } finally {
    await rm(directory, { recursive: true });
  }
});
