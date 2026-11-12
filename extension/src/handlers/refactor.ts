import * as vscode from 'vscode';
import type { ApplyCodeActionParams, FileEditParams, FormatDocumentParams, GetCodeActionsParams, RenameSymbolParams, ToolResult } from '../../../shared/protocol.ts';
import { formatDiagnostic, withFreshDiagnostics, type DiagnosticsTracker } from './diagnostics.ts';
import {
  UserError,
  applyAndSave,
  formatChangedFiles,
  openDoc,
  previewEdit,
  rel,
  resolvePosition,
  saveUris,
  summarizeEdit,
  type HandlerContext,
} from '../util/vsc.ts';

const CACHE_TTL_MS = 2 * 60 * 1000;
const RESOLVE_COUNT = 100;
/** Max wait for diagnostics before asking for quick fixes. */
const FRESH_WAIT_MS = 3000;

// ---------- rename_symbol ----------

export async function renameSymbol(ctx: HandlerContext, params: RenameSymbolParams): Promise<ToolResult> {
  if (!params.new_name?.trim()) throw new UserError('new_name is required.');
  const { doc, pos } = await resolvePosition(ctx, params);
  const oldName = doc.getText(doc.getWordRangeAtPosition(pos)) || '?';
  let edit: vscode.WorkspaceEdit | undefined;
  try {
    edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit | undefined>('vscode.executeDocumentRenameProvider', doc.uri, pos, params.new_name);
  } catch (err) {
    throw new UserError(`Rename not possible at ${rel(ctx, doc.uri)}:${pos.line + 1}:${pos.character + 1}: ${(err as Error).message}`);
  }
  if (!edit || edit.size === 0) throw new UserError(`The language server returned no rename edits for "${oldName}". Check the position points at the symbol name.`);
  if (params.dry_run) {
    const s = summarizeEdit(edit);
    return { text: `Dry run: rename "${oldName}" → "${params.new_name}" would change ${s.files.length} file${s.files.length === 1 ? '' : 's'}:\n${await previewEdit(ctx, edit)}` };
  }
  return { text: `Renamed "${oldName}" → "${params.new_name}". ${await applyAndSave(ctx, edit)}` };
}

// ---------- code action cache ----------

interface CachedAction {
  action: vscode.CodeAction | vscode.Command;
  uri: vscode.Uri;
  expires: number;
}

export class CodeActionCache {
  private nextId = 1;
  private readonly entries = new Map<number, CachedAction>();

  add(action: vscode.CodeAction | vscode.Command, uri: vscode.Uri): number {
    this.prune();
    const id = this.nextId++;
    this.entries.set(id, { action, uri, expires: Date.now() + CACHE_TTL_MS });
    return id;
  }

  get(id: number): CachedAction | undefined {
    this.prune();
    return this.entries.get(id);
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, e] of this.entries) if (e.expires < now) this.entries.delete(id);
  }
}

function isCommand(a: vscode.CodeAction | vscode.Command): a is vscode.Command {
  return typeof (a as vscode.Command).command === 'string';
}

async function fetchActions(uri: vscode.Uri, range: vscode.Range, only?: string): Promise<(vscode.CodeAction | vscode.Command)[]> {
  const result = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[] | undefined>(
    'vscode.executeCodeActionProvider',
    uri,
    range,
    only,
    RESOLVE_COUNT,
  );
  return (result ?? []).filter((a) => isCommand(a) || !a.disabled);
}

function fullRange(doc: vscode.TextDocument): vscode.Range {
  return new vscode.Range(0, 0, doc.lineCount, 0);
}

// ---------- get_code_actions ----------

export async function getCodeActions(ctx: HandlerContext, tracker: DiagnosticsTracker, cache: CodeActionCache, params: GetCodeActionsParams): Promise<ToolResult> {
  let doc: vscode.TextDocument;
  let range: vscode.Range;
  if (params.line === undefined && !params.symbol) {
    if (!params.path) throw new UserError('path is required.');
    doc = await openDoc(ctx, params.path);
    range = fullRange(doc);
  } else {
    const resolved = await resolvePosition(ctx, params);
    doc = resolved.doc;
    if (params.end_line !== undefined) {
      const endLine = Math.min(params.end_line, doc.lineCount) - 1;
      const endCol = params.end_column !== undefined ? params.end_column - 1 : doc.lineAt(endLine).text.length;
      range = new vscode.Range(resolved.pos, new vscode.Position(endLine, endCol));
    } else if (params.column === undefined && !params.symbol) {
      range = doc.lineAt(resolved.pos.line).range;
    } else {
      const word = doc.getWordRangeAtPosition(resolved.pos);
      range = word ?? new vscode.Range(resolved.pos, resolved.pos);
    }
  }

  const target = doc;
  const fetched = await withFreshDiagnostics(tracker, [doc.uri], FRESH_WAIT_MS, false, async () => ({
    actions: await fetchActions(target.uri, range, params.only),
    diags: vscode.languages.getDiagnostics(target.uri).filter((d) => d.range.intersection(range)),
  }));
  let actions = fetched.result.actions;
  const diags = fetched.result.diags;
  if (!params.only) {
    // Editor-only actions (snippet "surround with", AI rewrites) are noise for Claude.
    actions = actions.filter((a) => isCommand(a) || !a.kind || !(/^refactor\.surround/.test(a.kind.value) || /copilot/i.test(a.kind.value)));
  }
  const where = range.isSingleLine ? `${rel(ctx, doc.uri)}:${range.start.line + 1}` : `${rel(ctx, doc.uri)}:${range.start.line + 1}-${range.end.line + 1}`;
  const header: string[] = [];
  if (diags.length) {
    header.push('Diagnostics in range:');
    header.push(...diags.slice(0, 10).map((d) => '  ' + formatDiagnostic(rel(ctx, doc.uri), d)));
  }
  if (actions.length === 0) {
    return { text: `${header.join('\n')}${header.length ? '\n' : ''}No code actions available at ${where}${params.only ? ` for kind "${params.only}"` : ''}.` };
  }
  const lines = actions.slice(0, ctx.maxResults).map((a) => {
    const id = cache.add(a, doc.uri);
    if (isCommand(a)) return `  [${id}] ${a.title} (command)`;
    const tags = [a.kind?.value, a.isPreferred ? 'preferred' : '', a.edit ? '' : a.command ? 'runs command' : ''].filter(Boolean).join(', ');
    return `  [${id}] ${a.title}${tags ? ` (${tags})` : ''}`;
  });
  return {
    text: `${header.join('\n')}${header.length ? '\n' : ''}Code actions at ${where}:\n${lines.join('\n')}\nApply with apply_code_action { "id": <number> } within 2 minutes.`,
  };
}

// ---------- apply_code_action ----------

/** Applies a code action's edit and/or command, then saves every document that changed. */
async function runAction(ctx: HandlerContext, action: vscode.CodeAction | vscode.Command): Promise<string> {
  const changed = new Map<string, vscode.Uri>();
  const sub = vscode.workspace.onDidChangeTextDocument((e) => {
    if (e.contentChanges.length && e.document.uri.scheme === 'file') changed.set(e.document.uri.toString(), e.document.uri);
  });
  try {
    if (isCommand(action)) {
      await vscode.commands.executeCommand(action.command, ...(action.arguments ?? []));
    } else {
      if (action.edit && action.edit.size > 0) {
        const ok = await vscode.workspace.applyEdit(action.edit);
        if (!ok) throw new UserError('VS Code refused the edit (the file may have changed). Call get_code_actions again.');
        for (const [uri] of action.edit.entries()) changed.set(uri.toString(), uri);
      }
      if (action.command) await vscode.commands.executeCommand(action.command.command, ...(action.command.arguments ?? []));
    }
    // Commands often apply their edits asynchronously; give them a moment to land.
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    sub.dispose();
  }
  if (changed.size === 0) return 'The action ran but changed no files.';
  const uris = [...changed.values()];
  await saveUris(uris);
  if (!isCommand(action) && action.edit && !action.command) return formatChangedFiles(ctx, summarizeEdit(action.edit));
  return `Changed ${uris.length} file${uris.length === 1 ? '' : 's'} (saved):\n${uris.map((u) => `  ${rel(ctx, u)}`).join('\n')}`;
}

export async function applyCodeAction(ctx: HandlerContext, cache: CodeActionCache, params: ApplyCodeActionParams): Promise<ToolResult> {
  if (typeof params.id !== 'number') throw new UserError('id (number from get_code_actions) is required.');
  const entry = cache.get(params.id);
  if (!entry) throw new UserError(`Code action ${params.id} not found or expired (actions are kept for 2 minutes). Call get_code_actions again.`);
  const a = entry.action;
  if (params.dry_run) {
    if (!isCommand(a) && a.edit && a.edit.size > 0) {
      return { text: `Dry run: "${a.title}" would change:\n${await previewEdit(ctx, a.edit)}${a.command ? `\n(then runs command ${a.command.command})` : ''}` };
    }
    return { text: `"${a.title}" runs a command (${isCommand(a) ? a.command : a.command?.command ?? 'none'}); its changes cannot be previewed.` };
  }
  return { text: `Applied "${a.title}". ${await runAction(ctx, a)}` };
}

// ---------- organize_imports ----------

export async function organizeImports(ctx: HandlerContext, tracker: DiagnosticsTracker, params: FileEditParams): Promise<ToolResult> {
  if (!params.path) throw new UserError('path is required.');
  const doc = await openDoc(ctx, params.path);
  const kind = vscode.CodeActionKind.SourceOrganizeImports;
  let actions = (await fetchActions(doc.uri, fullRange(doc), kind.value)).filter((a) => !isCommand(a) && (!a.kind || kind.contains(a.kind)));
  let note = '';
  if (actions.length === 0) {
    // C# (Roslyn) and Pylance expose import cleanup as quick fixes instead of source.organizeImports;
    // those need current diagnostics.
    const removal = /^remove (all )?(unused imports|unnecessary usings)$/i;
    const { result: fixes } = await withFreshDiagnostics(tracker, [doc.uri], FRESH_WAIT_MS, false, async () =>
      (await fetchActions(doc.uri, fullRange(doc), vscode.CodeActionKind.QuickFix.value)).filter((a) => removal.test(a.title)),
    );
    fixes.sort((a, b) => Number(/ all /i.test(b.title)) - Number(/ all /i.test(a.title)));
    actions = fixes.slice(0, 1);
    note = ' (no organize-imports provider: removes unused imports only, order unchanged)';
  }
  if (actions.length === 0) {
    const source = (await fetchActions(doc.uri, fullRange(doc), 'source')).map((a) => a.title);
    const hint = source.length ? ` Available source actions: ${source.join('; ')}.` : '';
    return { text: `No organize-imports action and no unused imports to remove in ${rel(ctx, doc.uri)} (language: ${doc.languageId}).${hint}` };
  }
  const action = actions[0];
  if (params.dry_run) {
    if (!isCommand(action) && action.edit) return { text: `Dry run: "${action.title}"${note}:\n${await previewEdit(ctx, action.edit)}` };
    return { text: `"${action.title}"${note} runs a command; its changes cannot be previewed.` };
  }
  if (!isCommand(action) && action.edit && action.edit.size === 0 && !action.command) return { text: 'Imports already organized.' };
  return { text: `Applied "${action.title}"${note}. ${await runAction(ctx, action)}` };
}

// ---------- format_document ----------

export async function formatDocument(ctx: HandlerContext, params: FormatDocumentParams): Promise<ToolResult> {
  if (!params.path) throw new UserError('path is required.');
  const doc = await openDoc(ctx, params.path);
  const editorCfg = vscode.workspace.getConfiguration('editor', doc);
  const options: vscode.FormattingOptions = {
    tabSize: params.tab_size ?? editorCfg.get<number>('tabSize', 4),
    insertSpaces: params.insert_spaces ?? editorCfg.get<boolean>('insertSpaces', true),
  };
  const edits = (await vscode.commands.executeCommand<vscode.TextEdit[] | undefined>('vscode.executeFormatDocumentProvider', doc.uri, options)) ?? [];
  if (edits.length === 0) return { text: `No formatting changes for ${rel(ctx, doc.uri)} (already formatted, or no formatter is registered for ${doc.languageId}).` };
  const edit = new vscode.WorkspaceEdit();
  edit.set(doc.uri, edits);
  if (params.dry_run) return { text: `Dry run: formatting would change:\n${await previewEdit(ctx, edit)}` };
  return { text: `Formatted. ${await applyAndSave(ctx, edit)}` };
}
