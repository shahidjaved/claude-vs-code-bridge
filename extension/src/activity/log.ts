// Per-window record of bridge calls: feeds the audit output, the activity panel and session_report.
// vscode-free so it is unit-tested directly; the audit sink is injected.
import type { Category } from '../../../shared/policy.ts';
import { TOOL_NAME } from '../../../shared/policy.ts';
import type { Method } from '../../../shared/protocol.ts';

export type ApprovalOutcome = 'auto' | 'approved' | 'session' | 'denied' | 'timeout';

export interface ActivityEntry {
  seq: number;
  time: number;
  /** Workspace folder name the call was for. */
  folder: string;
  method: Method;
  category: Category;
  summary: string;
  approval: ApprovalOutcome;
  durationMs: number;
  ok: boolean;
  /** First line of the error, at most 200 chars. */
  error?: string;
  /** Workspace-relative files the call changed. */
  files?: string[];
}

export class ActivityLog {
  private readonly items: ActivityEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private seq = 0;
  private readonly sink: (line: string) => void;
  private readonly max: number;

  constructor(sink: (line: string) => void, max = 500) {
    this.sink = sink;
    this.max = max;
  }

  add(e: Omit<ActivityEntry, 'seq'>): ActivityEntry {
    const entry: ActivityEntry = { ...e, seq: ++this.seq, ...(e.error ? { error: e.error.split('\n')[0].slice(0, 200) } : {}) };
    this.items.push(entry);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
    const status = entry.ok ? 'ok' : 'error';
    this.sink(`${TOOL_NAME[entry.method]} ${entry.category} ${entry.approval} ${status} ${entry.durationMs}ms ${entry.summary}`.trimEnd());
    for (const l of this.listeners) l();
    return entry;
  }

  entries(filter: { folder?: string; sinceTime?: number } = {}): ActivityEntry[] {
    return this.items.filter((e) => (filter.folder === undefined || e.folder === filter.folder) && (filter.sinceTime === undefined || e.time >= filter.sinceTime));
  }

  onChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  clear(): void {
    this.items.length = 0;
    for (const l of this.listeners) l();
  }
}
