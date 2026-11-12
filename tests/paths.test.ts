import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isInside, toAbsolute, toRelative } from '../extension/src/util/paths.ts';
import { findIdentifierOnLine, snippet, toOneBased, toZeroBased } from '../extension/src/util/positions.ts';
import { normalizeWorkspacePath, pipePathFor, workspaceHash } from '../shared/discovery.ts';
import { markdownToPlain } from '../extension/src/util/markdown.ts';

test('toRelative: windows paths become forward-slash relative', () => {
  assert.equal(toRelative('D:\\repo', 'D:\\repo\\src\\a.ts', 'win32'), 'src/a.ts');
  assert.equal(toRelative('d:\\repo', 'D:\\Repo\\src\\a.ts', 'win32'), 'src/a.ts');
  assert.equal(toRelative('D:\\repo', 'C:\\other\\b.ts', 'win32'), 'C:/other/b.ts');
});

test('toRelative: posix paths and outside files', () => {
  assert.equal(toRelative('/home/u/repo', '/home/u/repo/src/a.py', 'linux'), 'src/a.py');
  assert.equal(toRelative('/home/u/repo', '/usr/lib/x.py', 'linux'), '/usr/lib/x.py');
  assert.equal(toRelative('/home/u/repo', '/home/u/repo', 'linux'), '.');
});

test('toAbsolute accepts relative, forward-slash and absolute input', () => {
  assert.equal(toAbsolute('D:\\repo', 'src/a.ts', 'win32'), 'D:\\repo\\src\\a.ts');
  assert.equal(toAbsolute('D:\\repo', 'D:/repo/src/a.ts', 'win32'), 'D:\\repo\\src\\a.ts');
  assert.equal(toAbsolute('/r', './x/../y.py', 'linux'), '/r/y.py');
  assert.equal(toAbsolute('/r', '/abs/z.py', 'linux'), '/abs/z.py');
});

test('isInside', () => {
  assert.ok(isInside('/r', '/r/a/b', 'linux'));
  assert.ok(!isInside('/r', '/rx/a', 'linux'));
  assert.ok(isInside('D:\\R', 'd:\\r\\a', 'win32'));
});

test('toZeroBased converts and clamps, defaults to first non-blank', () => {
  const lines = ['  foo()', 'bar'];
  const get = (l: number): string => lines[l];
  assert.deepEqual(toZeroBased(1, undefined, 2, get), { line: 0, character: 2 });
  assert.deepEqual(toZeroBased(2, 3, 2, get), { line: 1, character: 2 });
  assert.deepEqual(toZeroBased(2, 99, 2, get), { line: 1, character: 3 });
  assert.throws(() => toZeroBased(0, 1, 2, get), /line must be >= 1/);
  assert.throws(() => toZeroBased(3, 1, 2, get), /past the end/);
  assert.deepEqual(toOneBased({ line: 0, character: 0 }), { line: 1, column: 1 });
});

test('findIdentifierOnLine matches whole identifiers only', () => {
  assert.equal(findIdentifierOnLine('total = add(adder, add)', 'add'), 8);
  assert.equal(findIdentifierOnLine('addition', 'add'), -1);
  assert.equal(findIdentifierOnLine('$add + add', 'add'), 7);
});

test('snippet trims and caps', () => {
  assert.equal(snippet('   a    b  '), 'a b');
  assert.equal(snippet('x'.repeat(200)).length, 120);
});

test('workspace hash is case/trailing-slash insensitive and 12 hex chars', () => {
  const a = workspaceHash('D:\\Source\\Repo\\', 'win32');
  const b = workspaceHash('d:\\source\\repo', 'win32');
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(normalizeWorkspacePath('/Home/U/Repo/', 'linux'), '/home/u/repo');
});

test('pipe path per platform', () => {
  assert.equal(pipePathFor('abc123abc123', 'win32'), '\\\\.\\pipe\\claude-vscode-bridge-abc123abc123');
  assert.equal(pipePathFor('abc123abc123', 'linux', '/tmp'), '/tmp/claude-vscode-bridge-abc123abc123.sock');
});

test('markdownToPlain keeps code verbatim and strips decoration', () => {
  const md = '```python\ndef __init__(self) -> None\n```\n---\n**Bold** and `__x__` see [docs](http://x)';
  assert.equal(markdownToPlain(md), 'def __init__(self) -> None\nBold and __x__ see docs');
  assert.equal(markdownToPlain('```python\ndef f() -> int\n```\n<!--moduleHash:123-->'), 'def f() -> int');
});
