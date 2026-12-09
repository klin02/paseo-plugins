import type { TaskState } from './tasks.ts';
import type { CompletionEvent } from '../shared/contracts.ts';
import { isChatHome, isConversation, website } from '../shared/sites.ts';

export interface PageSnapshot {
  documentId: string;
  url: string;
  title: string;
  promptKey: string;
  answerKey: string;
  answerHash: string;
  completionId: string;
  generating: boolean;
  focused?: boolean;
  cancellations: number;
  submissions: number;
  error: boolean;
}

export class ReplyTracker {
  state: TaskState = 'idle';
  turn = 0;
  private beginTurn(newSubmission = false): void {
    if (newSubmission || !this.armed || this.state !== 'running') this.turn++;
    this.armed = true;
    this.state = 'running';
  }
  private previous: PageSnapshot | null = null;
  private armed = false;
  private stableHash = '';
  private stableSince = 0;
  private delivered = '';
  private cancelledPrompt = '';
  private submissionPending = false;

  observe(page: PageSnapshot, now: number): CompletionEvent | null {
    const site = website(page.url);
    if (!site) return null;
    const old = this.previous;
    const navigation = old && old.url !== page.url;
    const continuedNewChat = old && old.documentId === page.documentId
      && website(old.url)?.name === site.name && isChatHome(old.url)
      && isConversation(page.url)
      && ((this.armed && old.promptKey === page.promptKey)
        || this.submissionPending || page.submissions > old.submissions);
    if (old && page.submissions > old.submissions) this.submissionPending = true;
    if (!old || old.documentId !== page.documentId || (navigation && !continuedNewChat)) {
      this.armed = false;
      this.state = page.error ? 'error' : 'idle';
      if (page.generating && !page.error) this.beginTurn();
      this.stableHash = '';
      this.cancelledPrompt = '';
      this.submissionPending = false;
    } else if (page.cancellations > old.cancellations || page.error) {
      this.armed = false;
      this.state = page.error ? 'error' : 'stopped';
      this.submissionPending = false;
      this.cancelledPrompt = page.promptKey;
      this.stableHash = '';
    } else if (this.submissionPending && (page.promptKey !== old.promptKey
      || page.answerHash !== old.answerHash)) {
      if (page.promptKey) this.beginTurn(true);
      this.submissionPending = false;
      this.cancelledPrompt = '';
      this.stableHash = '';
    } else if (page.generating && !old.generating) {
      this.beginTurn();
      this.submissionPending = false;
      this.cancelledPrompt = '';
      this.stableHash = '';
    }
    this.previous = page;
    if (!this.armed || page.error || page.generating || !page.promptKey
      || this.cancelledPrompt === page.promptKey || !page.answerKey || !page.answerHash || !isConversation(page.url)) {
      this.stableHash = '';
      return null;
    }
    const fingerprint = `${page.promptKey}:${page.answerKey}:${page.answerHash}`;
    if (this.stableHash !== fingerprint) {
      this.stableHash = fingerprint;
      this.stableSince = now;
      return null;
    }
    if (now - this.stableSince < 1800) return null;
    this.state = 'completed';
    if (this.delivered === page.completionId) { this.armed = false; return null; }
    return { id: page.completionId, url: page.url, title: page.title.slice(0, 200) };
  }

  acknowledge(id: string): void {
    this.delivered = id;
    this.armed = false;
  }
}
