import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { geminiProbe } from '../client/gemini-probe.ts';

class Element {
  readonly tagName: string;
  readonly textContent: string;
  readonly attributes: Record<string, string>;
  readonly content: Element | null;
  constructor(tagName: string, textContent: string, attributes: Record<string, string> = {}, content: Element | null = null) {
    this.tagName = tagName; this.textContent = textContent; this.attributes = attributes; this.content = content;
  }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  querySelector(selector: string) {
    assert.equal(selector, 'message-content .markdown-main-panel, message-content .markdown, message-content, .model-response-text');
    return this.content;
  }
}

function fixture(messages: Element[]) {
  const document = { querySelectorAll: (selector: string) => {
    assert.equal(selector, 'user-query, model-response');
    return messages;
  } };
  const context = vm.createContext({ document });
  return vm.runInContext(`(() => { ${geminiProbe}; return { ...readMessages(), stopSelector, sendSelector, composerSelector, alertSelector }; })()`, context) as {
    user?: Element; answer?: Element;
    messageId(element?: Element | null): string;
    answerText: string; answerIndex: number;
    stopSelector: string; sendSelector: string; composerSelector: string; alertSelector: string;
  };
}

const user = (text: string, id: string) => new Element('USER-QUERY', text, { 'data-query-id': id });
const answer = (text: string, id: string) => new Element('MODEL-RESPONSE', 'Gemini said thinking ' + text + ' Copy Regenerate',
  { 'data-response-id': id }, new Element('MESSAGE-CONTENT', text));

test('Gemini reads only the answer after the latest user and excludes action and thinking text', () => {
  const latestUser = user('New question', 'q2');
  const latestAnswer = answer('Private latest reply', 'r2');
  const result = fixture([user('Old question', 'q1'), answer('Old reply', 'r1'), latestUser, latestAnswer]);
  assert.equal(result.user, latestUser);
  assert.equal(result.answer, latestAnswer);
  assert.equal(result.answerText, 'Private latest reply');
  assert.equal(result.answerIndex, 3);
  assert.equal(result.messageId(result.user), 'q2');
  assert.equal(result.messageId(result.answer), 'r2');
});

test('Gemini waits for the current answer instead of returning the previous reply', () => {
  const result = fixture([user('Old question', 'q1'), answer('Old reply', 'r1'), user('New question', 'q2')]);
  assert.equal(result.answer, undefined);
  assert.equal(result.answerText, '');
  assert.equal(result.answerIndex, -1);
});

test('Gemini loading chrome without message content does not produce answer text', () => {
  const result = fixture([user('New question', 'q1'), new Element('MODEL-RESPONSE', 'Thinking Show thinking')]);
  assert.ok(result.answer);
  assert.equal(result.answerText, '');
});

test('Gemini ignores orphan answers while history is loading', () => {
  const result = fixture([answer('Loaded before its prompt', 'r1')]);
  assert.equal(result.user, undefined);
  assert.equal(result.answer, undefined);
  assert.equal(result.answerText, '');
});

test('Gemini selects the latest response for the current prompt and tolerates missing IDs', () => {
  const newest = answer('Regenerated reply', 'r2');
  const result = fixture([user('Question', 'q1'), answer('Original reply', 'r1'), newest]);
  assert.equal(result.answer, newest);
  assert.equal(result.answerIndex, 2);
  assert.equal(result.messageId(undefined), '');
  assert.equal(result.messageId(null), '');
  assert.equal(result.messageId(new Element('USER-QUERY', 'No id')), '');
});

test('Gemini generation and submission selectors distinguish the stop-state send button', () => {
  const result = fixture([]);
  assert.ok(result.stopSelector.includes('.send-button.stop'));
  assert.ok(result.sendSelector.includes('.send-button:not(.stop)'));
  assert.ok(result.composerSelector.includes('rich-textarea [contenteditable="true"]'));
  assert.equal(result.alertSelector, '[role="alert"]');
});
