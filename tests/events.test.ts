import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DiagnosticBaselines } from '../extension/src/events/baseline.ts';
import { EventRing, KeyedDebouncer, formatEvents } from '../extension/src/events/ring.ts';

test('EventRing wraps at its size and reports dropped events', () => {
  const ring = new EventRing(1000);
  for (let i = 0; i < 1001; i++) ring.push({ time: i, category: 'document', text: `e${i}` });
  const r = ring.since(0, { limit: 5 });
  assert.equal(r.dropped, true);
  assert.equal(r.events[0].seq, 2);
  assert.equal(r.events.length, 5);
  assert.equal(r.next, 6);
  const tail = ring.since(1000, { limit: 100 });
  assert.equal(tail.dropped, false);
  assert.deepEqual(tail.events.map((e) => e.seq), [1001]);
  assert.equal(ring.since(1001, { limit: 10 }).next, 1001);
});

test('EventRing filters by category and folder', () => {
  const ring = new EventRing();
  ring.push({ time: 1, category: 'task', text: 'a', folder: 'x' });
  ring.push({ time: 2, category: 'debug', text: 'b', folder: 'y' });
  ring.push({ time: 3, category: 'task', text: 'c' });
  assert.deepEqual(ring.since(0, { limit: 10, categories: ['task'] }).events.map((e) => e.text), ['a', 'c']);
  assert.deepEqual(ring.since(0, { limit: 10, folder: 'x' }).events.map((e) => e.text), ['a', 'c'], 'window-wide events (no folder) are kept');
});

test('formatEvents prints seq, time, category and the next cursor', () => {
  const ring = new EventRing(2);
  for (let i = 0; i < 3; i++) ring.push({ time: Date.UTC(2026, 0, 1, 10, 0, i), category: 'document', text: `saved f${i}` });
  const text = formatEvents(ring.since(0, { limit: 10 }), (t) => new Date(t).toISOString().slice(11, 19));
  assert.match(text, /^\(older events were dropped\)/);
  assert.match(text, /#2 10:00:01 document saved f1/);
  assert.match(text, /next since: 3$/);
  assert.match(formatEvents(ring.since(3, { limit: 10 }), () => ''), /^No new events\.\nnext since: 3$/);
});

test('KeyedDebouncer fires once per key with the hit count', () => {
  const timers = new Map<number, () => void>();
  let id = 0;
  const d = new KeyedDebouncer(
    1000,
    ((fn: () => void) => {
      timers.set(++id, fn);
      return id;
    }) as unknown as typeof setTimeout,
    ((t: number) => timers.delete(t)) as unknown as typeof clearTimeout,
  );
  const fired: string[] = [];
  for (let i = 0; i < 3; i++) d.hit('a', (n) => fired.push(`a${n}`));
  d.hit('b', (n) => fired.push(`b${n}`));
  for (const [k, fn] of [...timers]) {
    timers.delete(k);
    fn();
  }
  assert.deepEqual(fired.sort(), ['a3', 'b1']);
  d.hit('a', (n) => fired.push(`a${n}`));
  d.dispose();
  assert.equal(timers.size, 0);
});

test('DiagnosticBaselines keeps the first capture until reset', () => {
  const b = new DiagnosticBaselines();
  const one = [{ line: 1, severity: 'error' as const, message: 'x' }];
  b.captureIfAbsent('/a.ts', one);
  b.captureIfAbsent('/a.ts', []);
  assert.deepEqual(b.get('/a.ts'), one);
  assert.equal(b.has('/A.ts'), process.platform === 'win32');
  b.reset('/a.ts', []);
  assert.deepEqual(b.get('/a.ts'), []);
  assert.equal(b.get('/other.ts'), undefined);
});
