// list_tests / run_tests: run each framework's own runner with machine-readable output, parse it,
// and return compact results. VS Code's Testing API cannot run other extensions' controllers.
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ListTestsParams, RunTestsParams, ToolResult } from '../../../shared/protocol.ts';
import { affectedTests } from '../tests/impact.ts';
import { runProcess, type ProcResult } from '../tests/proc.ts';
import { formatRun, locateInStack, parseJestJson, parseJUnit, parseTrx, stripAnsi, type RunSummary, type TestCaseResult } from '../tests/results.ts';
import { isInside, toAbsolute, toRelative } from '../util/paths.ts';
import { EXCLUDE_GLOB, UserError, type HandlerContext } from '../util/vsc.ts';

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_LISTED = 200;
const PY_TEST_GLOB = '**/{test_*.py,*_test.py}';
const JS_TEST_GLOBS = ['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', '**/{test,tests,__tests__}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'];
const JS_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

type JsRunner = 'vitest' | 'jest' | 'node-test';

type Job =
  | { kind: 'pytest'; cwd: string; targets: string[] }
  | { kind: 'dotnet'; project: string; classFilters: string[] }
  | { kind: JsRunner; cwd: string; targets: string[] };

// Only one test run at a time per window: runners compete for CPU and build outputs.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
}

// ---------- detection ----------

async function find(ctx: HandlerContext, glob: string, max = 2000): Promise<string[]> {
  return (await vscode.workspace.findFiles(new vscode.RelativePattern(ctx.folder, glob), EXCLUDE_GLOB, max)).map((u) => u.fsPath);
}

async function testProjects(ctx: HandlerContext): Promise<string[]> {
  const projects = await find(ctx, '**/*.csproj', 500);
  return projects.filter((p) => {
    try {
      return /Microsoft\.NET\.Test\.Sdk|<IsTestProject>\s*true|"xunit|"NUnit|"MSTest|Include="xunit|Include="NUnit|Include="MSTest/i.test(readFileSync(p, 'utf8'));
    } catch {
      return false;
    }
  });
}

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackage(dir: string): PackageJson | undefined {
  try {
    return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    return undefined;
  }
}

/** Nearest directory at or above `start` (and inside root) with a package.json. */
function nearestPackageDir(start: string, root: string): string | undefined {
  let dir = start;
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    if (!isInside(root, dir) || path.dirname(dir) === dir || path.resolve(dir) === path.resolve(root)) return undefined;
    dir = path.dirname(dir);
  }
}

function jsRunnerFor(pkgDir: string, hasTestFiles: boolean): JsRunner | undefined {
  const pkg = readPackage(pkgDir);
  if (!pkg) return undefined;
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const script = pkg.scripts?.test ?? '';
  if ('vitest' in deps || /\bvitest\b/.test(script)) return 'vitest';
  if ('jest' in deps || /\bjest\b/.test(script)) return 'jest';
  if (/node\s+(--[\w-]+\s+)*--test\b/.test(script) || hasTestFiles) return 'node-test';
  return undefined;
}

/** Resolves a package's CLI entry (its package.json `bin`) by walking up node_modules. */
function resolveBin(pkgDir: string, root: string, pkgName: string, binName: string): string | undefined {
  let dir = pkgDir;
  for (;;) {
    const manifest = path.join(dir, 'node_modules', pkgName, 'package.json');
    if (existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { bin?: string | Record<string, string> };
      const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[binName];
      // True on-disk casing: a lower-case drive letter makes vitest load itself twice on Windows.
      if (rel) return realpathSync.native(path.join(path.dirname(manifest), rel));
    }
    if (path.resolve(dir) === path.resolve(root) || path.dirname(dir) === dir) return undefined;
    dir = path.dirname(dir);
  }
}

async function pythonInterpreter(ctx: HandlerContext): Promise<string> {
  const ext = vscode.extensions.getExtension('ms-python.python');
  if (ext) {
    try {
      const api = (ext.isActive ? ext.exports : await ext.activate()) as {
        environments?: {
          getActiveEnvironmentPath?: (resource?: vscode.Uri) => { path?: string } | undefined;
          resolveEnvironment?: (env: unknown) => Promise<{ executable?: { uri?: vscode.Uri } } | undefined>;
        };
      };
      const envs = api?.environments;
      const active = envs?.getActiveEnvironmentPath?.(ctx.folder.uri);
      if (active?.path) {
        const resolved = await envs?.resolveEnvironment?.(active).catch(() => undefined);
        const exe = resolved?.executable?.uri?.fsPath ?? active.path;
        if (exe && existsSync(exe) && statSync(exe).isFile()) return exe;
      }
    } catch (err) {
      ctx.log.debug(`Python extension API unavailable: ${(err as Error).message}`);
    }
  }
  for (const venv of ['.venv', 'venv', 'env']) {
    const exe = process.platform === 'win32' ? path.join(ctx.root, venv, 'Scripts', 'python.exe') : path.join(ctx.root, venv, 'bin', 'python');
    if (existsSync(exe)) return exe;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

// ---------- changed files ----------

async function gitChangedFiles(ctx: HandlerContext): Promise<string[]> {
  const git = (args: string[]): Promise<ProcResult> => runProcess('git', args, { cwd: ctx.root, timeoutMs: 20000 });
  const top = await git(['rev-parse', '--show-toplevel']);
  if (top.code !== 0) throw new UserError('changed_only needs a git repository (git rev-parse failed).');
  const topDir = top.stdout.trim();
  const lists: string[] = [];
  const vsHead = await git(['diff', '--name-only', 'HEAD']);
  if (vsHead.code === 0) lists.push(vsHead.stdout);
  else {
    // No commits yet: use working-tree and staged changes.
    lists.push((await git(['diff', '--name-only'])).stdout, (await git(['diff', '--name-only', '--cached'])).stdout);
  }
  lists.push((await git(['ls-files', '--others', '--exclude-standard'])).stdout);
  const files = new Set<string>();
  for (const l of lists.join('\n').split(/\r?\n/)) if (l.trim()) files.add(path.resolve(topDir, l.trim()));
  return [...files].filter((f) => isInside(ctx.root, f));
}

const diskFs = {
  read: (p: string): string | undefined => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return undefined;
    }
  },
  exists: (p: string): boolean => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
};

// ---------- planning ----------

interface Plan {
  jobs: Job[];
  notes: string[];
}

async function planJobs(ctx: HandlerContext, params: { paths?: string[]; changed_only?: boolean }): Promise<Plan> {
  const notes: string[] = [];
  const root = ctx.root;
  const projects = await testProjects(ctx);
  const pyTests = await find(ctx, PY_TEST_GLOB, 2000);
  const jsTests = [...new Set((await Promise.all(JS_TEST_GLOBS.map((g) => find(ctx, g, 2000)))).flat())];
  const pytest: Job & { kind: 'pytest' } = { kind: 'pytest', cwd: root, targets: [] };
  const dotnet = new Map<string, Set<string>>();
  const js = new Map<string, { runner: JsRunner; targets: string[] }>();
  const addJs = (pkgDir: string, target?: string): void => {
    const runner = jsRunnerFor(pkgDir, jsTests.some((t) => isInside(pkgDir, t)));
    if (!runner) return;
    const entry = js.get(pkgDir) ?? { runner, targets: [] };
    if (target) entry.targets.push(target);
    js.set(pkgDir, entry);
  };
  let usePytest = false;

  if (params.paths?.length) {
    for (const p of params.paths) {
      const abs = toAbsolute(root, p);
      let isDir = false;
      try {
        isDir = statSync(abs).isDirectory();
      } catch {
        throw new UserError(`Path not found: ${p}`);
      }
      if (isDir) {
        if (pyTests.some((t) => isInside(abs, t))) {
          usePytest = true;
          pytest.targets.push(abs);
        }
        for (const proj of projects) if (isInside(abs, proj) || isInside(path.dirname(proj), abs)) dotnet.set(proj, dotnet.get(proj) ?? new Set());
        const pkgDir = nearestPackageDir(abs, root);
        if (pkgDir && jsTests.some((t) => isInside(abs, t))) addJs(pkgDir, isInside(pkgDir, abs) && pkgDir !== abs ? abs : undefined);
      } else if (/\.pyi?$/.test(abs)) {
        usePytest = true;
        pytest.targets.push(abs);
      } else if (/\.csproj$/i.test(abs)) {
        dotnet.set(abs, dotnet.get(abs) ?? new Set());
      } else if (/\.cs$/i.test(abs)) {
        const proj = projects.find((pr) => isInside(path.dirname(pr), abs));
        if (!proj) throw new UserError(`${p} is not inside a .NET test project.`);
        const set = dotnet.get(proj) ?? new Set<string>();
        set.add(path.basename(abs, '.cs'));
        dotnet.set(proj, set);
      } else if (JS_EXT.test(abs)) {
        const pkgDir = nearestPackageDir(path.dirname(abs), root);
        if (!pkgDir) throw new UserError(`No package.json found above ${p}.`);
        addJs(pkgDir, abs);
      } else {
        throw new UserError(`Don't know which test runner handles ${p}.`);
      }
    }
  } else if (params.changed_only) {
    const changed = await gitChangedFiles(ctx);
    if (changed.length === 0) return { jobs: [], notes: ['No changed files (git) in this workspace.'] };
    const pyAffected = affectedTests(pyTests, changed.filter((f) => /\.pyi?$/.test(f)), root, diskFs);
    const jsAffected = affectedTests(jsTests, changed.filter((f) => JS_EXT.test(f)), root, diskFs);
    if (pyAffected.length) {
      usePytest = true;
      pytest.targets.push(...pyAffected);
    }
    for (const t of jsAffected) {
      const pkgDir = nearestPackageDir(path.dirname(t), root);
      if (pkgDir) addJs(pkgDir, t);
    }
    const csChanged = changed.filter((f) => /\.(cs|csproj|props|targets)$/i.test(f));
    // C#: project granularity. A test project runs when any C# file in it or in a project it may reference changed.
    if (csChanged.length) for (const proj of projects) dotnet.set(proj, new Set());
    const shown = changed.slice(0, 10).map((f) => toRelative(root, f));
    notes.push(
      `changed_only: ${changed.length} changed file${changed.length === 1 ? '' : 's'} (${shown.join(', ')}${changed.length > 10 ? ', …' : ''}); affected test files: ${
        [...pyAffected, ...jsAffected].map((f) => toRelative(root, f)).join(', ') || 'none'
      }${csChanged.length && projects.length ? '; C# test projects: all (C# changes)' : ''}`,
    );
  } else {
    usePytest = pyTests.length > 0;
    for (const proj of projects) dotnet.set(proj, new Set());
    if (existsSync(path.join(root, 'package.json'))) addJs(root);
  }

  const jobs: Job[] = [];
  if (usePytest) jobs.push(pytest);
  for (const [project, classes] of dotnet) jobs.push({ kind: 'dotnet', project, classFilters: [...classes] });
  for (const [cwd, { runner, targets }] of js) jobs.push({ kind: runner, cwd, targets });
  return { jobs, notes };
}

// ---------- running ----------

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'claude-bridge-tests-'));
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tail(text: string, n: number): string {
  return stripAnsi(text)
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-n)
    .join('\n');
}

function streamTo(ctx: HandlerContext, label: string): (line: string) => void {
  return (line) => {
    if (line.trim()) ctx.log.info(`[${label}] ${stripAnsi(line)}`);
  };
}

function timeoutNote(r: ProcResult, label: string, timeoutMs: number): string[] {
  return r.timedOut ? [`${label} timed out after ${Math.round(timeoutMs / 1000)} s and was stopped.`] : [];
}

async function runPytest(ctx: HandlerContext, job: Job & { kind: 'pytest' }, names: string[] | undefined, timeoutMs: number): Promise<RunSummary> {
  const python = await pythonInterpreter(ctx);
  const dir = tempDir();
  const xml = path.join(dir, 'pytest.xml');
  try {
    const nodeIds = (names ?? []).filter((n) => n.includes('::'));
    const plain = (names ?? []).filter((n) => !n.includes('::'));
    const args = ['-m', 'pytest', '-p', 'no:cacheprovider', '-o', 'junit_family=xunit1', `--junitxml=${xml}`, '--tb=short', '-q', '--color=no'];
    if (plain.length) args.push('-k', plain.join(' or '));
    args.push(...job.targets.map((t) => toRelative(job.cwd, t)), ...nodeIds);
    ctx.log.info(`[pytest] ${python} ${args.join(' ')}`);
    const r = await runProcess(python, args, { cwd: job.cwd, timeoutMs, onLine: streamTo(ctx, 'pytest'), env: { PYTHONDONTWRITEBYTECODE: '1' } });
    const errors = timeoutNote(r, 'pytest', timeoutMs);
    const out = r.stdout + r.stderr;
    if (/No module named pytest/.test(out)) {
      errors.push(`pytest is not installed for ${python}. Install it (python -m pip install pytest) or select another interpreter in VS Code.`);
    }
    let cases: TestCaseResult[] = [];
    if (existsSync(xml)) {
      cases = parseJUnit(readFileSync(xml, 'utf8')).map((c) => {
        // Point failures at the failing line from the traceback; junit `line` is the 0-based def line.
        const loc = c.status === 'failed' && c.stack ? locateInStack(c.stack, job.cwd) : undefined;
        return { ...c, name: c.file ? `${c.file.replace(/\\/g, '/')}::${c.name.split('::').pop()}` : c.name, line: loc?.line ?? (c.line !== undefined ? c.line + 1 : undefined) };
      });
    }
    if (r.code === 5) errors.push('No tests were collected.');
    else if (r.code !== null && r.code > 1 && cases.length === 0 && !errors.length) errors.push(tail(out, 15) || `pytest exited with code ${r.code}.`);
    return { runner: 'pytest', cases, errors, durationMs: r.durationMs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function dotnetFilter(classes: string[], names: string[] | undefined): string | undefined {
  const cls = classes.map((c) => `FullyQualifiedName~${c}`).join('|');
  const nm = (names ?? []).map((n) => `FullyQualifiedName~${n}`).join('|');
  if (cls && nm) return `(${cls})&(${nm})`;
  return cls || nm || undefined;
}

function buildErrors(output: string): string[] {
  const seen = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(.*?\(\d+,\d+\)): error (\w+): (.*?)(\s+\[[^\]]+\])?\s*$/.exec(line);
    if (m) seen.add(`${m[1]}: error ${m[2]}: ${m[3]}`);
  }
  return [...seen];
}

async function runDotnet(ctx: HandlerContext, job: Job & { kind: 'dotnet' }, names: string[] | undefined, timeoutMs: number): Promise<RunSummary> {
  const dir = tempDir();
  try {
    const args = ['test', job.project, '--nologo', '--logger', 'trx;LogFileName=results.trx', '--results-directory', dir];
    const filter = dotnetFilter(job.classFilters, names);
    if (filter) args.push('--filter', filter);
    ctx.log.info(`[dotnet] dotnet ${args.join(' ')}`);
    const r = await runProcess('dotnet', args, { cwd: path.dirname(job.project), timeoutMs, onLine: streamTo(ctx, 'dotnet'), env: { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' } });
    const errors = timeoutNote(r, 'dotnet test', timeoutMs);
    const trx = path.join(dir, 'results.trx');
    let cases: TestCaseResult[] = [];
    if (existsSync(trx)) cases = parseTrx(readFileSync(trx, 'utf8'));
    else if (r.code !== 0) {
      const be = buildErrors(r.stdout + r.stderr).map((e) => e.replace(/^(.*?)\(/, (_m, f: string) => `${toRelative(ctx.root, f.trim())}(`));
      errors.push(...(be.length ? ['Build failed:', ...be.slice(0, 20)] : [tail(r.stdout + r.stderr, 15)]));
    }
    return { runner: `dotnet test ${toRelative(ctx.root, job.project)}`, cases, errors, durationMs: r.durationMs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Files node --test would pick by default under `dir` (its documented name patterns, plus .ts). */
function nodeTestFilesIn(dir: string): string[] {
  const out: string[] = [];
  const isTestName = (name: string, inTestDir: boolean): boolean =>
    /\.(c|m)?[jt]s$/.test(name) && (inTestDir || /(^|[.\-_])test([.\-_]|\.(c|m)?[jt]s$)/.test(name) || /^test\.(c|m)?[jt]s$/.test(name));
  const walk = (d: string, inTestDir: boolean): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, inTestDir || e.name === 'test');
      else if (isTestName(e.name, inTestDir)) out.push(p);
    }
  };
  walk(dir, path.basename(dir) === 'test');
  return out.sort();
}

function missingBin(name: string, cwd: string, root: string): RunSummary {
  return { runner: name, cases: [], errors: [`${name} is listed in ${toRelative(root, path.join(cwd, 'package.json'))} but not installed. Run npm install.`] };
}

async function runJs(ctx: HandlerContext, job: Job & { kind: JsRunner }, names: string[] | undefined, timeoutMs: number): Promise<RunSummary> {
  const dir = tempDir();
  const env = { FORCE_COLOR: '0', NO_COLOR: '1', CI: '1' };
  const targets = job.targets.map((t) => toRelative(job.cwd, t));
  const pattern = names?.length ? names.map(escapeRegex).join('|') : undefined;
  const label = toRelative(ctx.root, job.cwd) === '.' ? job.kind : `${job.kind} (${toRelative(ctx.root, job.cwd)})`;
  try {
    if (job.kind === 'vitest' || job.kind === 'jest') {
      const bin = job.kind === 'vitest' ? resolveBin(job.cwd, ctx.root, 'vitest', 'vitest') : resolveBin(job.cwd, ctx.root, 'jest', 'jest');
      if (!bin) return missingBin(job.kind, job.cwd, ctx.root);
      const out = path.join(dir, 'report.json');
      const args =
        job.kind === 'vitest'
          ? [bin, 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${out}`, ...(pattern ? ['-t', pattern] : []), ...targets]
          : [bin, '--json', `--outputFile=${out}`, '--testLocationInResults', '--ci', ...(pattern ? ['-t', pattern] : []), ...targets];
      ctx.log.info(`[${job.kind}] node ${args.join(' ')}`);
      const r = await runProcess('node', args, { cwd: job.cwd, timeoutMs, onLine: streamTo(ctx, job.kind), env });
      const errors = timeoutNote(r, job.kind, timeoutMs);
      let cases: TestCaseResult[] = [];
      if (existsSync(out)) {
        const parsed = parseJestJson(readFileSync(out, 'utf8'));
        cases = parsed.cases.map((c) => ({ ...c, file: c.file ? toRelative(ctx.root, c.file) : undefined }));
        errors.push(...parsed.errors.map((e) => e.replace(job.cwd, '').replace(/^[\\/]/, '')));
      } else if (r.code !== 0) errors.push(tail(r.stdout + r.stderr, 15) || `${job.kind} exited with code ${r.code}.`);
      return { runner: label, cases, errors, durationMs: r.durationMs };
    }
    // node:test
    const xml = path.join(dir, 'node.xml');
    const args = ['--test', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=junit', `--test-reporter-destination=${xml}`];
    if (pattern) args.push(`--test-name-pattern=${pattern}`);
    // node --test treats every positional argument as a file, so expand folders into their test files.
    const files = job.targets.flatMap((t) => (isDirectory(t) ? nodeTestFilesIn(t) : [t])).map((t) => toRelative(job.cwd, t));
    if (job.targets.length && files.length === 0) return { runner: label, cases: [], errors: ['No node:test files found in the given paths (*.test.js/.ts, *-test.*, *_test.*, test-*.*, or files under test/).'] };
    args.push(...files);
    ctx.log.info(`[node-test] node ${args.join(' ')}`);
    const r = await runProcess('node', args, { cwd: job.cwd, timeoutMs, onLine: streamTo(ctx, 'node-test'), env });
    const errors = timeoutNote(r, 'node --test', timeoutMs);
    let cases: TestCaseResult[] = [];
    if (existsSync(xml)) {
      // node's junit output also contains suite wrappers as testcases only for leaf tests; keep all.
      cases = parseJUnit(readFileSync(xml, 'utf8'));
    } else if (r.code !== 0) errors.push(tail(r.stdout + r.stderr, 15));
    return { runner: label, cases, errors, durationMs: r.durationMs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function timeoutOf(p: { timeout_ms?: number }): number {
  return Math.max(10_000, Math.min(p.timeout_ms ?? DEFAULT_TIMEOUT_MS, 60 * 60 * 1000));
}

/**
 * Test files (and, for C#, test projects) that may be affected by changes to `changedAbs`:
 * changed test files themselves, JS/Python tests that import them, and every .NET test project
 * when a C# file changed. Absolute paths.
 */
export async function affectedTestFiles(ctx: HandlerContext, changedAbs: string[]): Promise<string[]> {
  const pyTests = await find(ctx, PY_TEST_GLOB, 2000);
  const jsTests = [...new Set((await Promise.all(JS_TEST_GLOBS.map((g) => find(ctx, g, 2000)))).flat())];
  const out = [
    ...affectedTests(pyTests, changedAbs.filter((f) => /\.pyi?$/.test(f)), ctx.root, diskFs),
    ...affectedTests(jsTests, changedAbs.filter((f) => JS_EXT.test(f)), ctx.root, diskFs),
  ];
  if (changedAbs.some((f) => /\.cs$/i.test(f))) out.push(...(await testProjects(ctx)));
  return [...new Set(out)];
}

export function testTimeoutMs(p: { timeout_ms?: number }): number {
  return timeoutOf(p);
}

export function runTests(ctx: HandlerContext, params: RunTestsParams): Promise<ToolResult> {
  return exclusive(async () => {
    const timeoutMs = timeoutOf(params);
    const plan = await planJobs(ctx, params);
    if (plan.jobs.length === 0) {
      const why = plan.notes.length ? plan.notes.join('\n') : 'No tests found: looked for pytest tests (test_*.py), .NET test projects, and vitest/jest/node:test via package.json.';
      return { text: params.changed_only ? `${why}\nNo tests affected.` : why };
    }
    const started = Date.now();
    ctx.log.info(`run_tests: ${plan.jobs.length} job(s)`);
    const sections: string[] = [...plan.notes];
    for (const job of plan.jobs) {
      const remaining = Math.max(10_000, timeoutMs - (Date.now() - started));
      const summary =
        job.kind === 'pytest' ? await runPytest(ctx, job, params.names, remaining) : job.kind === 'dotnet' ? await runDotnet(ctx, job, params.names, remaining) : await runJs(ctx, job, params.names, remaining);
      sections.push(formatRun(summary, ctx.root));
    }
    ctx.log.info(`run_tests finished in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return { text: sections.join('\n\n') };
  });
}

// ---------- listing ----------

function groupLines(items: { group: string; name: string }[]): string[] {
  const groups = new Map<string, string[]>();
  for (const it of items) groups.set(it.group, [...(groups.get(it.group) ?? []), it.name]);
  return [...groups].map(([g, names]) => `  ${g}: ${names.join(', ')}`);
}

async function listPytest(ctx: HandlerContext, job: Job & { kind: 'pytest' }, timeoutMs: number): Promise<string> {
  const python = await pythonInterpreter(ctx);
  const args = ['-m', 'pytest', '--collect-only', '-q', '-p', 'no:cacheprovider', '--color=no', ...job.targets.map((t) => toRelative(job.cwd, t))];
  const r = await runProcess(python, args, { cwd: job.cwd, timeoutMs, env: { PYTHONDONTWRITEBYTECODE: '1' } });
  const ids = r.stdout.split(/\r?\n/).filter((l) => l.includes('::')).map((l) => l.trim());
  if (!ids.length) return `pytest: no tests collected\n${tail(r.stdout + r.stderr, 10)}`;
  const items = ids.map((id) => ({ group: id.split('::')[0], name: id.split('::').slice(1).join('::') }));
  return `pytest (${ids.length} tests, run by node id e.g. names: ["${ids[0]}"]):\n${groupLines(items.slice(0, MAX_LISTED)).join('\n')}${ids.length > MAX_LISTED ? `\n  … ${ids.length - MAX_LISTED} more` : ''}`;
}

async function listDotnet(ctx: HandlerContext, job: Job & { kind: 'dotnet' }, timeoutMs: number): Promise<string> {
  const r = await runProcess('dotnet', ['test', job.project, '--list-tests', '--nologo'], { cwd: path.dirname(job.project), timeoutMs, env: { DOTNET_NOLOGO: '1' } });
  const lines = r.stdout.split(/\r?\n/);
  const start = lines.findIndex((l) => /The following Tests are available/i.test(l));
  const label = `dotnet ${toRelative(ctx.root, job.project)}`;
  if (start < 0) {
    const be = buildErrors(r.stdout + r.stderr);
    return `${label}: could not list tests\n${be.length ? be.slice(0, 10).join('\n') : tail(r.stdout + r.stderr, 10)}`;
  }
  const names = [...new Set(lines.slice(start + 1).map((l) => l.trim()).filter((l) => l && !/^(Test run|Total|Passed|Failed)/.test(l)))];
  const items = names.map((n) => {
    const base = n.replace(/\(.*\)$/, '');
    const i = base.lastIndexOf('.');
    return { group: i > 0 ? base.slice(0, i) : '(global)', name: n.slice(i + 1) };
  });
  return `${label} (${names.length} tests):\n${groupLines(items.slice(0, MAX_LISTED)).join('\n')}${names.length > MAX_LISTED ? `\n  … ${names.length - MAX_LISTED} more` : ''}`;
}

async function listJs(ctx: HandlerContext, job: Job & { kind: JsRunner }, timeoutMs: number): Promise<string> {
  const label = toRelative(ctx.root, job.cwd) === '.' ? job.kind : `${job.kind} (${toRelative(ctx.root, job.cwd)})`;
  const targets = job.targets.map((t) => toRelative(job.cwd, t));
  if (job.kind === 'vitest') {
    const bin = resolveBin(job.cwd, ctx.root, 'vitest', 'vitest');
    if (!bin) return missingBin('vitest', job.cwd, ctx.root).errors[0];
    const r = await runProcess('node', [bin, 'list', '--json', ...targets], { cwd: job.cwd, timeoutMs, env: { NO_COLOR: '1', CI: '1' } });
    const start = r.stdout.indexOf('[');
    try {
      const items = (JSON.parse(r.stdout.slice(start)) as { name: string; file: string }[]).map((t) => ({ group: toRelative(ctx.root, t.file), name: t.name }));
      return `${label} (${items.length} tests):\n${groupLines(items.slice(0, MAX_LISTED)).join('\n')}${items.length > MAX_LISTED ? `\n  … ${items.length - MAX_LISTED} more` : ''}`;
    } catch {
      return `${label}: could not list tests\n${tail(r.stdout + r.stderr, 10)}`;
    }
  }
  // jest --listTests and node:test only know files.
  let files: string[];
  if (job.kind === 'jest') {
    const bin = resolveBin(job.cwd, ctx.root, 'jest', 'jest');
    if (!bin) return missingBin('jest', job.cwd, ctx.root).errors[0];
    const r = await runProcess('node', [bin, '--listTests', ...targets], { cwd: job.cwd, timeoutMs, env: { NO_COLOR: '1' } });
    files = r.stdout.split(/\r?\n/).filter((l) => JS_EXT.test(l.trim())).map((l) => l.trim());
  } else {
    files = (await Promise.all(JS_TEST_GLOBS.map((g) => find(ctx, g)))).flat().filter((f) => isInside(job.cwd, f) && (!job.targets.length || job.targets.some((t) => isInside(t, f) || t === f)));
  }
  const rels = [...new Set(files.map((f) => toRelative(ctx.root, f)))].sort();
  return `${label} (${rels.length} test files; this runner lists files, not individual tests):\n${rels.slice(0, MAX_LISTED).map((f) => `  ${f}`).join('\n')}`;
}

export function listTests(ctx: HandlerContext, params: ListTestsParams): Promise<ToolResult> {
  return exclusive(async () => {
    const timeoutMs = timeoutOf(params);
    const plan = await planJobs(ctx, { paths: params.paths });
    if (plan.jobs.length === 0) return { text: 'No tests found: looked for pytest tests (test_*.py), .NET test projects, and vitest/jest/node:test via package.json.' };
    const out: string[] = [];
    for (const job of plan.jobs) {
      out.push(job.kind === 'pytest' ? await listPytest(ctx, job, timeoutMs) : job.kind === 'dotnet' ? await listDotnet(ctx, job, timeoutMs) : await listJs(ctx, job, timeoutMs));
    }
    return { text: out.join('\n\n') };
  });
}
