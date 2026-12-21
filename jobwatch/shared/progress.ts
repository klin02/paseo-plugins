import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

const state = z.enum(['running', 'done', 'blocked', 'failed', 'stopped']);
const seconds = z.number().int().nonnegative();
const experiment = z.strictObject({
  name: z.string().trim().min(1).max(60), stage: z.string().trim().min(1).max(90), state,
  elapsedSec: seconds.optional(), remainingSec: seconds.optional(),
  estimateBasis: z.string().trim().min(1).max(120).optional(),
  percent: z.number().min(0).max(100).optional(),
});
export const update = z.strictObject({
  state,
  experiments: z.array(experiment).min(1).max(24).optional(),
  summary: z.string().trim().min(1).max(240),
  detail: z.string().max(5000).optional(),
  percent: z.number().min(0).max(100).optional(),
});
export const job = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const assessed = update.extend({
  assessment: z.strictObject({
    level: z.enum(['正常', '关注', '异常', '证据不足', '已恢复']),
    reason: z.string().min(1).max(160),
  }).optional(),
});
export const row = assessed.extend({
  job, time: z.number(), child: z.uuid().optional(), expanded: z.boolean(),
});
export type Row = z.infer<typeof row>;
export const publish = defineRpc({
  name: 'progress.publish',
  input: z.strictObject({ agentId: z.uuid(), child: z.uuid().optional(), job, update: assessed }),
  output: z.object({ main: z.boolean(), detail: z.boolean() }),
});
export const active = defineSubscription({
  name: 'progress.active', input: z.object({ agentId: z.uuid() }),
  event: z.object({ agentId: z.uuid(), jobs: z.array(row) }),
});
