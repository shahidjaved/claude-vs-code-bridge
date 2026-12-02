import assert from 'node:assert/strict';
import { test } from 'node:test';
import { METHODS } from '../shared/protocol.ts';
import { DEFAULT_POLICY, METHOD_CATEGORY, TOOL_NAME, categoryFor, decide, isDeniedCommand, resolvePolicy } from '../shared/policy.ts';

test('every method has a category and a tool name', () => {
  for (const m of METHODS) {
    assert.ok(METHOD_CATEGORY[m], `no category for ${m}`);
    assert.match(TOOL_NAME[m], /^[a-z_]+$/, `bad tool name for ${m}`);
  }
  assert.equal(TOOL_NAME.status, 'bridge_status');
  assert.equal(TOOL_NAME.renameSymbol, 'rename_symbol');
});

test('defaults: reads allowed, edits/run/command ask, test/debug/ui allowed', () => {
  const none = new Set<never>();
  assert.equal(decide('read', DEFAULT_POLICY, none), 'allow');
  assert.equal(decide('edit', DEFAULT_POLICY, none), 'ask');
  assert.equal(decide('run', DEFAULT_POLICY, none), 'ask');
  assert.equal(decide('command', DEFAULT_POLICY, none), 'ask');
  assert.equal(decide('test', DEFAULT_POLICY, none), 'allow');
  assert.equal(decide('debug', DEFAULT_POLICY, none), 'allow');
  assert.equal(decide('ui', DEFAULT_POLICY, none), 'allow');
});

test('read can never ask or deny', () => {
  assert.equal(resolvePolicy({ read: 'deny' }).read, 'allow');
  assert.equal(resolvePolicy({ read: 'ask' }).read, 'allow');
});

test('valid overrides apply, junk is ignored', () => {
  const p = resolvePolicy({ run: 'deny', edit: 'yes', bogus: 'allow' });
  assert.equal(p.run, 'deny');
  assert.equal(p.edit, 'ask');
  assert.ok(!('bogus' in p));
  assert.deepEqual(resolvePolicy(undefined), DEFAULT_POLICY);
  assert.deepEqual(resolvePolicy('allow'), DEFAULT_POLICY);
});

test('session allow upgrades ask but never overrides deny', () => {
  assert.equal(decide('run', DEFAULT_POLICY, new Set(['run'])), 'allow');
  assert.equal(decide('run', { ...DEFAULT_POLICY, run: 'deny' }, new Set(['run'])), 'deny');
});

test('dry run edits count as reads', () => {
  assert.equal(categoryFor('renameSymbol', { dry_run: true }), 'read');
  assert.equal(categoryFor('renameSymbol', {}), 'edit');
  assert.equal(categoryFor('formatDocument', { path: 'a.ts', dry_run: false }), 'edit');
  assert.equal(categoryFor('findSymbol', { dry_run: true }), 'read');
});

test('command denylist: exact ids and prefixes', () => {
  assert.ok(isDeniedCommand('git.commit'));
  assert.ok(isDeniedCommand('workbench.trust.manage'));
  assert.ok(isDeniedCommand('_workbench.foo'));
  assert.ok(isDeniedCommand('claudeBridge.restart'));
  assert.ok(!isDeniedCommand('editor.action.formatDocument'));
  assert.ok(!isDeniedCommand('git.openChange'));
});

test('describePolicy: one line per status, session approvals marked', async () => {
  const { describePolicy, DEFAULT_POLICY } = await import('../shared/policy.ts');
  assert.equal(
    describePolicy(DEFAULT_POLICY, new Set(['run'])),
    'Permissions: read allow, edit ask, test allow, debug allow, run ask (allowed this session), command ask, ui allow',
  );
});

test('the denylist blocks commands that run other commands, and VSIX installs', () => {
  for (const id of ['runCommands', 'workbench.extensions.command.installFromVSIX', 'workbench.extensions.installExtension', 'RunCommands', 'workbench.action.tasks.runTask', 'vscode.openFolder']) {
    assert.ok(isDeniedCommand(id), id);
  }
});
