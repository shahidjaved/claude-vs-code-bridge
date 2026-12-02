import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchCommand, commandTokens } from '../hooks-src/commandMatcher.ts';
import {
  classifyPattern,
  editAdvice,
  failureAdvice,
  flattenStrings,
  grepAdvice,
  promptHint,
  readAdvice,
  ROUTING_GUIDE,
  shellReadAdvice,
  splitAlternatives,
  SUBAGENT_GUIDE,
  symbolKind,
} from '../hooks-src/guidance.ts';

test('symbolKind: code-shaped identifiers are strong, constants and words are weak', () => {
  for (const p of ['UserService', 'parseConfig', 'get_user', 'UserService.get_user', 'Guard', 'class WorkerPaths', '\\bWorkerPaths\\b', 'public static void Main', 'MapGrpcService<WorkerControlService>', 'AddGrpc\\(']) {
    assert.equal(symbolKind(p), 'strong', p);
  }
  for (const p of ['TF_API_BASE_URL', 'downloads', 'restart', 'TODO']) assert.equal(symbolKind(p), 'weak', p);
  for (const p of ['ab', 'connection refused', 'error: .*timeout', 'max_connections =']) assert.equal(symbolKind(p), undefined, p);
});

test('splitAlternatives handles |, \\| and groups', () => {
  assert.deepEqual(splitAlternatives('A|B'), ['A', 'B']);
  assert.deepEqual(splitAlternatives('ISecretStore\\|SealedSecret'), ['ISecretStore', 'SealedSecret']);
  assert.deepEqual(splitAlternatives('(Foo|Bar)'), ['Foo', 'Bar']);
  assert.deepEqual(splitAlternatives('x(a|b)y'), ['x(a|b)y']);
});

test('classifyPattern', () => {
  assert.equal(classifyPattern('WorkerPaths')?.kind, 'symbol');
  assert.equal(classifyPattern('VelopackApp|UpdateManager|needsUpdate')?.kind, 'symbols');
  assert.equal(classifyPattern('worker.sock\\|SocketPath')?.kind, 'symbols');
  assert.equal(classifyPattern('TF_API_BASE_URL')?.kind, 'weak');
  assert.equal(classifyPattern('set -euo|VPK_VERSION=')?.kind, undefined);
});

test('shell searches from real transcripts', () => {
  const r1 = matchCommand('grep -rn "SocketPath" --include=*.cs . | grep -v /obj/');
  assert.equal(r1?.hint, undefined);
  assert.match(r1?.tool ?? '', /find_symbol$/);
  const r2 = matchCommand('cd repo; grep -rln "class WorkerPaths\\|class ControlEndpoint" --include=*.cs .');
  assert.equal(r2?.hint, true);
  assert.equal(matchCommand('grep -rn "class WorkerPaths" -A60 .')?.hint, undefined); // single declaration: deny
  assert.equal(matchCommand('grep -rn "TF_API_BASE_URL" src'), undefined); // env var: plain text
  assert.equal(matchCommand('grep -rn "downloads" proxy.json angular.json'), undefined);
});

test('a blocking segment wins over a hint segment', () => {
  const r = matchCommand('grep -rn "A_b|FooBar" src; npx tsc --noEmit');
  assert.equal(r?.hint, undefined);
  assert.match(r?.tool ?? '', /get_diagnostics$/);
});

test('Grep tool: deny single symbol, hint symbol list, ignore text and non-code', () => {
  assert.equal(grepAdvice({ pattern: 'WorkerPaths', path: 'src' })?.action, 'deny');
  assert.equal(grepAdvice({ pattern: 'MapGrpcService<WorkerControlService>|AddGrpc', path: 'src/LocalWorker' })?.action, 'hint');
  assert.equal(grepAdvice({ pattern: 'set -euo|VPK_VERSION=|need', path: 'deploy/pack.sh' }), undefined);
  assert.equal(grepAdvice({ pattern: 'WorkerPaths', path: 'docs/known-issues.md' }), undefined);
  assert.equal(grepAdvice({ pattern: 'WorkerPaths', glob: '*.md' }), undefined);
  assert.equal(grepAdvice({ pattern: 'WorkerPaths', type: 'json' }), undefined);
  assert.equal(grepAdvice({ pattern: 'WorkerPaths', glob: '*.cs' })?.action, 'deny');
  assert.equal(grepAdvice({ pattern: 'WorkerPaths', path: 'C:\\Users\\me\\.claude\\projects\\x\\memory' }), undefined);
  assert.equal(grepAdvice({ pattern: 'TF_API_BASE_URL' }), undefined);
});

test('Read: hint only for whole reads of source files', () => {
  assert.equal(readAdvice({ file_path: 'src/a.cs' })?.action, 'hint');
  assert.equal(readAdvice({ file_path: 'src/a.cs', offset: 10, limit: 40 }), undefined);
  assert.equal(readAdvice({ file_path: 'README.md' }), undefined);
});

test('shell reads of whole source files get a hint; writes and ranges do not', () => {
  assert.ok(shellReadAdvice(commandTokens('cd x; cat Services/AppInstall.cs Services/SignInStartup.cs; ls')));
  assert.equal(shellReadAdvice(commandTokens("cat > Foo.cs <<'EOF'\nclass Foo {}\nEOF")), undefined);
  assert.equal(shellReadAdvice(commandTokens('cat package.json')), undefined);
  assert.equal(shellReadAdvice(commandTokens("sed -n 40,80p a.cs")), undefined);
});

test('editAdvice flags newly added print-debugging only', () => {
  assert.ok(editAdvice({ file_path: 'a.cs', old_string: 'x = 1;', new_string: 'x = 1;\nConsole.WriteLine($"x={x}");' }));
  assert.ok(editAdvice({ file_path: 'a.py', old_string: 'y = f(x)', new_string: 'y = f(x)\nprint("y", y)' }));
  assert.ok(editAdvice({ file_path: 'a.ts', edits: [{ old_string: 'a', new_string: 'a; console.log(a)' }] }));
  assert.equal(editAdvice({ file_path: 'a.py', old_string: 'print(1)', new_string: 'print(2)' }), undefined);
  assert.equal(editAdvice({ file_path: 'a.py', old_string: 'x', new_string: 'y' }), undefined);
  assert.equal(editAdvice({ file_path: 'notes.md', old_string: '', new_string: 'print(x)' }), undefined);
  assert.equal(editAdvice({ file_path: 'a.py', old_string: 'x', new_string: 'blueprint(x)' }), undefined);
});

test('failureAdvice recognises tracebacks, .NET and JS stacks, test failures', () => {
  assert.ok(failureAdvice('Traceback (most recent call last):\n  File "a.py", line 3'));
  assert.ok(failureAdvice('Unhandled exception. System.NullReferenceException: x\n   at Foo.Bar() in C:\\a\\Foo.cs:line 12'));
  assert.ok(failureAdvice('TypeError: x is undefined\n    at run (file:///a/b.js:3:9)'));
  assert.ok(failureAdvice('Failed!  - Failed:     2, Passed:    10'));
  assert.equal(failureAdvice('Build succeeded.\n    0 Warning(s)'), undefined);
  assert.equal(failureAdvice('Passed!  - Failed:     0, Passed:    12'), undefined);
});

test('flattenStrings collects nested output', () => {
  assert.deepEqual(flattenStrings({ stdout: 'a', stderr: 'b', x: [{ text: 'c' }], n: 1 }), ['a', 'b', 'c']);
});

test('promptHint triggers on runtime-problem prompts only', () => {
  for (const p of ['why does the worker crash on startup?', 'fix the NullReferenceException in sign-in', 'tests are failing', 'debug the update flow', "the tray icon doesn't work on mac"]) {
    assert.ok(promptHint(p), p);
  }
  for (const p of ['add a settings page', 'rename UserService to AccountService', 'write docs for the installer']) {
    assert.equal(promptHint(p), undefined, p);
  }
});

test('guides fit the 10k hook limit and subagent guide drops the delegation note', () => {
  assert.ok(ROUTING_GUIDE.length < 9000, String(ROUTING_GUIDE.length));
  assert.match(ROUTING_GUIDE, /## Subagents/);
  assert.doesNotMatch(SUBAGENT_GUIDE, /## Subagents/);
  assert.match(SUBAGENT_GUIDE, /debug_start/);
});
