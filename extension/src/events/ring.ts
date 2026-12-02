// Bounded, ordered log of IDE events read by get_recent_events, and a per-key debouncer.
// vscode-free; unit-tested directly.
import type { EventCategory } from '../../../shared/protocol.ts';

export interface BridgeEvent {
  seq: number;
  time: number;
  /** Workspace folder name; absent for window-wide events (debug sessions, terminals). */
  folder?: string;
  category: EventCategory;
  text: string;
}

export interface EventPage {
  events: BridgeEvent[];
  /** Pass as `since` next time. */
  next: number;
  /** Events after `since` were already discarded. */
  dropped: boolean;
}

export class EventRing {
  private readonly items: BridgeEvent[] = [];
  private seq = 0;
  private readonly listeners = new Set<(e: BridgeEvent) => void>();
  private readonly max: number;

  constructor(max = 1000) {
    this.max = max;
  }

  push(e: Omit<BridgeEvent, 'seq'>): BridgeEvent {
    const event: BridgeEvent = { ...e, seq: ++this.seq };
    this.items.push(event);
    if (this.items.length > this.max) this.items.shift();
    for (const l of this.listeners) l(event);
    return event;
  }

  since(seq: number, opts: { categories?: readonly EventCategory[]; folder?: string; limit: number }): EventPage {
    const oldest = this.items[0]?.seq ?? this.seq + 1;
    const dropped = seq < oldest - 1;
    const events = this.items.filter(
      (e) => e.seq > seq && (!opts.categories?.length || opts.categories.includes(e.category)) && (opts.folder === undefined || e.folder === undefined || e.folder === opts.folder),
    );
    const page = events.slice(0, Math.max(1, opts.limit));
    const next = page.length ? page[page.length - 1].seq : Math.max(seq, 0);
    return { events: page, next, dropped };
  }

  latestSeq(): number {
    return this.seq;
  }

  onEvent(listener: (e: BridgeEvent) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }
}

export function formatEvents(page: EventPage, clock: (time: number) => string, folderPrefix?: (e: BridgeEvent) => string): string {
  const lines: string[] = [];
  if (page.dropped) lines.push('(older events were dropped)');
  if (!page.events.length) lines.push('No new events.');
  for (const e of page.events) lines.push(`#${e.seq} ${clock(e.time)} ${e.category} ${folderPrefix ? folderPrefix(e) : ''}${e.text}`);
  lines.push(`next since: ${page.next}`);
  return lines.join('\n');
}

/** Collapses bursts per key: `fire(count)` runs once, `ms` after the key's last hit. */
export class KeyedDebouncer {
  private readonly pending = new Map<string, { timer: unknown; count: number }>();
  private readonly ms: number;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;

  constructor(ms: number, setTimer: typeof setTimeout = setTimeout, clearTimer: typeof clearTimeout = clearTimeout) {
    this.ms = ms;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
  }

  hit(key: string, fire: (count: number) => void): void {
    const prev = this.pending.get(key);
    if (prev) this.clearTimer(prev.timer as ReturnType<typeof setTimeout>);
    const count = (prev?.count ?? 0) + 1;
    const timer = this.setTimer(() => {
      this.pending.delete(key);
      fire(count);
    }, this.ms);
    this.pending.set(key, { timer, count });
  }

  dispose(): void {
    for (const p of this.pending.values()) this.clearTimer(p.timer as ReturnType<typeof setTimeout>);
    this.pending.clear();
  }
}
