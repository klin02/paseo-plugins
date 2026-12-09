import { z } from "zod";

const metric = z.number().nonnegative().nullish().catch(undefined);
const usageRow = z.object({
  model: z.string().trim().min(1),
  content_timing: z.object({
    request_phases: z.object({ user_upload_ms: metric }).nullish().catch(undefined),
  }).nullish().catch(undefined),
  queue_timing: z.object({
    status: z.string(),
    server_first_token_ms: metric,
  }).nullish().catch(undefined),
  first_token_ms: metric,
  duration_ms: metric,
  output_tokens: metric,
  image_count: metric,
  image_output_tokens: metric,
  billing_mode: z.string().nullish().catch(undefined),
});

const channelRow = z.object({
  name: z.string().trim().min(1),
  primary_model: z.string(),
  primary_status: z.string(),
  primary_latency_ms: metric,
  availability_7d: z.number().min(0).max(100).nullish().catch(undefined),
});

const errorRow = z.object({
  model: z.string().nullish(),
  status_code: z.number().int().min(0).max(599),
  category: z.string(),
  created_at: z.iso.datetime({ offset: true }),
});

function parsedRows<Schema extends z.ZodType>(rows: unknown, schema: Schema): z.output<Schema>[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const result = schema.safeParse(row);
    return result.success ? [result.data] : [];
  });
}

function average(values: number[]): number | null {
  return values.length
    ? values.reduce((mean, value, index) => mean + (value - mean) / (index + 1), 0)
    : null;
}

function requestTps(row: z.output<typeof usageRow>): number | null {
  const tokens = row.output_tokens ?? 0;
  const durationMs = row.duration_ms ?? 0;
  if (tokens < 2 || durationMs === 0 || (row.image_count ?? 0) > 0 ||
      (row.image_output_tokens ?? 0) > 0 || row.billing_mode === "video") return null;
  const tps = tokens / (durationMs / 1000);
  return Number.isFinite(tps) ? tps : null;
}

export function summarizeUsage(rows: unknown) {
  const groups = new Map<string, { samples: number; upload: number[]; first: number[]; tps: number[] }>();
  const uploads: number[] = [];
  const firstTokens: number[] = [];
  const tokenRates: number[] = [];
  for (const row of parsedRows(rows, usageRow)) {
    const group = groups.get(row.model) ?? { samples: 0, upload: [], first: [], tps: [] };
    groups.set(row.model, group);
    group.samples++;
    const upload = row.content_timing?.request_phases?.user_upload_ms;
    if (upload != null) {
      group.upload.push(upload);
      uploads.push(upload);
    }
    // Match the KXYAI Usage table's first-token and TPS definitions.
    const first = row.queue_timing?.status === "measured"
      ? row.queue_timing.server_first_token_ms
      : row.first_token_ms;
    if (first != null) {
      group.first.push(first);
      firstTokens.push(first);
    }
    const tps = requestTps(row);
    if (tps != null) {
      group.tps.push(tps);
      tokenRates.push(tps);
    }
  }
  const models = Array.from(groups, ([model, group]) => ({
    model,
    samples: group.samples,
    uploadMs: average(group.upload),
    firstMs: average(group.first),
    tps: average(group.tps),
  })).sort((a, b) => b.samples - a.samples || a.model.localeCompare(b.model));
  return {
    averageUploadMs: average(uploads),
    averageFirstMs: average(firstTokens),
    averageTps: average(tokenRates),
    models,
  };
}

export function parseChannels(rows: unknown) {
  return parsedRows(rows, channelRow).map((row) => ({
    name: row.name,
    model: row.primary_model,
    status: row.primary_status,
    latencyMs: row.primary_latency_ms ?? null,
    availability7d: row.availability_7d ?? null,
  }));
}

export function parseErrors(rows: unknown) {
  return parsedRows(rows, errorRow).map((row) => ({
    model: row.model ?? "",
    statusCode: row.status_code,
    category: row.category,
    createdAt: row.created_at,
  }));
}
