import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ActivityLog, type ActivityEntry } from '../extension/src/activity/log.ts';
import { approvalDetail, summarizeParams } from '../extension/src/activity/summarize.ts';

test('summarizeParams keeps paths, symbols and command lines', () => {
  assert.match(summarizeParams('runTests', { paths: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'] }), /a\.ts, b\.ts, c\.ts \+2/);
  assert.match(summarizeParams('renameSymbol', { path: 'src/a.ts', symbol: 'add', new_name: 'sum' }), /src\/a\.ts.*add.*sum/);
  assert.match(summarizeParams('getDiagnostics', {}), /^$/);
});

test('summarizeParams never includes expressions, args or text', () => {
  assert.doesNotMatch(summarizeParams('debugEvaluate', { expression: 'secretValue' }), /secretValue/);
  assert.doesNotMatch(summarizeParams('debugStart', { program: 'a.py', args: ['--token=abc'] }), /abc/);
  assert.doesNotMatch(summarizeParams('debugSetBreakpoints', { path: 'a.py', lines: [1], condition: 'pw == "hunter2"' }), /hunter2/);
});

test('summarizeParams truncates long values', () => {
  const s = summarizeParams('findSymbol', { query: 'x'.repeat(300) });
  assert.ok(s.length < 120, s);
});

const entry = (folder: string, i = 0): Omit<ActivityEntry, 'seq'> => ({
  time: 1000 + i,
  folder,
  method: 'getDiagnostics',
  category: 'read',
  summary: `call ${i}`,
  approval: 'auto',
  durationMs: 5,
  ok: true,
});

test('ActivityLog keeps the newest 500 and writes one audit line per call', () => {
  const lines: string[] = [];
  const log = new ActivityLog((l) => lines.push(l));
  for (let i = 0; i < 501; i++) log.add(entry('a', i));
  const all = log.entries();
  assert.equal(all.length, 500);
  assert.equal(all[0].seq, 2);
  assert.equal(lines.length, 501);
  assert.match(lines[0], /^get_diagnostics read auto ok 5ms call 0$/);
});

test('ActivityLog filters by folder and time, and notifies listeners', () => {
  const log = new ActivityLog(() => undefined);
  let changes = 0;
  const sub = log.onChange(() => changes++);
  log.add(entry('a', 0));
  log.add(entry('b', 10));
  assert.deepEqual(log.entries({ folder: 'a' }).map((e) => e.folder), ['a']);
  assert.deepEqual(log.entries({ sinceTime: 1005 }).map((e) => e.folder), ['b']);
  sub.dispose();
  log.add(entry('a', 20));
  assert.equal(changes, 2);
  log.clear();
  assert.equal(log.entries().length, 0);
});

test('filesFromEditText reads the changed-file list edit tools print', async () => {
  const { filesFromEditText } = await import('../extension/src/activity/summarize.ts');
  const text = 'Renamed "a" → "b". Changed 2 files (saved):\n  src/a.ts  (1 edit, 1 line)\n  src/b c.ts  (3 edits, 2 lines)';
  assert.deepEqual(filesFromEditText(text), ['src/a.ts', 'src/b c.ts']);
  assert.deepEqual(filesFromEditText('Applied "Remove unused". Changed 1 file (saved):\n  src/x.py'), ['src/x.py']);
  assert.deepEqual(filesFromEditText('Dry run: would change: src/a.ts (1 edit)'), []);
});

test('approvalDetail shows the full command line and the args of execute_command', () => {
  const long = `echo build ${'x'.repeat(150)}; Remove-Item -Recurse ~`;
  assert.match(approvalDetail('runInTerminal', { command: long }), /Remove-Item -Recurse ~/);
  assert.match(approvalDetail('executeCommand', { command: 'vscode.open', args: ['file:///c/x.txt'] }), /args: \["file:\/\/\/c\/x\.txt"\]/);
  assert.equal(approvalDetail('renameSymbol', { path: 'a.ts', new_name: 'b' }), 'a.ts b');
});
