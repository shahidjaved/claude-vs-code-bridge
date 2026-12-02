import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INSTRUCTIONS } from '../mcp-server/src/instructions.ts';
import { PROMPTS } from '../mcp-server/src/prompts.ts';

test('six workflow prompts, each rendering a plan that names bridge tools', () => {
  assert.deepEqual(
    PROMPTS.map((p) => p.name),
    ['review-changes', 'fix-diagnostics', 'debug-error', 'validate-changes', 'explain-selection', 'investigate-test-failures'],
  );
  for (const p of PROMPTS) {
    const text = p.render({});
    assert.match(text, /mcp__plugin_vscode-bridge_vscode__[a-z_]+/, p.name);
    assert.match(text, /## Output/, p.name);
    assert.match(text, /does not prove/i, p.name);
  }
});

test('prompt arguments are woven into the text', () => {
  const fix = PROMPTS.find((p) => p.name === 'fix-diagnostics');
  assert.match(fix!.render({ path: 'src/a.ts' }), /src\/a\.ts/);
  const tests = PROMPTS.find((p) => p.name === 'investigate-test-failures');
  assert.match(tests!.render({ names: 'adds, subtracts' }), /adds, subtracts/);
});

test('server instructions stay under the 4096-char limit and mention the new entry points', () => {
  assert.ok(INSTRUCTIONS.length < 4096, `${INSTRUCTIONS.length} chars`);
  assert.match(INSTRUCTIONS, /understand_current_context/);
  assert.match(INSTRUCTIONS, /validate_changes/);
  assert.doesNotMatch(INSTRUCTIONS, /debug_set_breakpoints|instead of adding print/);
});

test('always-loaded tools are the editor and code tools, not the debugger', async () => {
  const { ALWAYS_LOAD } = await import('../mcp-server/src/alwaysLoad.ts');
  assert.ok(![...ALWAYS_LOAD].some((t) => t.startsWith('debug_')));
  for (const t of ['get_diagnostics', 'find_symbol', 'understand_current_context', 'analyze_change_impact', 'validate_changes', 'rename_symbol', 'get_code_actions', 'git_changes']) assert.ok(ALWAYS_LOAD.has(t), t);
});

test('every bridge method is exposed as an MCP tool with its TOOL_NAME', async () => {
  const { readFileSync } = await import('node:fs');
  const { TOOL_NAME } = await import('../shared/policy.ts');
  const src = ['../mcp-server/src/index.ts', '../mcp-server/src/tools/workspace.ts'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
  const registered = new Set([...src.matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...registered].sort(), Object.values(TOOL_NAME).sort());
});

test('an older VS Code extension gets an actionable error instead of "Unknown method"', async () => {
  const { explainBridgeError } = await import('../mcp-server/src/errors.ts');
  assert.match(explainBridgeError('Unknown method understandContext.', 1), /^CAPABILITY_UNAVAILABLE: the VS Code extension is older \(protocol 1\)/);
  assert.equal(explainBridgeError('Timed out', 2), 'Error: Timed out');
});
