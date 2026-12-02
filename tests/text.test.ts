import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BaselineItem } from '../shared/protocol.ts';
import { awaitWithTimeout, diffDiagnostics, stripAnsi, tailLines } from '../extension/src/util/text.ts';

test('stripAnsi removes colors, OSC 633 shell-integration markers and carriage returns', () => {
  assert.equal(stripAnsi('\x1b[31mred\x1b[0m\x1b]633;D;0\x07'), 'red');
  assert.equal(stripAnsi('\x1b]633;C\x07ok\r\n\x1b[?25h'), 'ok\n');
  assert.equal(stripAnsi('a\x1b]0;title\x1b\\b'), 'ab');
});

test('tailLines keeps the last lines and counts the rest', () => {
  assert.deepEqual(tailLines('a\nb\nc', 2), { text: 'b\nc', omitted: 1 });
  assert.deepEqual(tailLines('a\nb\n', 5), { text: 'a\nb', omitted: 0 });
  assert.deepEqual(tailLines('', 5), { text: '', omitted: 0 });
});

const item = (message: string, line = 1, severity: BaselineItem['severity'] = 'error'): BaselineItem => ({ line, severity, message, source: 'ts', code: '2322' });

test('diffDiagnostics ignores moved lines and reports added and removed problems', () => {
  const before = new Map([['a.ts', [item('x', 3), item('gone')]]]);
  const after = new Map([['a.ts', [item('x', 9), item('new one')]], ['b.ts', [item('b err')]]]);
  const d = diffDiagnostics(before, after);
  assert.deepEqual(d.added.map(([f, i]) => `${f}:${i.message}`).sort(), ['a.ts:new one', 'b.ts:b err']);
  assert.deepEqual(d.removed.map(([f, i]) => `${f}:${i.message}`), ['a.ts:gone']);
});

test('diffDiagnostics counts duplicates', () => {
  const d = diffDiagnostics(new Map([['a', [item('dup')]]]), new Map([['a', [item('dup'), item('dup', 5)]]]));
  assert.equal(d.added.length, 1);
});

test('awaitWithTimeout resolves undefined on timeout and passes values through', async () => {
  assert.equal(await awaitWithTimeout(new Promise(() => undefined), 10), undefined);
  assert.equal(await awaitWithTimeout(Promise.resolve(5), 1000), 5);
});
