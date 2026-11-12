// Test result model, report parsers (JUnit XML, TRX, Jest/Vitest JSON) and the compact formatter.
// Pure: no vscode imports, so everything here is unit-tested directly.
import { toRelative } from '../util/paths.ts';
import { child, findAll, parseXml } from './xml.ts';

export type TestStatus = 'passed' | 'failed' | 'skipped';

export interface TestCaseResult {
  name: string;
  status: TestStatus;
  file?: string;
  line?: number;
  message?: string;
  stack?: string;
  durationMs?: number;
}

export interface RunSummary {
  runner: string;
  cases: TestCaseResult[];
  /** Problems that are not individual test failures: build errors, collection errors, crashes. */
  errors: string[];
  durationMs?: number;
}

export const STACK_LINES = 15;

const STACK_NOISE = /\(node:|\bnode:internal\b|node_modules[\\/]|site-packages[\\/]|\bat System\.(Reflection|RuntimeMethodHandle)\b|\bat async startSubtest|\(<anonymous>\)$/;

// ---------- JUnit XML (pytest --junitxml, node --test-reporter=junit) ----------

export function parseJUnit(xml: string): TestCaseResult[] {
  const doc = parseXml(xml);
  return findAll(doc, 'testcase').map((tc) => {
    const failure = child(tc, 'failure') ?? child(tc, 'error');
    const skipped = child(tc, 'skipped');
    const classname = tc.attrs.classname ?? '';
    const name = tc.attrs.name ?? '?';
    const result: TestCaseResult = {
      // pytest: classname "test_calc" or "tests.test_calc.TestX"; node: classname is "test".
      name: classname && classname !== 'test' ? `${classname}::${name}` : name,
      status: failure ? 'failed' : skipped ? 'skipped' : 'passed',
      durationMs: tc.attrs.time ? Math.round(Number(tc.attrs.time) * 1000) : undefined,
    };
    if (tc.attrs.file) result.file = tc.attrs.file;
    if (tc.attrs.line && Number.isFinite(Number(tc.attrs.line))) result.line = Number(tc.attrs.line);
    if (failure) {
      const text = failure.text.trim();
      result.message = (failure.attrs.message ?? '').trim() || firstLine(text);
      result.stack = text;
    } else if (skipped) {
      result.message = skipped.attrs.message;
    }
    return result;
  });
}

// ---------- TRX (dotnet test --logger trx) ----------

export function parseTrx(xml: string): TestCaseResult[] {
  const doc = parseXml(xml);
  return findAll(doc, 'UnitTestResult').map((r) => {
    const outcome = (r.attrs.outcome ?? '').toLowerCase();
    const status: TestStatus = outcome === 'passed' ? 'passed' : outcome === 'failed' || outcome === 'error' || outcome === 'timeout' ? 'failed' : 'skipped';
    const err = findAll(r, 'ErrorInfo')[0];
    const message = err ? (child(err, 'Message')?.text ?? '').trim() : undefined;
    const stack = err ? (child(err, 'StackTrace')?.text ?? '').trim() : undefined;
    return {
      name: r.attrs.testName ?? '?',
      status,
      message: message || undefined,
      stack: stack || undefined,
      durationMs: r.attrs.duration ? durationToMs(r.attrs.duration) : undefined,
    };
  });
}

/** TRX durations look like 00:00:00.0012345. */
function durationToMs(d: string): number | undefined {
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(d);
  return m ? Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) : undefined;
}

// ---------- Jest / Vitest JSON ----------

interface JestAssertion {
  fullName?: string;
  title?: string;
  status?: string;
  failureMessages?: string[];
  location?: { line?: number; column?: number } | null;
  duration?: number | null;
}

interface JestFileResult {
  name?: string;
  status?: string;
  message?: string;
  assertionResults?: JestAssertion[];
}

interface JestReport {
  testResults?: JestFileResult[];
}

const ANSI = /\u001b\[[0-9;]*m/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '');
}

export function parseJestJson(json: string): { cases: TestCaseResult[]; errors: string[] } {
  const report = JSON.parse(json) as JestReport;
  const cases: TestCaseResult[] = [];
  const errors: string[] = [];
  for (const file of report.testResults ?? []) {
    const assertions = file.assertionResults ?? [];
    if (assertions.length === 0 && file.status === 'failed' && file.message) {
      // Suite-level failure: syntax error, failed import, etc.
      errors.push(`${file.name ?? '?'}: ${stripAnsi(file.message).trim().split('\n').slice(0, STACK_LINES).join('\n')}`);
    }
    for (const a of assertions) {
      const status: TestStatus = a.status === 'passed' ? 'passed' : a.status === 'failed' ? 'failed' : 'skipped';
      const failure = stripAnsi((a.failureMessages ?? []).join('\n')).trim();
      cases.push({
        name: a.fullName || a.title || '?',
        status,
        file: file.name,
        line: a.location?.line ?? undefined,
        message: failure ? firstLine(failure) : undefined,
        stack: failure || undefined,
        durationMs: a.duration ?? undefined,
      });
    }
  }
  return { cases, errors };
}

// ---------- locations ----------

function firstLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim()) ?? '').trim();
}

/** Finds the first `file:line` in a stack trace that is inside the workspace and not a dependency. */
export function locateInStack(stack: string, root: string, platform: NodeJS.Platform = process.platform): { file: string; line: number } | undefined {
  const patterns = [
    / in (.+?):line (\d+)/, // .NET
    /file:\/\/\/?(.+?):(\d+):\d+/, // file URLs (node ESM)
    /File "(.+?)", line (\d+)/, // python traceback
    /\(?((?:[A-Za-z]:)?[^\s():]*[\\/][^\s():]+|[^\s():]+\.(?:py|ts|tsx|js|mjs|cjs|cs)):(\d+)(?::\d+)?\)?/, // node, python "file.py:12:"
  ];
  const isAbs = (f: string): boolean => /^[A-Za-z]:[\\/]/.test(f) || f.startsWith('/') || f.startsWith('\\\\');
  for (const raw of stack.split(/\r?\n/)) {
    if (/node_modules|site-packages|[\\/]lib[\\/]python|node:internal|System\.Reflection/.test(raw)) continue;
    for (const p of patterns) {
      const m = p.exec(raw);
      if (!m) continue;
      let file = m[1];
      if (p.source.startsWith('file:')) file = decodeURIComponent(file);
      if (!/\.(py|pyi|ts|tsx|mts|cts|js|jsx|mjs|cjs|cs)$/i.test(file)) continue;
      if (!isAbs(file)) return { file: file.replace(/\\/g, '/').replace(/^\.\//, ''), line: Number(m[2]) };
      const native = platform === 'win32' ? file.replace(/\//g, '\\') : file;
      const rel = toRelative(root, native, platform);
      if (isAbs(rel)) continue; // outside the workspace
      return { file: rel, line: Number(m[2]) };
    }
  }
  return undefined;
}

// ---------- formatting ----------

function plural(n: number, w: string): string {
  return `${n} ${w}${n === 1 ? '' : 's'}`;
}

export function countOf(cases: TestCaseResult[]): { passed: number; failed: number; skipped: number } {
  return {
    passed: cases.filter((c) => c.status === 'passed').length,
    failed: cases.filter((c) => c.status === 'failed').length,
    skipped: cases.filter((c) => c.status === 'skipped').length,
  };
}

/** Compact report: counts first, then failures only (name, file:line, message, first 15 stack lines). */
export function formatRun(summary: RunSummary, root: string, maxFailures = 20): string {
  const c = countOf(summary.cases);
  const secs = summary.durationMs !== undefined ? ` in ${(summary.durationMs / 1000).toFixed(1)} s` : '';
  const out = [`${summary.runner}: ${c.passed} passed, ${c.failed} failed, ${c.skipped} skipped${secs}`];
  for (const e of summary.errors.slice(0, 10)) out.push(`ERROR ${e}`);
  if (summary.errors.length > 10) out.push(`… ${summary.errors.length - 10} more errors`);
  const failures = summary.cases.filter((t) => t.status === 'failed');
  for (const f of failures.slice(0, maxFailures)) {
    let file = f.file ? toRelative(root, f.file).replace(/\\/g, '/') : undefined;
    let line = f.line;
    if ((!file || !line) && f.stack) {
      const loc = locateInStack(f.stack, root);
      if (loc) {
        file = file ?? loc.file;
        line = line ?? loc.line;
      }
    }
    const where = file ? `  ${file}${line ? `:${line}` : ''}` : '';
    out.push('', `FAIL ${f.name}${where}`);
    if (f.message) out.push(`  ${f.message.split(/\r?\n/).filter((l) => l.trim()).slice(0, 3).join('\n  ')}`);
    if (f.stack) {
      // Runner and framework internals are noise for locating the problem.
      const lines = f.stack.split(/\r?\n/).filter((l) => l.trim() && !STACK_NOISE.test(l));
      // Skip stack lines that just repeat the message.
      const body = f.message ? lines.filter((l, i) => !(i < 3 && f.message?.includes(l.trim()))) : lines;
      const shown = body.slice(0, STACK_LINES);
      const indent = Math.min(...shown.map((l) => /^\s*/.exec(l)?.[0].length ?? 0));
      if (shown.length) out.push(...shown.map((l) => `    ${l.slice(indent).trimEnd()}`));
      if (body.length > STACK_LINES) out.push(`    … ${body.length - STACK_LINES} more lines`);
    }
  }
  if (failures.length > maxFailures) out.push('', `… ${plural(failures.length - maxFailures, 'more failure')} not shown`);
  return out.join('\n');
}
