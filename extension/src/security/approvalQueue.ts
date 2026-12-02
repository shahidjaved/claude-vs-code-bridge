// Queue of calls waiting for the user's approval. One notification is shown at a time; the panel
// can answer any pending request; an unanswered request is denied after the timeout.
// vscode-free: the prompt and timers are injected, so it is unit-tested directly.
import type { Category } from '../../../shared/policy.ts';
import type { Method } from '../../../shared/protocol.ts';

export interface ApprovalRequest {
  id: number;
  folder: string;
  method: Method;
  category: Category;
  summary: string;
  createdAt: number;
}

export type ApprovalChoice = 'allow' | 'session' | 'deny';
export type ApprovalAnswer = ApprovalChoice | 'timeout';

interface Entry {
  req: ApprovalRequest;
  resolve: (a: ApprovalAnswer) => void;
  settled: boolean;
  shown: boolean;
  timer: unknown;
}

export interface ApprovalQueueOptions {
  /** Shows a prompt; resolves with the user's choice, or undefined if dismissed. */
  show: (r: ApprovalRequest) => PromiseLike<ApprovalChoice | undefined>;
  /** Called when the user answers a prompt whose request already settled. */
  onExpiredClick: () => void;
  timeoutMs: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}

export class ApprovalQueue {
  private readonly entries: Entry[] = [];
  private readonly listeners = new Set<() => void>();
  private current: Entry | undefined;
  private nextId = 1;
  private readonly opts: ApprovalQueueOptions;

  constructor(opts: ApprovalQueueOptions) {
    this.opts = opts;
  }

  request(r: Omit<ApprovalRequest, 'id' | 'createdAt'>): Promise<ApprovalAnswer> {
    return new Promise<ApprovalAnswer>((resolve) => {
      const entry: Entry = { req: { ...r, id: this.nextId++, createdAt: Date.now() }, resolve, settled: false, shown: false, timer: undefined };
      const setTimer = this.opts.setTimer ?? setTimeout;
      entry.timer = setTimer(() => this.settle(entry, 'timeout'), this.opts.timeoutMs());
      this.entries.push(entry);
      this.changed();
      this.pump();
    });
  }

  /** Answers a pending request (from the panel). Returns false if it already settled. */
  answer(id: number, a: ApprovalChoice): boolean {
    const entry = this.entries.find((e) => e.req.id === id);
    if (!entry || entry.settled) return false;
    this.settle(entry, a);
    return true;
  }

  pending(): ApprovalRequest[] {
    return this.entries.map((e) => e.req);
  }

  onChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** Denies everything still waiting (window closing). */
  dispose(): void {
    for (const e of [...this.entries]) this.settle(e, 'deny');
  }

  private settle(entry: Entry, a: ApprovalAnswer): void {
    if (entry.settled) return;
    entry.settled = true;
    (this.opts.clearTimer ?? clearTimeout)(entry.timer as ReturnType<typeof setTimeout>);
    const i = this.entries.indexOf(entry);
    if (i >= 0) this.entries.splice(i, 1);
    if (this.current === entry) this.current = undefined;
    entry.resolve(a);
    this.changed();
    this.pump();
  }

  private pump(): void {
    if (this.current) return;
    const next = this.entries.find((e) => !e.shown && !e.settled);
    if (!next) return;
    next.shown = true;
    this.current = next;
    void Promise.resolve(this.opts.show(next.req)).then(
      (choice) => this.onShown(next, choice),
      () => this.onShown(next, undefined),
    );
  }

  private onShown(entry: Entry, choice: ApprovalChoice | undefined): void {
    if (entry.settled) {
      if (choice) this.opts.onExpiredClick();
      return;
    }
    if (choice) {
      this.settle(entry, choice);
      return;
    }
    // Dismissed without a choice: it stays pending in the panel; show the next one.
    if (this.current === entry) this.current = undefined;
    this.pump();
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }
}
