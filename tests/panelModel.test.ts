import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActivityEntry } from '../extension/src/activity/log.ts';
import { buildTree, type PanelSnapshot } from '../extension/src/views/model.ts';

const entry = (i: number, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  seq: i,
  time: Date.UTC(2026, 11, 3, 10, 0, i),
  folder: 'app',
  method: 'getDiagnostics',
  category: 'read',
  summary: `src/f${i}.ts`,
  approval: 'auto',
  durationMs: 12,
  ok: true,
  ...over,
});

const base = (over: Partial<PanelSnapshot> = {}): PanelSnapshot => ({
  servers: [{ folder: 'app', pipe: '\\\\.\\pipe\\x', requests: 3, lastRequestAt: Date.UTC(2026, 11, 3, 10, 0, 0) }],
  pending: [],
  activity: [],
  debugLines: ['No debug session.'],
  clock: (t) => new Date(t).toISOString().slice(11, 19),
  ...over,
});

const root = (nodes: ReturnType<typeof buildTree>, prefix: string) => nodes.find((n) => n.label.startsWith(prefix))!;

test('root order and pending approvals with approve/deny context', () => {
  const nodes = buildTree(
    base({
      pending: [
        { id: 7, folder: 'app', method: 'runTask', category: 'run', summary: 'build', createdAt: 0, token: 't7' },
        { id: 8, folder: 'app', method: 'renameSymbol', category: 'edit', summary: 'src/a.ts add', createdAt: 0, token: 't8' },
      ],
    }),
  );
  assert.deepEqual(
    nodes.map((n) => n.label),
    ['Connection', 'Pending approvals (2)', 'Recent activity', 'Files changed', 'Tests', 'Tasks & terminal', 'Debug'],
  );
  const pend = root(nodes, 'Pending');
  assert.equal(pend.children?.[0].contextValue, 'approval');
  assert.equal(pend.children?.[0].approvalId, 7);
  assert.equal(pend.children?.[0].approvalToken, 't7');
  assert.match(pend.children?.[0].label ?? '', /run_task/);
});

test('recent activity shows the newest 50 first with status icons', () => {
  const activity = Array.from({ length: 60 }, (_, i) => entry(i + 1));
  activity[59] = entry(60, { ok: false, error: 'boom' });
  activity[58] = entry(59, { approval: 'denied', ok: false });
  const recent = root(buildTree(base({ activity })), 'Recent').children!;
  assert.equal(recent.length, 50);
  assert.match(recent[0].label, /get_diagnostics/);
  assert.equal(recent[0].icon, 'error');
  assert.equal(recent[1].icon, 'circle-slash');
  assert.equal(recent[2].icon, 'check');
  assert.equal(recent[2].path, 'src/f58.ts');
});

test('files changed, tests and tasks come from the activity log', () => {
  const activity = [
    entry(1, { method: 'renameSymbol', category: 'edit', files: ['src/a.ts', 'src/b.ts'] }),
    entry(2, { method: 'formatDocument', category: 'edit', files: ['src/a.ts'] }),
    entry(3, { method: 'runTests', category: 'test', summary: 'src/a.test.ts', ok: false, error: '2 failed' }),
    entry(4, { method: 'runTask', category: 'run', summary: 'build' }),
  ];
  const nodes = buildTree(base({ activity }));
  assert.deepEqual(root(nodes, 'Files changed').children!.map((n) => n.label), ['src/a.ts', 'src/b.ts']);
  assert.match(root(nodes, 'Tests').children![0].label, /run_tests/);
  assert.equal(root(nodes, 'Tests').children![0].icon, 'error');
  assert.match(root(nodes, 'Tasks & terminal').children![0].label, /run_task build/);
});

test('no servers: connection says not running', () => {
  const conn = root(buildTree(base({ servers: [] })), 'Connection');
  assert.equal(conn.children![0].label, 'Not running (no workspace folder)');
});
