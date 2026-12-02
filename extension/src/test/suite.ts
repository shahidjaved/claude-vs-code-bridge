// Integration tests that run inside VS Code. They talk to the bridge exactly like the MCP server
// does (discovery file + socket + token), against fixtures/typescript.
import * as assert from 'node:assert/strict';
import { readFileSync as fsReadFileSync, rmSync, writeFileSync as fsWriteFileSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { callBridge } from '../../../shared/client.ts';
import { findDiscovery } from '../../../shared/discovery.ts';
import type { DiscoveryInfo, Method, MethodParams, ToolResult } from '../../../shared/protocol.ts';

type Test = { name: string; fn: () => Promise<void> };
const tests: Test[] = [];
const test = (name: string, fn: () => Promise<void>): void => {
  tests.push({ name, fn });
};

let info: DiscoveryInfo;

/** Windows briefly locks a file right after VS Code saves it (EBUSY); retry fs calls for a few seconds. */
function retryFs<T>(fn: () => T): T {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EBUSY' || i >= 50) throw err;
      const until = Date.now() + 100;
      while (Date.now() < until) {
        // busy-wait: callers are synchronous fs helpers
      }
    }
  }
}
const readFileSync = (f: string, enc: 'utf8'): string => retryFs(() => fsReadFileSync(f, enc));
const writeFileSync = (f: string, data: string): void => retryFs(() => fsWriteFileSync(f, data));
const call = <M extends Method>(method: M, params: MethodParams[M]): Promise<ToolResult> => callBridge(info, method, params, 20000);

test('discovery file is written and status answers', async () => {
  const root = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
  assert.ok(root, 'fixture folder must be open');
  for (let i = 0; i < 50 && !findDiscovery(root); i++) await new Promise((r) => setTimeout(r, 100));
  const found = findDiscovery(root);
  assert.ok(found, 'discovery file not found');
  info = found;
  const r = await call('status', {});
  assert.match(r.text, /TypeScript\/JavaScript \(built-in\)/);
  assert.match(r.text, /^Permissions: read allow, edit \w+/m);
});

test('rejects a bad token', async () => {
  await assert.rejects(callBridge({ ...info, token: 'nope' }, 'status', {}, 5000), /Unauthorized/);
});

test('get_diagnostics finds the deliberate type error', async () => {
  const r = await call('getDiagnostics', { paths: ['src/app.ts'], wait_ms: 10000 });
  assert.match(r.text, /src\/app\.ts:5:\d+ error \[ts 2322\]/);
  assert.equal(r.counts?.errors, 1);
});

test('get_outline lists the class and its method', async () => {
  const r = await call('getOutline', { path: 'src/math.ts' });
  assert.match(r.text, /Class Calculator/);
  assert.match(r.text, /Method push/);
});

test('find_references by symbol finds both call sites', async () => {
  const r = await call('findReferences', { path: 'src/math.ts', symbol: 'add' });
  assert.match(r.text, /src\/app\.ts/);
  assert.match(r.text, /src\/report\.ts/);
});

test('go_to_definition from a usage', async () => {
  const r = await call('goToDefinition', { path: 'src/report.ts', line: 4, symbol: 'add' });
  assert.match(r.text, /src\/math\.ts:1:17/);
});

test('get_type_info returns the signature', async () => {
  const r = await call('getTypeInfo', { path: 'src/math.ts', symbol: 'add' });
  assert.match(r.text, /function add\(a: number, b: number\): number/);
});

test('rename_symbol dry run then apply', async () => {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const files = ['src/math.ts', 'src/app.ts', 'src/report.ts', 'src/math.test.ts'].map((f) => path.join(root, f));
  const originals = files.map((f) => readFileSync(f, 'utf8'));
  try {
    const dry = await call('renameSymbol', { path: 'src/math.ts', symbol: 'add', new_name: 'sum2', dry_run: true });
    assert.match(dry.text, /would change 4 files/);
    const applied = await call('renameSymbol', { path: 'src/math.ts', symbol: 'add', new_name: 'sum2' });
    assert.match(applied.text, /Changed 4 files \(saved\)/);
    assert.match(readFileSync(files[2], 'utf8'), /sum2\(acc, v\)/);
  } finally {
    files.forEach((f, i) => writeFileSync(f, originals[i]));
    await new Promise((r) => setTimeout(r, 1500));
  }
});

const ALLOW_ALL = { edit: 'allow', test: 'allow', debug: 'allow', run: 'allow', command: 'allow', ui: 'allow' };
const setPolicy = (p: Record<string, string>): Thenable<void> => vscode.workspace.getConfiguration('claudeBridge').update('permissions', p, vscode.ConfigurationTarget.Global);

test('policy: a denied category refuses the edit, dry runs still work', async () => {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const file = path.join(root, 'src/math.ts');
  const before = readFileSync(file, 'utf8');
  await setPolicy({ ...ALLOW_ALL, edit: 'deny' });
  try {
    const denied = await call('renameSymbol', { path: 'src/math.ts', symbol: 'add', new_name: 'sum3' });
    assert.equal(denied.isError, true);
    assert.match(denied.text, /^APPROVAL_DENIED: rename_symbol is blocked by policy/);
    assert.equal(readFileSync(file, 'utf8'), before);
    const dry = await call('renameSymbol', { path: 'src/math.ts', symbol: 'add', new_name: 'sum3', dry_run: true });
    assert.match(dry.text, /would change 4 files/);
  } finally {
    await setPolicy(ALLOW_ALL);
  }
});

test('policy ask: the panel Deny command answers a pending approval', async () => {
  await setPolicy({ ...ALLOW_ALL, run: 'ask' });
  try {
    const pending = call('runTask', { name: 'fail' });
    await new Promise((r) => setTimeout(r, 500));
    const api = vscode.extensions.getExtension<{ pendingApprovals(): { id: number; token: string }[] }>('local.claude-vscode-bridge')!.exports;
    const [req] = api.pendingApprovals();
    assert.ok(req, 'the call is waiting for approval');
    // A hand-made node (what execute_command could pass) has no token and is ignored.
    assert.equal(await vscode.commands.executeCommand('claudeBridge.approve', { id: `approval-${req.id}`, label: '', approvalId: req.id }), false);
    assert.equal(api.pendingApprovals().length, 1);
    assert.equal(await vscode.commands.executeCommand('claudeBridge.deny', { id: `approval-${req.id}`, label: '', approvalId: req.id, approvalToken: req.token }), true);
    const r = await pending;
    assert.equal(r.isError, true);
    assert.match(r.text, /^APPROVAL_DENIED/);
  } finally {
    await setPolicy(ALLOW_ALL);
  }
});

test('code action removes the unused import', async () => {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const file = path.join(root, 'src/app.ts');
  const original = readFileSync(file, 'utf8');
  try {
    const list = await call('getCodeActions', { path: 'src/app.ts', line: 2 });
    const m = /\[(\d+)\] (Remove unused declaration|Remove import|Delete)[^\n]*/i.exec(list.text);
    assert.ok(m, `no removal action in:\n${list.text}`);
    await call('applyCodeAction', { id: Number(m[1]) });
    assert.doesNotMatch(readFileSync(file, 'utf8'), /unusedHelper/);
  } finally {
    writeFileSync(file, original);
  }
});

test('get_recent_events records saves and edits without file contents', async () => {
  const start = await call('getRecentEvents', { limit: 1 });
  const since = Number(/next since: (\d+)/.exec(start.text)?.[1] ?? 0);
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const file = path.join(root, 'src/math.ts');
  const before = readFileSync(file, 'utf8');
  const doc = await vscode.workspace.openTextDocument(file);
  try {
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, doc.positionAt(doc.getText().length), '// marker-xyz\n');
    await vscode.workspace.applyEdit(edit);
    await doc.save();
    await new Promise((r) => setTimeout(r, 2500));
    const r = await call('getRecentEvents', { since });
    assert.match(r.text, /document saved src\/math\.ts/);
    assert.match(r.text, /document edited src\/math\.ts \(1 change\)/);
    assert.doesNotMatch(r.text, /marker-xyz/);
    const onlyTasks = await call('getRecentEvents', { since, categories: ['task'] });
    assert.doesNotMatch(onlyTasks.text, /document/);
  } finally {
    writeFileSync(file, before);
    await new Promise((r) => setTimeout(r, 1000));
  }
});

test('editor context: active file, cursor and selection', async () => {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const doc = await vscode.workspace.openTextDocument(path.join(root, 'src/app.ts'));
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  editor.selection = new vscode.Selection(4, 0, 4, 11);
  const r = await call('getEditorContext', {});
  assert.match(r.text, /active: src\/app\.ts \(typescript/);
  assert.match(r.text, /selection 5:1-5:12 \(1 line\):\n {2}const label/);
  assert.match(r.text, /open tabs \(\d+\):.*src\/app\.ts/);
});

test('completions and signature help come from the language server', async () => {
  const c = await call('getCompletions', { path: 'src/app.ts', line: 8, column: 6 });
  assert.match(c.text, /^push \(Method\)/m);
  const s = await call('getSignatureHelp', { path: 'src/app.ts', line: 4, column: 28 });
  assert.match(s.text, /add\(a: number, b: number\): number/);
  assert.match(s.text, /active parameter: b/);
  const none = await call('getSignatureHelp', { path: 'src/app.ts', line: 1, column: 1 });
  assert.match(none.text, /^NOT_FOUND:/);
});

test('show_in_editor, show_diff and git_changes', async () => {
  const shown = await call('showInEditor', { path: 'src/math.ts', line: 2, end_line: 3 });
  assert.match(shown.text, /^Opened src\/math\.ts at 2-3/);
  assert.equal(vscode.window.activeTextEditor?.selection.start.line, 1);
  const diff = await call('showDiff', { path: 'src/app.ts', against: 'src/report.ts' });
  assert.match(diff.text, /^Opened diff/);
  const outside = await call('showInEditor', { path: '../../package.json' });
  assert.match(outside.text, /^INVALID_INPUT: path is outside the workspace/);
  const git = await call('gitChanges', {});
  assert.match(git.text, /^(branch: |CAPABILITY_UNAVAILABLE:)/);
});

test('tasks: list, exit codes, problems from the problem matcher, background tasks', async () => {
  const list = await call('listTasks', {});
  for (const name of ['check', 'fail', 'watch']) assert.match(list.text, new RegExp(`^  ${name} `, 'm'));
  const fail = await call('runTask', { name: 'fail' });
  assert.match(fail.text, /Task "fail" exited with code 3/);
  const check = await call('runTask', { name: 'check' });
  assert.match(check.text, /Task "check" exited with code [12]/);
  assert.match(check.text, /src\/app\.ts:5 error \[ts 2322\]/);
  const missing = await call('runTask', { name: 'nope' });
  assert.match(missing.text, /^NOT_FOUND: no task named "nope"/);
  const watch = await call('runTask', { name: 'watch', wait_ms: 10000 });
  assert.match(watch.text, /Task "watch" is still running after 10 s/);
  const stop = await call('terminateTask', { name: 'watch' });
  assert.match(stop.text, /^Terminated task "watch"/);
});

test('run_in_terminal captures output and exit code (or says shell integration is unavailable)', async () => {
  const r = await call('runInTerminal', { command: 'node -e "console.log(41+1); process.exit(4)"', timeout_ms: 30000 });
  if (/^CAPABILITY_UNAVAILABLE:/.test(r.text)) {
    assert.match(r.text, /shell integration/);
    return;
  }
  // PowerShell's shell integration reports only success/failure ($?), so a failing command may show 1.
  assert.match(r.text, process.platform === 'win32' ? /^exit code: [14]$/m : /^exit code: 4$/m);
  assert.match(r.text, /^42$/m);
  const outside = await call('runInTerminal', { command: 'echo hi', cwd: '../..' });
  assert.match(outside.text, /^INVALID_INPUT: path is outside the workspace/);
});

test('debug_status, list_extensions, list_commands, execute_command', async () => {
  await call('debugSetBreakpoints', { path: 'src/debug_demo.ts', lines: [3], condition: 'i == 2' });
  try {
    const st = await call('debugStatus', {});
    assert.match(st.text, /No debug session/);
    assert.match(st.text, /breakpoints \(\d+\):\n(?:.*\n)*? {2}src\/debug_demo\.ts:3 \[i == 2\]/);
  } finally {
    await call('debugClearBreakpoints', {});
  }
  const ext = await call('listExtensions', { filter: 'claude' });
  assert.match(ext.text, /local\.claude-vscode-bridge \d+\.\d+\.\d+ \*/);
  const builtin = await call('listExtensions', { filter: 'vscode.git', include_builtin: true });
  assert.match(builtin.text, /vscode\.git /);
  const cmds = await call('listCommands', { filter: 'formatDocument' });
  assert.match(cmds.text, /^editor\.action\.formatDocument$/m);
  const short = await call('listCommands', { filter: 'a' });
  assert.match(short.text, /^INVALID_INPUT:/);
  const blocked = await call('executeCommand', { command: 'git.commit' });
  assert.match(blocked.text, /^INVALID_INPUT: command "git\.commit" is blocked/);
  const unknown = await call('executeCommand', { command: 'no.such.command' });
  assert.match(unknown.text, /^NOT_FOUND:/);
  const ran = await call('executeCommand', { command: 'workbench.action.files.saveAll' });
  assert.match(ran.text, /^Command ran/);
});

test('understand_current_context and analyze_change_impact', async () => {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const doc = await vscode.workspace.openTextDocument(path.join(root, 'src/math.ts'));
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  const line = doc.getText().split(/\r?\n/).findIndex((l) => /return a \+ b/.test(l));
  editor.selection = new vscode.Selection(line, 4, line, 4);
  const ctxText = (await call('understandContext', {})).text;
  assert.match(ctxText, /## Editor\nactive: src\/math\.ts/);
  assert.match(ctxText, /## Symbol at cursor\nFunction add/);
  assert.match(ctxText, /## Outline/);
  assert.match(ctxText, /## Problems in src\/math\.ts/);
  assert.match(ctxText, /## Git\n(branch: |git: unavailable)/);
  const impact = (await call('analyzeImpact', { path: 'src/math.ts', symbol: 'add' })).text;
  assert.match(impact, /## Definition\nsrc\/math\.ts:\d+/);
  assert.match(impact, /## References \(\d+ in \d+ files\)[\s\S]*src\/app\.ts[\s\S]*src\/report\.ts/);
  assert.match(impact, /## Tests that may be affected\n[\s\S]*src\/math\.test\.ts/);
});

test('validate_changes reports an introduced error as new; session_report lists the call', async () => {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const file = path.join(root, 'src/math.ts');
  const before = readFileSync(file, 'utf8');
  const doc = await vscode.workspace.openTextDocument(file);
  try {
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, doc.positionAt(doc.getText().length), '\nexport const broken: number = "x";\n');
    await vscode.workspace.applyEdit(edit);
    await doc.save();
    const r = (await call('validateChanges', { paths: ['src/math.ts'], run_tests: false })).text;
    assert.match(r, /## Diagnostics\nnew: 1, fixed: 0, still present: 0/);
    assert.match(r, /src\/math\.ts:\d+ error \[ts 2322\] Type 'string' is not assignable to type 'number'/);
    assert.match(r, /Validation: FAIL \(1 new error\)/);
    const report = (await call('sessionReport', {})).text;
    assert.match(report, /## Calls[\s\S]*validate_changes/);
    assert.match(report, /## Files changed by bridge edits/);
  } finally {
    writeFileSync(file, before);
    await new Promise((r) => setTimeout(r, 1500));
  }
});

test('review fixes: workspace boundary on position tools, blocked command dispatchers and vscode.open', async () => {
  for (const m of ['analyzeImpact', 'getCompletions', 'getSignatureHelp'] as const) {
    const r = await call(m, { path: '../../package.json', line: 1, column: 1 } as never);
    assert.match(r.text, /^INVALID_INPUT: path is outside the workspace/, m);
  }
  const dispatch = await call('executeCommand', { command: 'runCommands', args: [{ commands: ['workbench.action.files.saveAll'] }] });
  assert.match(dispatch.text, /^INVALID_INPUT: command "runCommands" is blocked/);
  const open = await call('executeCommand', { command: 'vscode.open', args: ['../../package.json'] });
  assert.match(open.text, /^INVALID_INPUT/);
});

test('review fixes: a terminal whose command is still running is not reused', async () => {
  const first = await call('runInTerminal', { command: 'node -e "setTimeout(() => {}, 6000)"', timeout_ms: 1500 });
  if (/^CAPABILITY_UNAVAILABLE/.test(first.text)) return; // no shell integration in this environment
  assert.match(first.text, /left running/);
  const before = vscode.window.terminals.filter((t) => t.name === 'Claude Bridge').length;
  const second = await call('runInTerminal', { command: 'node -e "console.log(7)"', timeout_ms: 20000 });
  assert.match(second.text, /\b7\b/);
  const after = vscode.window.terminals.filter((t) => t.name === 'Claude Bridge').length;
  assert.equal(after, before + 1, 'a new terminal was created instead of interrupting the running one');
});

test('review fixes: errors in a new (untracked) file count as new', async () => {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const file = path.join(root, 'src/brand_new.ts');
  writeFileSync(file, "export const z: number = 'not a number';\n");
  try {
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file), { preview: false });
    const r = await call('validateChanges', { paths: ['src/brand_new.ts'], run_tests: false });
    assert.match(r.text, /Validation: FAIL \(1 new error\)/);
  } finally {
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    retryFs(() => rmSync(file, { force: true }));
  }
});

test('list_tests and run_tests (vitest) report the deliberate failure with file:line', async () => {
  const list = await call('listTests', {});
  assert.match(list.text, /vitest \(3 tests\)/);
  const r = await call('runTests', {});
  assert.match(r.text, /^vitest: 2 passed, 1 failed, 0 skipped/);
  assert.match(r.text, /FAIL add deliberately fails {2}src\/math\.test\.ts:10/);
  const filtered = await call('runTests', { names: ['adds two numbers'] });
  assert.match(filtered.text, /1 passed, 0 failed/);
});

test('debugger: conditional breakpoint, variables, evaluate, step, continue, cleanup', async () => {
  const bp = await call('debugSetBreakpoints', { path: 'src/debug_demo.ts', lines: [4], condition: 'v === 3' });
  assert.match(bp.text, /4 \| total \+= v;/);
  const start = await call('debugStart', { program: 'src/debug_demo.ts', wait_ms: 15000 });
  assert.match(start.text, /Stopped: breakpoint.* at src\/debug_demo\.ts:4/);
  const vars = await call('debugGetVariables', {});
  assert.match(vars.text, /v: number = 3/);
  const ev = await call('debugEvaluate', { expression: 'total + 100' });
  assert.match(ev.text, /= 103/);
  const step = await call('debugStep', { kind: 'over' });
  assert.match(step.text, /^Stopped: step/);
  const end = await call('debugStep', { kind: 'continue' });
  assert.match(end.text, /terminated/i);
  assert.match(end.text, /result=10/);
  // Session ended: the bridge's breakpoint must already be gone.
  await new Promise((r) => setTimeout(r, 500));
  const left = await call('debugClearBreakpoints', {});
  assert.match(left.text, /Removed 0 breakpoints/);
  await call('debugStop', {});
});

test('debugger: exceptions (ESM crash hint, break_on_exception all, launch.json config)', async () => {
  // ESM top-level throw: Node treats it as caught, so "uncaught" cannot pause; expect the hint.
  const crash = await call('debugStart', { program: 'src/exception_demo.ts', wait_ms: 15000 });
  assert.match(crash.text, /thrown at src\/exception_demo\.ts:12/);
  assert.match(crash.text, /break_on_exception: "all"/);
  await call('debugStop', {});
  // "all", via the launch.json configuration: caught exception first, then the crash.
  const all = await call('debugStart', { config: 'Exception demo', break_on_exception: 'all', wait_ms: 15000 });
  assert.match(all.text, /Stopped: exception.* at src\/exception_demo\.ts:4/);
  const next = await call('debugStep', { kind: 'continue' });
  assert.match(next.text, /Stopped: exception.* at src\/exception_demo\.ts:12/);
  await call('debugStop', {});
  const bad = await call('debugStart', { config: 'nope' });
  assert.ok(bad.isError);
  assert.match(bad.text, /Available: "Exception demo"/);
});

export async function run(): Promise<void> {
  const ext = vscode.extensions.all.find((e) => e.packageJSON?.name === 'claude-vscode-bridge');
  await ext?.activate();
  // The suite exercises edit/run/command tools without anyone to click "Allow".
  await setPolicy(ALLOW_ALL);
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  ✓ ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`  ✗ ${t.name}\n    ${(err as Error).message.split('\n').join('\n    ')}`);
    }
  }
  console.log(`${tests.length - failed}/${tests.length} integration tests passed`);
  if (failed) throw new Error(`${failed} integration test(s) failed`);
}
