#!/usr/bin/env node
import { createHostClient } from '@getpaseo/client/node';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs, promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { assess, trackIssues } from './shared/judge.mjs';
import { publish, update } from './shared/progress.ts';

const exec = promisify(execFile);
const usage = `paseo-jobwatch report JOB [--agent UUID] [--child UUID] < update.json
paseo-jobwatch watch JOB [--agent UUID] [--child UUID [--judge]] [--interval 60] [--wake never|problem|end] [--steer] -- CHECKER [ARGS...]
JSON: {"state":"running|failed|blocked|done|stopped","summary":"...","percent":50,"detail":"..."}
With --judge a dedicated read-only DSH scout assesses every check. Default agent: PASEO_AGENT_ID. Default wake: problem with --judge, otherwise never. CHECKER must print one JSON object and exit 0.`;

// Check the live target even on unchanged polls, which do not pass through the plugin RPC.
async function checkScout(client, { agentId, child }) {
  const [parent, sub] = await Promise.all([client.fetchAgent(agentId), client.fetchAgent(child)]);
  const a = sub?.agent;
  if (!parent || parent.agent.archivedAt || !a || a.archivedAt || a.workspaceId !== parent.agent.workspaceId ||
      a.labels?.['paseo.parent-agent-id'] !== agentId || a.provider !== 'dsh-pi' ||
      a.model !== 'deepseek-official/deepseek-flash' || (a.effectiveThinkingOptionId ?? a.thinkingOptionId) !== 'high' ||
      a.options?.permissionPreset !== 'read-only') throw Error('--judge requires a direct, same-workspace dsh-scout (Flash/high/read-only)');
  return a.status;
}

async function run() {
  const args = process.argv.slice(2);
  if (!args.length || args[0] === '--help') return console.log(usage);
  const split = args.indexOf('--');
  const cmd = split < 0 ? [] : args.splice(split).slice(1);
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    judge: { type: 'boolean', default: false },
    steer: { type: 'boolean', default: false },
    agent: { type: 'string', default: process.env.PASEO_AGENT_ID }, child: { type: 'string' },
    interval: { type: 'string', default: '60' }, wake: { type: 'string' },
  }});
  const [mode, job] = positionals;
  const interval = Number(values.interval);
  const wake = values.wake ?? (values.judge ? 'problem' : 'never');
  if (positionals.length !== 2 || !['report','watch'].includes(mode) ||
      (mode === 'watch') !== !!cmd.length || !Number.isInteger(interval) || interval < 5 || interval > 86400 ||
      !['never','problem','end'].includes(wake) || (mode === 'report' && wake !== 'never')) throw Error(usage);
  if (values.judge && (mode !== 'watch' || !values.child)) throw Error('--judge requires watch and --child');
  if (values.steer && wake === 'never') throw Error('--steer requires an active wake policy');
  const target = { agentId: values.agent, child: values.child, job };
  if (!target.agentId) throw Error('Missing PASEO_AGENT_ID; pass --agent with the original Paseo chat UUID');
  publish.input.parse({ ...target, update: { state: 'running', summary: 'check' } });
  const status = JSON.parse((await exec('paseo', ['daemon','status','--json'], { timeout: 10000 })).stdout);
  if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(status.listen)) throw Error('Expected a loopback Paseo daemon');
  const decide = trackIssues();
  let previous;
  let previousKey;
  let lastCard;
  let unchangedSince = Date.now();
  let poll = 0;
  for (;;) {
    const started = Date.now();
    let snapshot;
    if (mode === 'report') snapshot = update.parse(JSON.parse(readFileSync(0, 'utf8')));
    else {
      try {
        const result = await exec(cmd[0], cmd.slice(1), { timeout: 45000, maxBuffer: 65536 });
        snapshot = update.parse(JSON.parse(result.stdout));
      } catch {
        snapshot = { state: 'blocked', summary: '检查器超时、执行失败或返回无效数据，任务本身状态未知' };
      }
    }
    const key = JSON.stringify(snapshot);
    const changed = key !== previousKey;
    if (changed) unchangedSince = Date.now();
    poll++;
    if (changed || values.judge) {
      const client = createHostClient(status.listen, { clientId: randomUUID(), clientType: 'cli',
        reconnect: { enabled: false }, connectTimeoutMs: 5000 });
      try {
        await client.connect();
        const scoutStatus = values.judge ? await checkScout(client, target) : null;
        async function show(card) {
          const serialized = JSON.stringify(card);
          if (serialized === lastCard) return;
          const result = await client.invokePluginRpc('paseo-progress', publish.name, { ...target, update: card });
          console.log(JSON.stringify({ job, poll, state: card.state, level: card.assessment?.level, ...publish.output.parse(result) }));
          lastCard = serialized;
        }
        // A suspended scout has a saved session but no writable timeline until
        // its regular assessment message resumes it. Publish after that reply.
        const resumeScout = scoutStatus === 'closed';
        if (changed && !resumeScout) await show(snapshot);
        previousKey = key;
        let answer;
        if (values.judge) {
          const age = Math.floor((Date.now() - unchangedSince) / 1000);
          const budget = Math.max(1000, Math.min(90000, started + interval * 1000 - Date.now() - 300));
          answer = !resumeScout && scoutStatus !== 'idle' && snapshot.state === 'running'
            ? { level: '证据不足', issue: '连接', reason: 'DSH 忙，本轮未追加请求' }
            : await assess(client, target, snapshot, poll, age, budget, previous, interval);
          previous = snapshot;
          console.log(JSON.stringify({ job, poll, judge: answer.level, issue: answer.issue }));
        }
        const { assessment, notify } = decide(answer, snapshot.state, wake);
        if (assessment) await show({ ...snapshot, assessment });
        if (notify) {
          const warning = assessment?.level === '异常'
            ? `DSH 报告异常，请核验子会话 ${target.child} 的最新依据。` : '';
          const behavior = values.steer ? 'steer' : 'queue';
          await exec('paseo', ['send','--behavior',behavior,'--no-wait',target.agentId,
            `监控任务 ${job} 检查器状态：${snapshot.state}。${warning}请依据原任务约定核对结果，处理需要决策的事项。`], { timeout: 15000 });
          console.log(JSON.stringify({ job, poll, wake: 'sent', behavior }));
        }
      } finally { await client.close(); }
    }
    if (mode === 'report' || snapshot.state !== 'running') break;
    await delay(Math.max(0, started + interval * 1000 - Date.now()));
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
