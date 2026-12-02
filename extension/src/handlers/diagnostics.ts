import * as vscode from 'vscode';
import type { BaselineItem, DiagnosticCounts, GetDiagnosticsParams, Severity, ToolResult } from '../../../shared/protocol.ts';
import { CSharpReadiness } from '../util/csharpReadiness.ts';
import { isInside } from '../util/paths.ts';
import { EXCLUDE_GLOB, SOURCE_GLOB, UserError, rel, uriFor, type HandlerContext } from '../util/vsc.ts';

const QUIET_MS = 500;
const MAX_OPENED_FILES = 100;
const MAX_BACKGROUND_TABS = 30;
const WARM_FLOOR_MS = 1500;

// Some servers only validate files that are open in an editor tab: the built-in TypeScript
// extension (unless typescript.tsserver.experimental.enableProjectDiagnostics is on) and the C#
// extension's pull diagnostics (unless background analysis covers the full solution).
const TS_LANGS = new Set(['typescript', 'typescriptreact', 'javascript', 'javascriptreact']);

function needsTab(doc: vscode.TextDocument): boolean {
  if (TS_LANGS.has(doc.languageId)) {
    return !vscode.workspace.getConfiguration('typescript', doc).get<boolean>('tsserver.experimental.enableProjectDiagnostics');
  }
  if (doc.languageId === 'csharp') {
    return vscode.workspace.getConfiguration('dotnet', doc).get<string>('backgroundAnalysis.compilerDiagnosticsScope') !== 'fullSolution';
  }
  return false;
}

function tabsFor(uris: Set<string>): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputText && uris.has(t.input.uri.toString()));
}

/** Opens documents that need a tab as background tabs (no focus or active-editor change). Returns the URIs it opened. */
async function openBackgroundTabs(docs: vscode.TextDocument[]): Promise<vscode.Uri[]> {
  const already = new Set(vscode.window.tabGroups.all.flatMap((g) => g.tabs).flatMap((t) => (t.input instanceof vscode.TabInputText ? [t.input.uri.toString()] : [])));
  const opened: vscode.Uri[] = [];
  for (const doc of docs) {
    if (opened.length >= MAX_BACKGROUND_TABS) break;
    if (!needsTab(doc) || already.has(doc.uri.toString())) continue;
    await vscode.commands.executeCommand('vscode.open', doc.uri, { preview: false, preserveFocus: true, background: true });
    opened.push(doc.uri);
  }
  return opened;
}

async function closeTabs(uris: vscode.Uri[]): Promise<void> {
  if (!uris.length) return;
  const tabs = tabsFor(new Set(uris.map((u) => u.toString()))).filter((t) => !t.isDirty);
  if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
}

/** Remembers when diagnostics last changed per URI so we can tell whether results are fresh. */
export class DiagnosticsTracker implements vscode.Disposable {
  private readonly lastChange = new Map<string, number>();
  private readonly listeners = new Set<(uris: readonly vscode.Uri[]) => void>();
  private readonly sub: vscode.Disposable;
  readonly csharp = new CSharpReadiness();

  constructor() {
    this.sub = vscode.languages.onDidChangeDiagnostics((e) => {
      const now = Date.now();
      for (const u of e.uris) this.lastChange.set(u.toString(), now);
      for (const l of this.listeners) l(e.uris);
    });
  }

  lastChangeOf(uri: vscode.Uri): number {
    return this.lastChange.get(uri.toString()) ?? 0;
  }

  /**
   * Resolves once no diagnostics change has arrived for QUIET_MS for the watched URIs
   * (or any URI when `watch` is 'all') and the results are believed fresh, or when `maxMs` elapses.
   * Results are fresh when every URI in `needFresh` got an update, or when any watched URI got
   * one (servers validate a batch together, and clean files often produce no event), or when
   * `warmFloorMs` has passed for files the server already had open.
   */
  waitForSettle(
    watch: Set<string> | 'all',
    needFresh: Set<string>,
    maxMs: number,
    opts: { warmFloorMs?: number; batchShortcut: boolean; minWaitMs?: number },
  ): Promise<{ unanswered: number }> {
    const { warmFloorMs, batchShortcut, minWaitMs = 0 } = opts;
    return new Promise((resolve) => {
      const start = Date.now();
      let lastEvent = start;
      let sawWatched = false;
      const pending = new Set(needFresh);
      const listener = (uris: readonly vscode.Uri[]): void => {
        for (const u of uris) {
          const key = u.toString();
          if (watch === 'all' || watch.has(key)) {
            lastEvent = Date.now();
            if (needFresh.size === 0 || needFresh.has(key)) sawWatched = true;
          }
          pending.delete(key);
        }
      };
      this.listeners.add(listener);
      const tick = setInterval(() => {
        const now = Date.now();
        const quiet = now - lastEvent >= QUIET_MS;
        const fresh = pending.size === 0 || (batchShortcut && sawWatched) || (warmFloorMs !== undefined && now - start >= warmFloorMs);
        if ((quiet && fresh && now - start >= minWaitMs) || now - start >= maxMs) {
          clearInterval(tick);
          this.listeners.delete(listener);
          // Files that never got an update while nothing else answered either: the server was likely still starting.
          resolve({ unanswered: fresh ? 0 : pending.size });
        }
      }, 50);
    });
  }

  dispose(): void {
    this.sub.dispose();
    this.csharp.dispose();
    this.listeners.clear();
  }
}

const SEVERITY_RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2, hint: 3 };

function severityOf(d: vscode.Diagnostic): Severity {
  switch (d.severity) {
    case vscode.DiagnosticSeverity.Error:
      return 'error';
    case vscode.DiagnosticSeverity.Warning:
      return 'warning';
    case vscode.DiagnosticSeverity.Information:
      return 'info';
    default:
      return 'hint';
  }
}

function codeOf(d: vscode.Diagnostic): string {
  if (d.code === undefined || d.code === null) return '';
  return typeof d.code === 'object' ? String(d.code.value) : String(d.code);
}

export function formatDiagnostic(path: string, d: vscode.Diagnostic): string {
  const tag = [d.source, codeOf(d)].filter(Boolean).join(' ');
  const msg = d.message.replace(/\s*\r?\n\s*/g, ' ').trim();
  return `${path}:${d.range.start.line + 1}:${d.range.start.character + 1} ${severityOf(d)}${tag ? ` [${tag}]` : ''} ${msg}`;
}

/** A file's current diagnostics, reduced for before/after comparison. */
export function baselineItemsOf(uri: vscode.Uri): BaselineItem[] {
  return vscode.languages.getDiagnostics(uri).map((d) => {
    const code = codeOf(d);
    return {
      line: d.range.start.line + 1,
      severity: severityOf(d),
      message: d.message.replace(/\s*\r?\n\s*/g, ' ').trim(),
      ...(d.source ? { source: d.source } : {}),
      ...(code ? { code } : {}),
    };
  });
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

async function collectTargets(ctx: HandlerContext, paths: string[] | undefined): Promise<{ files: vscode.Uri[]; folders: vscode.Uri[]; notOpened: number }> {
  const files: vscode.Uri[] = [];
  const folders: vscode.Uri[] = [];
  let notOpened = 0;
  const inputs = paths && paths.length ? paths : ['.'];
  for (const p of inputs) {
    const uri = uriFor(ctx, p);
    let stat: vscode.FileStat;
    try {
      stat = await vscode.workspace.fs.stat(uri);
    } catch {
      throw new UserError(`Path not found: ${p}`);
    }
    if (stat.type & vscode.FileType.Directory) {
      folders.push(uri);
      const budget = Math.max(0, MAX_OPENED_FILES - files.length);
      const found = await vscode.workspace.findFiles(new vscode.RelativePattern(uri, SOURCE_GLOB), EXCLUDE_GLOB, budget + 500);
      files.push(...found.slice(0, budget));
      notOpened += Math.max(0, found.length - budget);
    } else {
      files.push(uri);
    }
  }
  return { files, folders, notOpened };
}

/**
 * Makes sure the language servers have current diagnostics for `files`, runs `fn` while that
 * holds, then undoes any temporary background tabs. Quick fixes depend on these diagnostics,
 * so code-action lookups use this too.
 */
export async function withFreshDiagnostics<T>(
  tracker: DiagnosticsTracker,
  files: vscode.Uri[],
  waitMs: number,
  watchAll: boolean,
  fn: () => T | Promise<T>,
): Promise<{ result: T; unanswered: number }> {
  // Open each file so its language server analyzes it. Files that changed on disk after the
  // last diagnostics update (or that were not open yet) must receive a fresh update.
  const openBefore = new Set(vscode.workspace.textDocuments.map((d) => d.uri.toString()));
  const needFresh = new Set<string>();
  const docs: vscode.TextDocument[] = [];
  await Promise.all(
    files.map(async (uri) => {
      const key = uri.toString();
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        if (!openBefore.has(key) || stat.mtime > tracker.lastChangeOf(uri)) needFresh.add(key);
        docs.push(await vscode.workspace.openTextDocument(uri));
      } catch {
        // Unreadable (binary, too large): skip.
      }
    }),
  );
  const tabbed = await openBackgroundTabs(docs);
  tabbed.forEach((u) => needFresh.add(u.toString()));

  let unanswered = 0;
  try {
    // Roslyn reports empty diagnostics until projects are loaded; wait for that first.
    const csDocs = docs.filter((d) => d.languageId === 'csharp');
    if (csDocs.length && waitMs > 0) {
      const started = Date.now();
      const { ready, waited } = await tracker.csharp.waitUntilReady(waitMs);
      waitMs = Math.max(0, waitMs - (Date.now() - started));
      if (!ready) unanswered += csDocs.length;
      // Diagnostics published before the projects loaded are stale.
      if (waited) csDocs.forEach((d) => needFresh.add(d.uri.toString()));
    }
    if (waitMs > 0 && needFresh.size > 0) {
      // Warm: every file needing a refresh was already open and its server has reported on it
      // before (tsserver never reports clean files, so for TS/JS being open is enough).
      const warm = docs
        .filter((d) => needFresh.has(d.uri.toString()))
        .every((d) => openBefore.has(d.uri.toString()) && (tracker.lastChangeOf(d.uri) > 0 || TS_LANGS.has(d.languageId)));
      // tsserver validates all open files in one pass and sends nothing for clean files, so one
      // answer means the batch is done. Other servers (Roslyn pull, Pylance) answer per file.
      const freshDocs = docs.filter((d) => needFresh.has(d.uri.toString()));
      const batchShortcut = freshDocs.every((d) => TS_LANGS.has(d.languageId));
      // The C# extension publishes several diagnostic categories (syntax, semantic, analyzers)
      // separately; the first, often empty, update is not the final answer.
      const minWaitMs = freshDocs.some((d) => d.languageId === 'csharp') ? WARM_FLOOR_MS : 0;
      const settled = await tracker.waitForSettle(watchAll ? 'all' : new Set(files.map((u) => u.toString())), needFresh, waitMs, {
        warmFloorMs: warm ? WARM_FLOOR_MS : undefined,
        batchShortcut,
        minWaitMs: Math.min(minWaitMs, waitMs),
      });
      unanswered = Math.max(unanswered, settled.unanswered);
    }
    // Run before closing tabs: closing a tab makes the TS server drop that file's diagnostics.
    return { result: await fn(), unanswered };
  } finally {
    await closeTabs(tabbed);
  }
}

export async function getDiagnostics(ctx: HandlerContext, tracker: DiagnosticsTracker, params: GetDiagnosticsParams): Promise<ToolResult> {
  const minSeverity: Severity = params.min_severity ?? 'warning';
  if (!(minSeverity in SEVERITY_RANK)) throw new UserError('min_severity must be one of error, warning, info, hint.');
  const waitMs = Math.max(0, Math.min(params.wait_ms ?? 3000, 60000));
  const limit = params.limit ?? ctx.maxResults;

  const { files, folders, notOpened } = await collectTargets(ctx, params.paths);

  // Gather results (every requested file, plus anything reported under requested folders)
  // while the files are still open in tabs.
  const byFile = new Map<string, { uri: vscode.Uri; diags: vscode.Diagnostic[] }>();
  let all: [vscode.Uri, vscode.Diagnostic[]][] = [];
  const { unanswered } = await withFreshDiagnostics(tracker, files, waitMs, folders.length > 0, () => {
    for (const uri of files) byFile.set(uri.toString(), { uri, diags: vscode.languages.getDiagnostics(uri) });
    if (folders.length) all = vscode.languages.getDiagnostics();
  });
  if (folders.length) {
    for (const [uri, diags] of all) {
      if (uri.scheme !== 'file') continue;
      const under = folders.some((f) => isInside(f.fsPath, uri.fsPath));
      if (under && !byFile.has(uri.toString())) byFile.set(uri.toString(), { uri, diags });
    }
  }

  const counts: DiagnosticCounts = { errors: 0, warnings: 0, infos: 0, hints: 0 };
  const groups: { path: string; lines: string[]; worst: number }[] = [];
  for (const { uri, diags } of byFile.values()) {
    const kept = diags
      .filter((d) => SEVERITY_RANK[severityOf(d)] <= SEVERITY_RANK[minSeverity])
      .sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
    if (!kept.length) continue;
    const path = rel(ctx, uri);
    for (const d of kept) {
      const s = severityOf(d);
      if (s === 'error') counts.errors++;
      else if (s === 'warning') counts.warnings++;
      else if (s === 'info') counts.infos++;
      else counts.hints++;
    }
    groups.push({ path, lines: kept.map((d) => formatDiagnostic(path, d)), worst: Math.min(...kept.map((d) => SEVERITY_RANK[severityOf(d)])) });
  }
  groups.sort((a, b) => a.worst - b.worst || a.path.localeCompare(b.path));

  let checkedNote = notOpened > 0 ? `\n(${notOpened} more source files were not opened; diagnostics for them depend on the language server's workspace analysis)` : '';
  if (unanswered > 0) {
    checkedNote += `\nWARNING: the language server had not reported on ${plural(unanswered, 'file')} after ${waitMs} ms (it may still be starting). Results may be incomplete; retry or raise wait_ms.`;
  }

  if (groups.length === 0) {
    const names = files.map((u) => rel(ctx, u));
    const shown = names.slice(0, 20).join(', ');
    const more = names.length > 20 ? `, … (${names.length - 20} more)` : '';
    const headline = unanswered > 0 ? 'No problems reported yet' : 'No problems found';
    return { text: `${headline} (min severity: ${minSeverity}). Checked ${plural(names.length, 'file')}: ${shown}${more}${checkedNote}`, counts };
  }

  const out: string[] = [];
  let shown = 0;
  const total = groups.reduce((n, g) => n + g.lines.length, 0);
  for (const g of groups) {
    if (shown >= limit) break;
    const take = g.lines.slice(0, limit - shown);
    out.push(...take);
    shown += take.length;
  }
  const parts = [counts.errors && plural(counts.errors, 'error'), counts.warnings && plural(counts.warnings, 'warning'), counts.infos && plural(counts.infos, 'info'), counts.hints && plural(counts.hints, 'hint')].filter(Boolean);
  const summary = `${parts.join(', ')} in ${plural(groups.length, 'file')}`;
  const omitted = total > shown ? `\n(${total - shown} more omitted; pass paths or raise limit)` : '';
  return { text: `${out.join('\n')}\n${summary}${omitted}${checkedNote}`, counts };
}
