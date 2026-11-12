import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRIDGE_MARKER, buildLaunchConfig, cleanFrameName, describeStop, entryStopKey, isEntryStop, isInternalFrame, isOutputNoise, pickExceptionFilters, dllFromBuildOutput, formatVariable, isInterestingScope, launchKindFor, truncate } from '../extension/src/debug/model.ts';

test('launchKindFor maps file types to debuggers', () => {
  assert.equal(launchKindFor('a/b.py'), 'python');
  assert.equal(launchKindFor('x.ts'), 'node');
  assert.equal(launchKindFor('x.mjs'), 'node');
  assert.equal(launchKindFor('App.csproj'), 'csharp');
  assert.equal(launchKindFor('Program.cs'), 'csharp');
  assert.equal(launchKindFor('README.md'), undefined);
});

test('buildLaunchConfig produces adapter-specific configs with the bridge marker', () => {
  const base = { program: '/w/app.py', args: ['--x'], cwd: '/w', stopOnEntry: true };
  const py = buildLaunchConfig('python', base);
  assert.equal(py.type, 'debugpy');
  assert.equal(py.stopOnEntry, true);
  assert.equal(py.console, 'internalConsole');
  assert.equal(py[BRIDGE_MARKER], true);

  const node = buildLaunchConfig('node', { ...base, program: '/w/a.ts', nodeRuntimeArgs: ['--import', 'tsx'] });
  assert.equal(node.type, 'node');
  assert.deepEqual(node.runtimeArgs, ['--import', 'tsx']);
  assert.deepEqual(node.skipFiles, ['<node_internals>/**']);

  const cs = buildLaunchConfig('csharp', { ...base, program: '/w/bin/App.dll' });
  assert.equal(cs.type, 'coreclr');
  assert.equal(cs.stopAtEntry, true);
  assert.equal(cs.name, 'Claude: App.dll');
});

test('dllFromBuildOutput finds the last produced assembly', () => {
  const out = `  Determining projects to restore...\n  Lib -> D:\\w\\lib\\bin\\Debug\\net10.0\\Lib.dll\n  DebugDemo -> D:\\w\\bin\\Debug\\net10.0\\DebugDemo.dll\n\nBuild succeeded.`;
  assert.equal(dllFromBuildOutput(out), 'D:\\w\\bin\\Debug\\net10.0\\DebugDemo.dll');
  assert.equal(dllFromBuildOutput('Build FAILED.'), undefined);
});

test('truncate collapses newlines and caps at 200 chars', () => {
  assert.equal(truncate('a\n  b'), 'a b');
  const long = truncate('x'.repeat(500));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('…'));
});

test('formatVariable and scope filtering', () => {
  assert.equal(formatVariable({ name: 'total', value: '3', type: 'int', variablesReference: 0 }, '  '), '  total: int = 3');
  assert.equal(formatVariable({ name: 'x', value: '1', variablesReference: 0 }, ''), 'x = 1');
  assert.ok(isInterestingScope({ name: 'Locals', variablesReference: 1 }));
  assert.ok(isInterestingScope({ name: 'Local', variablesReference: 1 }));
  assert.ok(!isInterestingScope({ name: 'Globals', variablesReference: 2 }));
  assert.ok(!isInterestingScope({ name: 'Script', variablesReference: 3 }));
  assert.ok(!isInterestingScope({ name: 'Registers', variablesReference: 4, expensive: true }));
});

test('C# names: type suffix stripped from variables, frame names shortened', () => {
  assert.equal(formatVariable({ name: 'total [int]', value: '3', type: 'int', variablesReference: 0 }, ''), 'total: int = 3');
  assert.equal(cleanFrameName('DebugDemo.dll!Program.<Main>$.__Accumulate|0_0(int[] values) Line 6'), 'Program.Accumulate(int[] values)');
  assert.equal(cleanFrameName('App.dll!Ns.Svc.Run() Line 12'), 'Ns.Svc.Run()');
  assert.equal(cleanFrameName('accumulate'), 'accumulate');
});

test('output noise filter drops debugger chatter but keeps program output', () => {
  assert.ok(isOutputNoise("DebugDemo.dll (46332): Loaded 'C:\\x\\System.Threading.dll'. Skipped loading symbols."));
  assert.ok(isOutputNoise('Debugger attached.'));
  assert.ok(isOutputNoise('Waiting for the debugger to disconnect...'));
  assert.ok(!isOutputNoise('result=10'));
  assert.ok(isOutputNoise('-'.repeat(78)));
  assert.ok(isOutputNoise('You may only use the Microsoft Visual Studio .NET/C/C++ Debugger (vsdbg) with'));
  assert.ok(isOutputNoise('develop and test your applications.'));
  assert.ok(!isOutputNoise("Exception thrown: 'System.FormatException' in System.Private.CoreLib.dll"));
  assert.ok(!isOutputNoise("The program '[46332] DebugDemo.dll' has exited with code 0 (0x0)."));
});

test('TypeScript without tsx disables source maps so breakpoints bind to the .ts file', () => {
  const base = { program: '/w/a.ts', args: [], cwd: '/w', stopOnEntry: false };
  assert.equal(buildLaunchConfig('node', base).sourceMaps, false);
  assert.equal(buildLaunchConfig('node', { ...base, nodeRuntimeArgs: ['--import', 'tsx'] }).sourceMaps, undefined);
  assert.equal(buildLaunchConfig('node', { ...base, program: '/w/a.js' }).sourceMaps, undefined);
});

test('isInternalFrame hides runtime frames only', () => {
  assert.ok(isInternalFrame({ id: 1, name: 'ModuleJob.run', source: { path: '<node_internals>/internal/modules/esm/module_job' }, line: 343, column: 1 }));
  assert.ok(isInternalFrame({ id: 2, name: 'await', line: 0, column: 0 }));
  assert.ok(!isInternalFrame({ id: 3, name: 'main', source: { path: 'D:\\w\\src\\a.ts' }, line: 11, column: 3 }));
});

test('pickExceptionFilters maps modes onto each adapter\'s filters', () => {
  const debugpy = [{ filter: 'raised', label: 'Raised Exceptions' }, { filter: 'uncaught', label: 'Uncaught Exceptions' }, { filter: 'userUnhandled', label: 'User Uncaught Exceptions' }];
  const jsDebug = [{ filter: 'all', label: 'Caught Exceptions' }, { filter: 'uncaught', label: 'Uncaught Exceptions' }];
  const vsdbg = [{ filter: 'all', label: 'All Exceptions' }, { filter: 'user-unhandled', label: 'User-Unhandled Exceptions' }];
  assert.deepEqual(pickExceptionFilters(debugpy, 'uncaught'), ['uncaught']);
  assert.deepEqual(pickExceptionFilters(debugpy, 'all'), ['raised', 'uncaught']);
  assert.deepEqual(pickExceptionFilters(jsDebug, 'uncaught'), ['uncaught']);
  assert.deepEqual(pickExceptionFilters(jsDebug, 'all'), ['all', 'uncaught']);
  assert.deepEqual(pickExceptionFilters(vsdbg, 'uncaught'), ['user-unhandled']);
  assert.deepEqual(pickExceptionFilters(vsdbg, 'all'), ['all', 'user-unhandled']);
  assert.deepEqual(pickExceptionFilters(vsdbg, 'none'), []);
  assert.deepEqual(pickExceptionFilters([], 'uncaught'), []);
});

test('entryStopKey and isEntryStop', () => {
  assert.equal(entryStopKey('debugpy'), 'stopOnEntry');
  assert.equal(entryStopKey('node'), 'stopOnEntry');
  assert.equal(entryStopKey('pwa-node'), 'stopOnEntry');
  assert.equal(entryStopKey('coreclr'), 'stopAtEntry');
  assert.equal(entryStopKey('cppdbg'), undefined);
  assert.ok(isEntryStop({ reason: 'entry' }));
  assert.ok(isEntryStop({ reason: 'pause', description: 'Paused on entry' }));
  assert.ok(!isEntryStop({ reason: 'breakpoint' }));
});

test('describeStop includes extra text only when informative', () => {
  assert.equal(describeStop({ reason: 'breakpoint', description: 'Breakpoint' }), 'breakpoint');
  assert.equal(describeStop({ reason: 'exception', text: 'ZeroDivisionError' }), 'exception (ZeroDivisionError)');
  assert.equal(describeStop({}), 'unknown');
});
