#!/usr/bin/env node
// Read a Fleet Jobs v1 receipt, detail or snapshot. Never follow log/evidence paths.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { update } from './shared/progress.ts';

const receipt = z.object({
  schemaVersion: z.literal(1), id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  title: z.string().min(1).max(160), status: z.enum(['running','waiting','succeeded','failed','unknown']),
  effectiveStatus: z.enum(['running','waiting','succeeded','failed','unknown','stale']).optional(),
  startedAt: z.iso.datetime({offset: true}), updatedAt: z.iso.datetime({offset: true}),
  staleAfterSeconds: z.number().int().min(30).max(604800).default(900),
  progress: z.number().min(0).max(100).optional(), message: z.string().max(2000).optional(),
  waitingFor: z.string().max(500).optional(), resource: z.string().max(160).optional(),
});

try {
  const [path, id] = process.argv.slice(2);
  if (!path || !id) throw Error('Usage: node fleet-check.mjs FILE JOB_ID');
  const input = JSON.parse(readFileSync(path, 'utf8'));
  const candidates = Array.isArray(input.jobs) ? input.jobs : [input.job ?? input];
  const matches = candidates.filter(x => x?.id === id);
  if (matches.length !== 1) throw Error('Expected one matching job');
  const r = receipt.parse(matches[0]);
  const age = Date.now() - Date.parse(r.updatedAt);
  let status = r.effectiveStatus ?? r.status;
  if (status === 'running' && age > r.staleAfterSeconds * 1000) status = 'stale';
  const state = { running: 'running', succeeded: 'done', failed: 'failed',
    waiting: 'blocked', stale: 'blocked', unknown: 'blocked' }[status];
  console.log(JSON.stringify(update.parse({ state, summary: `${r.title} · ${status}`,
    // Fleet finish keeps the last heartbeat percentage even on success.
    percent: state === 'done' && r.progress !== 100 ? undefined : r.progress,
    detail: [r.resource, r.message, r.waitingFor].filter(Boolean).join('\n') })));
} catch {
  console.error('Missing, ambiguous, unreadable or invalid Fleet Jobs v1 record');
  process.exitCode = 1;
}
