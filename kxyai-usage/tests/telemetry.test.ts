import assert from "node:assert/strict";
import test from "node:test";
import { parseChannels, parseErrors, summarizeUsage } from "../server/telemetry.ts";

test("summarizes available timings per model using the website's first-token and TPS definitions", () => {
  const usage = summarizeUsage([
    {
      model: "sol",
      content_timing: { request_phases: { user_upload_ms: 400 } },
      queue_timing: { status: "measured", server_first_token_ms: 3000 },
      first_token_ms: 2000,
      output_tokens: 100,
      duration_ms: 10_000,
    },
    {
      model: "sol",
      content_timing: { request_phases: { user_upload_ms: 0 } },
      queue_timing: { status: "unsupported", server_first_token_ms: 5000 },
      first_token_ms: 1000,
      output_tokens: 120,
      duration_ms: 6000,
    },
    { model: "sol", duration_ms: 4000, output_tokens: 200, image_count: 1 },
    { model: "flash", content_timing: { request_phases: { user_upload_ms: 200 } }, duration_ms: 0, output_tokens: 10 },
    { model: "flash", content_timing: { request_phases: { user_upload_ms: -100 } }, first_token_ms: null },
    { model: "image", duration_ms: 4000, output_tokens: 200, image_output_tokens: 20 },
    { model: "video", duration_ms: 4000, output_tokens: 200, billing_mode: "video" },
    { model: "one token", duration_ms: 4000, output_tokens: 1 },
    { model: "" },
    null,
  ]);
  assert.deepEqual(usage, {
    averageUploadMs: 200,
    averageFirstMs: 2000,
    averageTps: 15,
    models: [
      { model: "sol", samples: 3, uploadMs: 200, firstMs: 2000, tps: 15 },
      { model: "flash", samples: 2, uploadMs: 200, firstMs: null, tps: null },
      { model: "image", samples: 1, uploadMs: null, firstMs: null, tps: null },
      { model: "one token", samples: 1, uploadMs: null, firstMs: null, tps: null },
      { model: "video", samples: 1, uploadMs: null, firstMs: null, tps: null },
    ],
  });
  assert.deepEqual(summarizeUsage(null), {
    averageUploadMs: null, averageFirstMs: null, averageTps: null, models: [],
  });
});

test("aggregates across requests even when model sizes and timing coverage differ", () => {
  const summary = summarizeUsage([
    { model: "sol", first_token_ms: 1000, output_tokens: 10, duration_ms: 1000 },
    { model: "sol", first_token_ms: 2000 },
    { model: "sol", first_token_ms: 3000, output_tokens: 30, duration_ms: 1000 },
    { model: "flash", first_token_ms: 6000, output_tokens: 80, duration_ms: 1000 },
  ]);
  assert.equal(summary.averageFirstMs, 3000);
  assert.equal(summary.averageTps, 40);
});

test("maps channel statuses and errors while removing unrelated response fields", () => {
  assert.deepEqual(parseChannels([
    { name: "OpenAI", primary_model: "sol", primary_status: "operational", primary_latency_ms: 800, availability_7d: 99.68 },
    { name: "DeepSeek", primary_model: "flash", primary_status: "unknown", primary_latency_ms: "500", availability_7d: 150 },
    { name: "", primary_model: "invalid", primary_status: "operational" },
  ]), [
    { name: "OpenAI", model: "sol", status: "operational", latencyMs: 800, availability7d: 99.68 },
    { name: "DeepSeek", model: "flash", status: "unknown", latencyMs: null, availability7d: null },
  ]);
  const createdAt = "2026-11-21T03:30:02.757485+08:00";
  assert.deepEqual(parseErrors([
    { status_code: 429, model: "sol", category: "upstream", created_at: createdAt, message: "raw message" },
    { status_code: 0, category: "transport_error", created_at: createdAt },
    { status_code: 502, category: "upstream", created_at: "unknown" },
  ]), [
    { statusCode: 429, model: "sol", category: "upstream", createdAt },
    { statusCode: 0, model: "", category: "transport_error", createdAt },
  ]);
});
