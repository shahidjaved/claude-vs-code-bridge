import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchCommand, splitSegments, tokenize } from '../hooks-src/commandMatcher.ts';

const tool = (cmd: string): string | undefined => matchCommand(cmd)?.tool.replace(/^.*__/, '');

test('tokenize and split honour quotes', () => {
  assert.deepEqual(tokenize(`rg "foo bar" -g '*.ts'`), ['rg', 'foo bar', '-g', '*.ts']);
  assert.deepEqual(splitSegments(`echo "a|b" | grep x && ls; pwd`), ['echo "a|b"', 'grep x', 'ls', 'pwd']);
});

test('type-check / lint commands go to get_diagnostics', () => {
  for (const cmd of [
    'npx tsc --noEmit',
    'tsc --noEmit -p tsconfig.json',
    'pnpm exec tsc --noEmit',
    'npx eslint src',
    'eslint .',
    'pyright',
    'basedpyright src',
    'mypy .',
    'python -m mypy app',
    'uv run mypy app',
    'ruff check .',
    'cd src && npx tsc --noEmit',
  ]) {
    assert.equal(tool(cmd), 'get_diagnostics', cmd);
    assert.equal(matchCommand(cmd)?.hint, undefined, cmd);
  }
});

test('plain dotnet build only hints at get_diagnostics (C# analysis may be open-files only)', () => {
  for (const cmd of ['dotnet build', 'dotnet build MyApp.sln', 'cd src && dotnet build']) {
    const r = matchCommand(cmd);
    assert.equal(r?.tool.replace(/^.*__/, ''), 'get_diagnostics', cmd);
    assert.equal(r?.hint, true, cmd);
  }
  // A blocking segment still wins over the dotnet build hint.
  assert.equal(matchCommand('dotnet build && npx tsc --noEmit')?.hint, undefined);
});

test('builds that produce output and fixers are allowed', () => {
  for (const cmd of [
    'npx tsc',
    'tsc -p tsconfig.build.json',
    'eslint --fix src',
    'ruff check --fix .',
    'ruff format .',
    'dotnet build -c Release',
    'dotnet build --configuration Release',
    'dotnet build -o out',
    'dotnet publish',
    'dotnet run',
    'npm run build',
  ]) {
    assert.equal(tool(cmd), undefined, cmd);
  }
});

test('identifier searches go to find_symbol', () => {
  for (const cmd of [
    'grep -rn UserService .',
    'grep -r "get_user" src',
    'grep -R --include=*.py get_user .',
    'rg UserService',
    'rg -n "parseConfig" src',
    'rg -t py get_user',
    'rg -e UserService.get_user',
    'git grep -n Calculator',
    'findstr /s /n Calculator *.cs',
    'Get-ChildItem -Recurse -Filter *.cs | Select-String -Pattern "Calculator"',
    'Select-String -Path src\\*.ts -Pattern parseConfig -Recurse',
    'rg "\\bUserService\\b"',
  ]) {
    assert.equal(tool(cmd), 'find_symbol', cmd);
  }
});

test('plain-text searches are allowed', () => {
  for (const cmd of [
    'grep -rn "connection refused" logs',
    'rg "TODO: fix"',
    'rg "error: .*timeout"',
    'grep foo file.txt',
    'ps aux | grep node',
    'rg --files',
    'rg UserService app.log',
    'Select-String -Path app.log -Pattern Calculator',
    'git log --grep Calculator',
    'rg ab',
    'grep -rn "max_connections =" config',
  ]) {
    assert.equal(tool(cmd), undefined, cmd);
  }
});

test('in-place renames go to rename_symbol', () => {
  for (const cmd of [
    "sed -i 's/get_user/fetch_user/g' a.py b.py",
    "sed -i '' 's/\\bUserService\\b/AccountService/g' src/*.py",
    "find . -name '*.ts' | xargs sed -i 's/parseConfig/loadConfig/g'",
    "perl -pi -e 's/OldName/NewName/g' *.cs",
    "Get-ChildItem -Recurse *.cs | ForEach-Object { (Get-Content $_) -replace 'OldName','NewName' | Set-Content $_ }",
  ]) {
    assert.equal(tool(cmd), 'rename_symbol', cmd);
  }
});

test('non-identifier edits are allowed', () => {
  for (const cmd of ["sed -i 's/version: .*/version: 2/' config.yml", "sed 's/foo/bar/' a.txt", "sed -n '1,20p' a.py"]) {
    assert.equal(tool(cmd), undefined, cmd);
  }
});

test('test runner commands go to run_tests', () => {
  for (const cmd of [
    'pytest',
    'pytest -x tests/test_calc.py',
    'python -m pytest -q',
    'uv run pytest',
    '.venv/Scripts/python.exe -m pytest',
    'dotnet test',
    'dotnet test MyApp.Tests/MyApp.Tests.csproj --filter Name~Add',
    'npx vitest run',
    'npx vitest run src/math.test.ts',
    'npx jest src',
    'node --test',
    'node --test test/',
    'npm test',
    'npm run test',
    'yarn test',
    'pnpm test',
    'cd app && npm test',
  ]) {
    assert.equal(tool(cmd), 'run_tests', cmd);
  }
});

test('coverage, watch, listing and other scripts are allowed', () => {
  for (const cmd of [
    'pytest --cov=app',
    'pytest --collect-only',
    'dotnet test --list-tests',
    'npx vitest --coverage',
    'npx vitest watch',
    'npx jest --watch',
    'npx jest --coverage',
    'node --test --experimental-test-coverage',
    'node app.js',
    'npm run test:e2e',
    'npm test -- --coverage --watch extra',
    'npm install',
  ]) {
    assert.equal(tool(cmd), undefined, cmd);
  }
});

test('escape hatch always allows', () => {
  assert.equal(tool('npx tsc --noEmit # bridge:allow'), undefined);
  assert.equal(tool('rg UserService # bridge:allow'), undefined);
});

test('reason names the replacement tool', () => {
  const r = matchCommand('npx tsc --noEmit');
  assert.match(r?.reason ?? '', /mcp__plugin_vscode-bridge_vscode__get_diagnostics/);
  assert.match(r?.reason ?? '', /bridge:allow/);
});
