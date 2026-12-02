import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BaselineItem } from '../shared/protocol.ts';
import { compareDiagnostics, validationVerdict } from '../extension/src/handlers/compare.ts';
import { categoryFor } from '../shared/policy.ts';

const e = (message: string, line = 1): BaselineItem => ({ line, severity: 'error', message, source: 'ts' });

test('no baseline: problems are "present", never "new"', () => {
  const r = compareDiagnostics([e('a')], undefined);
  assert.deepEqual(r, { kind: 'no-baseline', present: [e('a')] });
});

test('moved problems are still present, new ones added, missing ones fixed', () => {
  const r = compareDiagnostics([e('a', 9), e('b')], [e('a', 3), e('c')]);
  assert.equal(r.kind, 'compared');
  if (r.kind !== 'compared') return;
  assert.deepEqual(r.added.map((i) => i.message), ['b']);
  assert.deepEqual(r.fixed.map((i) => i.message), ['c']);
  assert.deepEqual(r.still.map((i) => `${i.message}:${i.line}`), ['a:9']);
});

test('validation verdict: pass only with no new errors, no test failures and a clean task', () => {
  assert.equal(validationVerdict({ newErrors: 0, testFailures: 0, taskExit: 0 }), 'Validation: PASS (no new errors; tests and task passed)');
  assert.equal(validationVerdict({ newErrors: 0 }), 'Validation: PASS (no new errors)');
  assert.equal(validationVerdict({ newErrors: 2, testFailures: 1, taskExit: 1 }), 'Validation: FAIL (2 new errors, 1 failing test, task exited with 1)');
  assert.equal(validationVerdict({ newErrors: 0, testFailures: undefined, taskExit: null }), 'Validation: FAIL (task still running or exit code unknown)');
});

test('validate_changes with a task needs run approval', () => {
  assert.equal(categoryFor('validateChanges', { task: 'build' }), 'run');
  assert.equal(categoryFor('validateChanges', { task: '' }), 'test');
  assert.equal(categoryFor('validateChanges', {}), 'test');
});

test('verdict mentions errors in files that had no baseline', () => {
  assert.equal(validationVerdict({ newErrors: 0, unbaselinedErrors: 3 }), 'Validation: PASS (no new errors; 3 errors in files without a baseline, check them)');
  assert.equal(validationVerdict({ newErrors: 0, unbaselinedErrors: 0 }), 'Validation: PASS (no new errors)');
});
