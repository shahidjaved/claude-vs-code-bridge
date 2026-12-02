// Subscribes to VS Code events and records short, content-free entries in the EventRing.
// Also captures each file's diagnostics baseline just before its first change.
import * as vscode from 'vscode';
import { EVENT_CATEGORIES, type EventCategory } from '../../../shared/protocol.ts';
import { baselineItemsOf } from '../handlers/diagnostics.ts';
import { toRelative } from '../util/paths.ts';
import { SOURCE_GLOB } from '../util/vsc.ts';
import type { DiagnosticBaselines } from './baseline.ts';
import { KeyedDebouncer, type EventRing } from './ring.ts';

const CONFIG_SECTIONS = ['claudeBridge', 'python', 'typescript', 'javascript', 'dotnet', 'csharp', 'editor', 'files', 'debug', 'testing', 'terminal'];

function short(s: string, max = 120): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export class EventSources implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly selection = new KeyedDebouncer(1000);
  private readonly edits = new KeyedDebouncer(2000);
  private readonly diags = new KeyedDebouncer(1000);
  private readonly lastCounts = new Map<string, string>();
  private enabled = true;
  private categories = new Set<EventCategory>(EVENT_CATEGORIES);
  private readonly ring: EventRing;
  private readonly baselines: DiagnosticBaselines;

  constructor(ring: EventRing, baselines: DiagnosticBaselines) {
    this.ring = ring;
    this.baselines = baselines;
    this.readSettings();
    const w = vscode.window;
    const ws = vscode.workspace;
    const watcher = ws.createFileSystemWatcher(SOURCE_GLOB, true, false, true);
    this.disposables.push(
      watcher,
      watcher.onDidChange((uri) => this.captureBaseline(uri)),
      w.onDidChangeActiveTextEditor((ed) => ed && this.forDoc(ed.document.uri, 'editor', (p) => `active editor: ${p}`)),
      w.onDidChangeTextEditorSelection((e) => {
        const where = this.where(e.textEditor.document.uri);
        if (!where) return;
        const line = e.selections[0]?.active.line ?? 0;
        this.selection.hit(e.textEditor.document.uri.toString(), () => this.push('editor', `selection in ${where.path} at line ${line + 1}`, where.folder));
      }),
      ws.onDidOpenTextDocument((d) => this.forDoc(d.uri, 'document', (p) => `opened ${p}`)),
      ws.onDidCloseTextDocument((d) => this.forDoc(d.uri, 'document', (p) => `closed ${p}`)),
      ws.onDidSaveTextDocument((d) => this.forDoc(d.uri, 'document', (p) => `saved ${p}`)),
      ws.onDidChangeTextDocument((e) => {
        if (!e.contentChanges.length) return;
        const where = this.where(e.document.uri);
        if (!where) return;
        // Diagnostics still describe the text before this edit: that is the baseline.
        this.captureBaseline(e.document.uri);
        this.edits.hit(e.document.uri.toString(), (n) => this.push('document', `edited ${where.path} (${n} change${n === 1 ? '' : 's'})`, where.folder));
      }),
      vscode.languages.onDidChangeDiagnostics((e) => {
        for (const uri of e.uris) {
          const where = this.where(uri);
          if (!where) continue;
          this.diags.hit(uri.toString(), () => {
            const all = vscode.languages.getDiagnostics(uri);
            const errors = all.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).length;
            const warnings = all.filter((d) => d.severity === vscode.DiagnosticSeverity.Warning).length;
            const summary = `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;
            if (this.lastCounts.get(uri.toString()) === summary) return;
            this.lastCounts.set(uri.toString(), summary);
            this.push('diagnostics', `${where.path}: ${summary}`, where.folder);
          });
        }
      }),
      vscode.tasks.onDidStartTask((e) => this.push('task', `started task "${e.execution.task.name}"`, this.taskFolder(e.execution.task))),
      vscode.tasks.onDidEndTaskProcess((e) => this.push('task', `task "${e.execution.task.name}" exited with code ${e.exitCode ?? 'unknown'}`, this.taskFolder(e.execution.task))),
      w.onDidOpenTerminal((t) => this.push('terminal', `terminal opened: ${t.name}`)),
      w.onDidCloseTerminal((t) => this.push('terminal', `terminal closed: ${t.name}${t.exitStatus?.code !== undefined ? ` (exit ${t.exitStatus.code})` : ''}`)),
      w.onDidEndTerminalShellExecution((e) => this.push('terminal', `command in "${e.terminal.name}" exited with code ${e.exitCode ?? 'unknown'}: ${short(e.execution.commandLine.value)}`)),
      vscode.debug.onDidStartDebugSession((s) => this.push('debug', `debug session started: ${s.name} (${s.type})`)),
      vscode.debug.onDidTerminateDebugSession((s) => this.push('debug', `debug session ended: ${s.name}`)),
      vscode.debug.onDidChangeBreakpoints((e) => this.push('debug', `breakpoints: +${e.added.length} -${e.removed.length} ~${e.changed.length} (now ${vscode.debug.breakpoints.length})`)),
      ws.onDidChangeWorkspaceFolders((e) => this.push('workspace', `folders: +${e.added.map((f) => f.name).join(', ') || '0'} -${e.removed.map((f) => f.name).join(', ') || '0'}`)),
      ws.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('claudeBridge.events')) this.readSettings();
        const hit = CONFIG_SECTIONS.filter((s) => e.affectsConfiguration(s));
        this.push('workspace', hit.length ? `settings changed: ${hit.join(', ')}` : 'settings changed');
      }),
    );
  }

  private readSettings(): void {
    const c = vscode.workspace.getConfiguration('claudeBridge.events');
    this.enabled = c.get<boolean>('enabled', true);
    const cats = c.get<string[]>('categories', [...EVENT_CATEGORIES]);
    this.categories = new Set(EVENT_CATEGORIES.filter((x) => cats.includes(x)));
  }

  private where(uri: vscode.Uri): { folder: string; path: string } | undefined {
    if (uri.scheme !== 'file') return undefined;
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) return undefined;
    return { folder: folder.name, path: toRelative(folder.uri.fsPath, uri.fsPath) };
  }

  private forDoc(uri: vscode.Uri, category: EventCategory, text: (path: string) => string): void {
    const where = this.where(uri);
    if (where) this.push(category, text(where.path), where.folder);
  }

  private taskFolder(task: vscode.Task): string | undefined {
    const scope = task.scope;
    return scope && typeof scope === 'object' && 'uri' in scope ? scope.name : undefined;
  }

  private captureBaseline(uri: vscode.Uri): void {
    if (uri.scheme !== 'file' || this.baselines.has(uri.fsPath)) return;
    if (!vscode.workspace.getWorkspaceFolder(uri)) return;
    const items = baselineItemsOf(uri);
    // Language servers that only check open files (TypeScript, Pylance by default) report nothing
    // for an unopened file, so "no problems" there is unknown, not clean: leave it without a baseline.
    const open = vscode.workspace.textDocuments.some((d) => d.uri.toString() === uri.toString());
    if (!open && !items.length) return;
    this.baselines.captureIfAbsent(uri.fsPath, items);
  }

  private push(category: EventCategory, text: string, folder?: string): void {
    if (!this.enabled || !this.categories.has(category)) return;
    this.ring.push({ time: Date.now(), category, text, ...(folder ? { folder } : {}) });
  }

  dispose(): void {
    this.selection.dispose();
    this.edits.dispose();
    this.diags.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
