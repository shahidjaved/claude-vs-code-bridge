// Workflow tools that combine several VS Code features in one call.
import * as vscode from 'vscode';
import { TOOL_NAME } from '../../../shared/policy.ts';
import type { AnalyzeImpactParams, BaselineItem, SessionReportParams, ToolResult, UnderstandContextParams, ValidateChangesParams } from '../../../shared/protocol.ts';
import type { ActivityEntry, ActivityLog } from '../activity/log.ts';
import type { DiagnosticBaselines } from '../events/baseline.ts';
import { changedFiles, formatChanges } from '../util/git.ts';
import type { SymbolNode } from '../util/symbols.ts';
import { LineReader, UserError, getSymbolTree, inWorkspace, locRange, locUri, rel, resolvePosition, workspaceUri, type AnyLocation, type HandlerContext } from '../util/vsc.ts';
import { compareDiagnostics, validationVerdict } from './compare.ts';
import { baselineItemsOf, formatDiagnostic, withFreshDiagnostics, type DiagnosticsTracker } from './diagnostics.ts';
import { describeActiveEditor } from './editor.ts';
import { runTask } from './tasks.ts';
import { affectedTestFiles, runTests } from './tests.ts';

const SOURCE_FILE = /\.(py|pyi|cs|ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const MAX_LIST = 20;

function contains(n: SymbolNode, line: number, ch: number): boolean {
  const afterStart = line > n.rangeStart.line || (line === n.rangeStart.line && ch >= n.rangeStart.character);
  const beforeEnd = line < n.rangeEnd.line || (line === n.rangeEnd.line && ch <= n.rangeEnd.character);
  return afterStart && beforeEnd;
}

/** Innermost symbols containing the position, outermost first. */
function symbolPath(nodes: SymbolNode[], line: number, ch: number): SymbolNode[] {
  const hit = nodes.find((n) => contains(n, line, ch));
  return hit ? [hit, ...symbolPath(hit.children, line, ch)] : [];
}

function span(n: SymbolNode): string {
  return `lines ${n.rangeStart.line + 1}-${n.rangeEnd.line + 1}`;
}

export async function understandContext(ctx: HandlerContext, _p: UnderstandContextParams): Promise<ToolResult> {
  const out = ['## Editor', ...describeActiveEditor(ctx, 2000)];
  const ed = vscode.window.activeTextEditor;
  if (ed && inWorkspace(ctx, ed.document.uri)) {
    const doc = ed.document;
    const file = rel(ctx, doc.uri);
    const tree = await getSymbolTree(doc, 3000).catch(() => [] as SymbolNode[]);
    const at = symbolPath(tree, ed.selection.active.line, ed.selection.active.character);
    out.push('## Symbol at cursor');
    if (at.length) {
      const inner = at[at.length - 1];
      out.push(`${inner.kind} ${at.map((n) => n.name).join('.')} (${span(inner)})`);
    } else out.push('(none: the cursor is outside any symbol)');
    out.push('## Outline');
    if (tree.length) {
      out.push(...tree.slice(0, 30).map((n) => `${n.kind} ${n.name} (${span(n)})`));
      if (tree.length > 30) out.push(`… ${tree.length - 30} more`);
    } else out.push('(no symbols reported)');
    const problems = vscode.languages
      .getDiagnostics(doc.uri)
      .filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning)
      .sort((a, b) => a.severity - b.severity || a.range.start.line - b.range.start.line);
    out.push(`## Problems in ${file}`);
    if (problems.length) {
      out.push(...problems.slice(0, MAX_LIST).map((d) => formatDiagnostic(file, d)));
      if (problems.length > MAX_LIST) out.push(`… ${problems.length - MAX_LIST} more (get_diagnostics)`);
    } else out.push('none reported');
  }
  out.push('## Git', ...formatChanges(ctx, await changedFiles(ctx), MAX_LIST));
  return { text: out.join('\n') };
}

export async function analyzeImpact(ctx: HandlerContext, p: AnalyzeImpactParams): Promise<ToolResult> {
  const { doc, pos } = await resolvePosition(ctx, p);
  const word = doc.getText(doc.getWordRangeAtPosition(pos)) || '?';
  const reader = new LineReader();
  const out: string[] = [`Impact of changing "${word}"`];
  const defs = (await vscode.commands.executeCommand<AnyLocation[] | undefined>('vscode.executeDefinitionProvider', doc.uri, pos)) ?? [];
  out.push('## Definition');
  const def = defs[0];
  const defUri = def ? locUri(def) : doc.uri;
  const defLine = def ? locRange(def).start.line : pos.line;
  out.push(`${rel(ctx, defUri)}:${defLine + 1}  ${await reader.snippet(defUri, defLine)}`);

  const refs = ((await vscode.commands.executeCommand<vscode.Location[] | undefined>('vscode.executeReferenceProvider', doc.uri, pos)) ?? []).filter(
    (r) => !(r.uri.toString() === defUri.toString() && r.range.start.line === defLine),
  );
  const byFile = new Map<string, vscode.Location[]>();
  for (const r of refs) byFile.set(r.uri.toString(), [...(byFile.get(r.uri.toString()) ?? []), r]);
  out.push(`## References (${refs.length} in ${byFile.size} file${byFile.size === 1 ? '' : 's'})`);
  let shown = 0;
  for (const locs of byFile.values()) {
    out.push(rel(ctx, locs[0].uri));
    for (const r of locs.sort((a, b) => a.range.start.line - b.range.start.line)) {
      if (shown++ >= ctx.maxResults) break;
      out.push(`  ${r.range.start.line + 1}  ${await reader.snippet(r.uri, r.range.start.line)}`);
    }
  }
  if (refs.length > ctx.maxResults) out.push(`… ${refs.length - ctx.maxResults} more references`);

  out.push('## Callers');
  try {
    const items = (await vscode.commands.executeCommand<vscode.CallHierarchyItem[] | undefined>('vscode.prepareCallHierarchy', doc.uri, pos)) ?? [];
    const calls = items.length ? ((await vscode.commands.executeCommand<vscode.CallHierarchyIncomingCall[] | undefined>('vscode.provideIncomingCalls', items[0])) ?? []) : [];
    if (calls.length) out.push(...calls.slice(0, MAX_LIST).map((c) => `  ${c.from.name}  ${rel(ctx, c.from.uri)}:${c.from.selectionRange.start.line + 1}`));
    else out.push('(none found, or no call hierarchy for this symbol)');
  } catch {
    out.push('(call hierarchy unavailable for this language)');
  }

  const files = [...new Set([defUri, ...refs.map((r) => r.uri)].filter((u) => inWorkspace(ctx, u)).map((u) => u.fsPath))];
  const tests = await affectedTestFiles(ctx, files);
  out.push('## Tests that may be affected');
  if (tests.length) out.push(...tests.slice(0, MAX_LIST).map((t) => `  ${rel(ctx, vscode.Uri.file(t))}`), '(run them with run_tests { paths })');
  else out.push('(none found by the import graph)');
  return { text: out.join('\n') };
}

function itemLine(file: string, i: BaselineItem): string {
  const tag = [i.source, i.code].filter(Boolean).join(' ');
  return `  ${file}:${i.line} ${i.severity}${tag ? ` [${tag}]` : ''} ${i.message}`;
}

/** Tool-call timeout for validate_changes: tests and the task carry their own long waits. */
export function validateTimeoutMs(p: ValidateChangesParams, testMs: number, taskMs: number): number {
  return 30_000 + (p.run_tests === false ? 0 : testMs) + (p.task ? taskMs : 0);
}

export async function validateChanges(ctx: HandlerContext, tracker: DiagnosticsTracker, baselines: DiagnosticBaselines, p: ValidateChangesParams): Promise<ToolResult> {
  let uris: vscode.Uri[];
  const c = await changedFiles(ctx);
  // Files git sees as new had no problems before they existed: their baseline is empty.
  const created = new Set(c.available ? c.files.filter((f) => f.status === 'untracked' || f.status === 'added').map((f) => f.uri.toString()) : []);
  if (p.paths?.length) uris = p.paths.map((x) => workspaceUri(ctx, x));
  else {
    if (!c.available) throw new UserError(`No changed files known: git is unavailable (${c.reason}). Pass paths.`);
    uris = c.files.filter((f) => f.status !== 'deleted' && SOURCE_FILE.test(f.path)).map((f) => f.uri);
    uris = [...new Map(uris.map((u) => [u.toString(), u])).values()];
    if (!uris.length) return { text: 'No changed source files found (git working tree is clean for this folder). Pass paths to validate specific files.' };
  }
  const { result: current } = await withFreshDiagnostics(tracker, uris, 5000, false, () => new Map(uris.map((u) => [u.toString(), baselineItemsOf(u)])));
  const out: string[] = [`Validating ${uris.length} file${uris.length === 1 ? '' : 's'}: ${uris.slice(0, 10).map((u) => rel(ctx, u)).join(', ')}${uris.length > 10 ? ', …' : ''}`];
  if (p.reset_baseline) {
    for (const u of uris) baselines.reset(u.fsPath, current.get(u.toString()) ?? []);
    out.push('Baseline reset to the current diagnostics; later validate_changes calls compare against this state.');
  }
  const added: string[] = [];
  const fixed: string[] = [];
  const noBaseline: string[] = [];
  let still = 0;
  let newErrors = 0;
  let unbaselinedErrors = 0;
  for (const u of uris) {
    const file = rel(ctx, u);
    const cmp = compareDiagnostics(current.get(u.toString()) ?? [], baselines.get(u.fsPath) ?? (created.has(u.toString()) ? [] : undefined));
    if (cmp.kind === 'no-baseline') {
      unbaselinedErrors += cmp.present.filter((i) => i.severity === 'error').length;
      noBaseline.push(...cmp.present.filter((i) => i.severity === 'error' || i.severity === 'warning').map((i) => itemLine(file, i)));
      continue;
    }
    newErrors += cmp.added.filter((i) => i.severity === 'error').length;
    added.push(...cmp.added.filter((i) => i.severity !== 'hint').map((i) => itemLine(file, i)));
    fixed.push(...cmp.fixed.filter((i) => i.severity !== 'hint').map((i) => itemLine(file, i)));
    still += cmp.still.length;
  }
  out.push('## Diagnostics', `new: ${added.length}, fixed: ${fixed.length}, still present: ${still}`);
  if (added.length) out.push('New:', ...added.slice(0, 30));
  if (fixed.length) out.push('Fixed:', ...fixed.slice(0, 30));
  if (noBaseline.length) out.push('Present (no baseline: changed before VS Code saw the file, so not counted as new):', ...noBaseline.slice(0, 30));

  let testFailures: number | undefined;
  if (p.run_tests !== false) {
    out.push('## Tests');
    const tests = await affectedTestFiles(ctx, uris.map((u) => u.fsPath));
    if (!tests.length) out.push('No affected tests found by the import graph.');
    else {
      const r = await runTests(ctx, { paths: tests.map((t) => rel(ctx, vscode.Uri.file(t))) });
      testFailures = [...r.text.matchAll(/\b(\d+) failed\b/g)].reduce((n, m) => n + Number(m[1]), 0);
      out.push(r.text);
    }
  }
  let taskExit: number | null | undefined;
  if (p.task) {
    out.push('## Task');
    const r = await runTask(ctx, tracker, { name: p.task });
    const m = /exited with code (\d+)/.exec(r.text);
    taskExit = m ? Number(m[1]) : null;
    out.push(r.text);
  }
  out.push(validationVerdict({ newErrors, unbaselinedErrors, ...(testFailures !== undefined ? { testFailures } : {}), ...(taskExit !== undefined ? { taskExit } : {}) }));
  out.push('(Absence of problems does not prove the change is correct.)');
  return { text: out.join('\n') };
}

function clock(t: number): string {
  return new Date(t).toTimeString().slice(0, 8);
}

function outcome(e: ActivityEntry): string {
  if (e.approval === 'denied' || e.approval === 'timeout') return e.approval;
  return e.ok ? 'ok' : `error: ${e.error ?? ''}`;
}

export function sessionReport(ctx: HandlerContext, activity: ActivityLog, p: SessionReportParams): ToolResult {
  let sinceTime: number | undefined;
  if (p.since) {
    sinceTime = Date.parse(p.since);
    if (Number.isNaN(sinceTime)) throw new UserError(`INVALID_INPUT: since must be an ISO date/time, got "${p.since}".`);
  }
  const entries = activity.entries({ ...(p.all_folders ? {} : { folder: ctx.folder.name }), ...(sinceTime !== undefined ? { sinceTime } : {}) });
  if (!entries.length) return { text: 'No bridge calls recorded in this VS Code window yet.' };
  const prefix = (e: ActivityEntry): string => (p.all_folders ? `[${e.folder}] ` : '');
  const out = [`Session report: ${entries.length} bridge calls since ${clock(entries[0].time)}`];

  out.push('## Calls');
  const counts = new Map<string, { n: number; failed: number }>();
  for (const e of entries) {
    const c = counts.get(TOOL_NAME[e.method]) ?? { n: 0, failed: 0 };
    c.n++;
    if (!e.ok) c.failed++;
    counts.set(TOOL_NAME[e.method], c);
  }
  for (const [name, c] of [...counts].sort((a, b) => b[1].n - a[1].n)) out.push(`  ${name} ×${c.n}${c.failed ? ` (${c.failed} failed or denied)` : ''}`);

  out.push('## Files changed by bridge edits');
  const changed = [...new Set(entries.flatMap((e) => (e.files ?? []).map((f) => `${prefix(e)}${f}`)))];
  out.push(...(changed.length ? changed.map((f) => `  ${f}`) : ['  none (edits made with Claude Code’s own tools are not tracked here)']));

  const section = (title: string, methods: string[]): void => {
    const list = entries.filter((e) => methods.includes(e.method));
    if (!list.length) return;
    out.push(title, ...list.slice(-MAX_LIST).map((e) => `  ${clock(e.time)} ${prefix(e)}${TOOL_NAME[e.method]} ${e.summary} → ${outcome(e)}`));
  };
  section('## Tasks and terminal', ['runTask', 'terminateTask', 'runInTerminal', 'executeCommand']);
  section('## Test runs', ['runTests', 'validateChanges']);
  section('## Debugging', ['debugStart', 'debugStop']);

  const refused = entries.filter((e) => e.approval === 'denied' || e.approval === 'timeout');
  out.push('## Approvals');
  out.push(refused.length ? refused.map((e) => `  ${clock(e.time)} ${TOOL_NAME[e.method]} ${e.summary} → ${e.approval}`).join('\n') : '  nothing denied');

  if (changed.length && !p.all_folders) {
    out.push('## Current problems in changed files');
    for (const f of changed.slice(0, MAX_LIST)) {
      const ds = vscode.languages.getDiagnostics(workspaceUri(ctx, f));
      const errors = ds.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).length;
      const warnings = ds.filter((d) => d.severity === vscode.DiagnosticSeverity.Warning).length;
      out.push(`  ${f}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`);
    }
  }
  return { text: out.join('\n') };
}
