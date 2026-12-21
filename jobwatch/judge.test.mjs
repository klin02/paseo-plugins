import assert from 'node:assert/strict';
import test from 'node:test';
import { assess, readVerdict, trackIssues } from './shared/judge.mjs';

const result = (level, issue = '进度') => ({ level, issue, reason: '检查依据' });

test('escalate consecutive concerns by category, deduplicate until recovery', () => {
  const decide = trackIssues();
  const run = (level, issue) => decide(result(level, issue), 'running', 'problem');
  assert.equal(run('关注', '资源').notify, false);
  assert.equal(run('关注').notify, false);
  assert.equal(run('证据不足').notify, false);
  assert.equal(run('关注').notify, false);
  assert.equal(run('关注').notify, true);
  assert.equal(run('异常').notify, false);
  assert.equal(run('异常', '资源').notify, true);
  assert.equal(run('异常').notify, false);
  assert.equal(run('正常').assessment.level, '已恢复');
  assert.equal(run('异常').notify, true);
});

test('silent policy keeps red card; checker failure does not require a valid verdict', () => {
  assert.deepEqual(trackIssues()(result('异常'), 'failed', 'never'), {
    notify: false, assessment: { level: '异常', reason: '检查依据' },
  });
  assert.equal(trackIssues()(result('证据不足'), 'blocked', 'problem').notify, true);
  assert.equal(trackIssues()(undefined, 'failed', 'problem').notify, true);
  assert.equal(trackIssues()(result('正常'), 'done', 'problem').notify, false);
  assert.equal(trackIssues()(result('正常'), 'done', 'end').notify, true);
});

test('match the client message and turn even if an unrelated reply follows', () => {
  const entries = [
    { turnId: 'a', item: { type: 'user_message', clientMessageId: 'sent' } },
    { turnId: 'a', item: { type: 'assistant_message', text: JSON.stringify(result('异常')) } },
    { turnId: 'b', item: { type: 'assistant_message', text: JSON.stringify(result('正常')) } },
  ];
  assert.equal(readVerdict(entries, 'missing'), undefined);
  assert.deepEqual(readVerdict(entries, 'sent'), result('异常'));
});

test('late and malformed replies cannot raise a false alarm', async () => {
  for (const hang of [false, true]) {
    let id;
    const client = {
      sendAgentMessage(_, __, options) { id = options.messageId; },
      fetchAgentTimeline: () => hang ? new Promise(() => {}) : ({ agent: { status: 'idle' }, entries: [
        { turnId: 'x', item: { type: 'user_message', messageId: id } },
        { turnId: 'x', item: { type: 'assistant_message', text: '异常' } },
      ] }),
    };
    const answer = await assess(client, { child: 'test', job: 'check' }, {}, 1, 0, 1200);
    assert.match(answer.reason, hang ? /超时/ : /格式/);
    assert.equal(answer.level, '证据不足');
    assert.equal(trackIssues()(answer, 'running', 'problem').notify, false);
  }
});


test('accept only a complete reply while the provider still reports running', async () => {
  let id, payload;
  const client = {
    sendAgentMessage(_, prompt, options) { id = options.messageId; payload = JSON.parse(prompt.split('\n').at(-1)); },
    waitForFinish: () => new Promise(() => {}),
    fetchAgentTimeline: () => ({ agent: { status: 'running' }, entries: [
      { turnId: 'real', item: { type: 'user_message', clientMessageId: id } },
      { turnId: 'real', item: { type: 'assistant_message', text: JSON.stringify(result('异常')) } },
    ] }),
  };
  assert.deepEqual(await assess(client, { child: 'test', job: 'watch' }, { percent: 70 }, 2, 0, 3000, { percent: 50, detail: 'x'.repeat(1700) }, 300), result('异常'));
  assert.equal(payload.intervalSeconds, 300);
  assert.equal(payload.current.percent, 70);
  assert.equal(payload.previous.percent, 50);
  assert.equal(payload.previous.detail.length, 1500);
});

test('child report stays in the child, only its final verdict is returned', () => {
  const entries = [
    { turnId: 'a', item: { type: 'user_message', clientMessageId: 'sent' } },
    { turnId: 'a', item: { type: 'assistant_message', text: '### 分项\n- A 运行\n- B 已完成\n' + JSON.stringify(result('正常')) } },
  ];
  assert.deepEqual(readVerdict(entries, 'sent'), result('正常'));
  entries[1].item.text += '\n未收齐';
  assert.throws(() => readVerdict(entries, 'sent'));
});

test('parallel experiments retain durations, reject invalid values and accept legacy reports', async () => {
  const { update } = await import('./shared/progress.ts');
  const base = { state: 'running', summary: '1/2' };
  const a = { name: 'A', state: 'running', stage: '布线', elapsedSec: 4500, remainingSec: 3600 };
  const b = { name: 'B', state: 'done', stage: 'rc=0', elapsedSec: 4300 };
  assert.deepEqual(update.parse(base), base);
  assert.deepEqual(update.parse({ ...base, experiments: [a, b] }).experiments, [a, b]);
  assert.throws(() => update.parse({ ...base, experiments: [{...a, remainingSec: -60}] }));
});
