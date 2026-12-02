// What the user is looking at, plus completions, signature help, and showing files and diffs.
import * as vscode from 'vscode';
import type { CompletionParams, GetEditorContextParams, ShowDiffParams, ShowInEditorParams, SignatureHelpParams, ToolResult } from '../../../shared/protocol.ts';
import { gitApi, repositoryFor } from '../util/git.ts';
import { markdownToPlain } from '../util/markdown.ts';
import { UserError, omittedNote, rel, resolvePosition, workspaceUri, type HandlerContext } from '../util/vsc.ts';

const MAX_TABS = 30;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function openTabs(ctx: HandlerContext): string {
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputText);
  if (!tabs.length) return 'open tabs: none';
  const names = tabs.slice(0, MAX_TABS).map((t) => `${rel(ctx, (t.input as vscode.TabInputText).uri)}${t.isDirty ? '*' : ''}`);
  return `open tabs (${tabs.length}): ${names.join(', ')}${tabs.length > MAX_TABS ? ', …' : ''}`;
}

/** Lines describing the active editor; reused by understand_current_context. */
export function describeActiveEditor(ctx: HandlerContext, maxChars: number): string[] {
  const ed = vscode.window.activeTextEditor;
  if (!ed) return ['No active text editor.', openTabs(ctx)];
  const doc = ed.document;
  const lines = [`active: ${rel(ctx, doc.uri)} (${doc.languageId}${doc.isDirty ? ', unsaved changes' : ''}, ${plural(doc.lineCount, 'line')})`];
  const c = ed.selection.active;
  lines.push(`cursor: ${c.line + 1}:${c.character + 1}`);
  let budget = maxChars;
  for (const sel of ed.selections.filter((s) => !s.isEmpty).slice(0, 3)) {
    const n = sel.end.line - sel.start.line + 1;
    lines.push(`selection ${sel.start.line + 1}:${sel.start.character + 1}-${sel.end.line + 1}:${sel.end.character + 1} (${plural(n, 'line')}):`);
    const text = doc.getText(sel);
    const shown = text.slice(0, Math.max(0, budget));
    budget -= shown.length;
    lines.push(...shown.split(/\r?\n/).map((l) => `  ${l}`));
    if (shown.length < text.length) lines.push(`  … (truncated, ${text.length} chars selected)`);
  }
  const vis = ed.visibleRanges[0];
  if (vis) lines.push(`visible: lines ${vis.start.line + 1}-${vis.end.line + 1}`);
  lines.push(openTabs(ctx));
  return lines;
}

export function getEditorContext(ctx: HandlerContext, p: GetEditorContextParams): ToolResult {
  return { text: describeActiveEditor(ctx, Math.max(0, Math.min(p.max_selection_chars ?? 2000, 20000))).join('\n') };
}

function labelOf(item: vscode.CompletionItem): string {
  return typeof item.label === 'string' ? item.label : item.label.label;
}

export async function getCompletions(ctx: HandlerContext, p: CompletionParams): Promise<ToolResult> {
  const { doc, pos } = await resolvePosition(ctx, p);
  const list = await vscode.commands.executeCommand<vscode.CompletionList | undefined>('vscode.executeCompletionItemProvider', doc.uri, pos, p.trigger);
  const prefix = (/[\w$]*$/.exec(doc.lineAt(pos.line).text.slice(0, pos.character))?.[0] ?? '').toLowerCase();
  const items = (list?.items ?? [])
    .filter((i) => !prefix || labelOf(i).toLowerCase().startsWith(prefix))
    .sort((a, b) => (a.sortText ?? labelOf(a)).localeCompare(b.sortText ?? labelOf(b)));
  const where = `${rel(ctx, doc.uri)}:${pos.line + 1}:${pos.character + 1}`;
  if (!items.length) return { text: `NOT_FOUND: no completions at ${where}.` };
  const limit = Math.max(1, p.limit ?? ctx.maxResults);
  const lines = items.slice(0, limit).map((i) => {
    const kind = i.kind !== undefined ? vscode.CompletionItemKind[i.kind] : 'Text';
    const detail = i.detail ?? (typeof i.label === 'string' ? undefined : i.label.detail);
    return `${labelOf(i)} (${kind})${detail ? ` ${detail.replace(/\s+/g, ' ').trim()}` : ''}`;
  });
  return { text: `${lines.join('\n')}${omittedNote(items.length, lines.length)}` };
}

function paramName(sig: vscode.SignatureInformation, i: number): string | undefined {
  const param = sig.parameters[i];
  if (!param) return undefined;
  const label = typeof param.label === 'string' ? param.label : sig.label.slice(param.label[0], param.label[1]);
  return label.split(/[:=?]/)[0].replace(/^\.\.\./, '').trim();
}

function docText(d: string | vscode.MarkdownString | undefined): string {
  if (!d) return '';
  return markdownToPlain(typeof d === 'string' ? d : d.value).trim();
}

export async function getSignatureHelp(ctx: HandlerContext, p: SignatureHelpParams): Promise<ToolResult> {
  const { doc, pos } = await resolvePosition(ctx, p);
  const help = await vscode.commands.executeCommand<vscode.SignatureHelp | undefined>('vscode.executeSignatureHelpProvider', doc.uri, pos, p.trigger);
  if (!help || !help.signatures.length) {
    return { text: `NOT_FOUND: no signature help at ${rel(ctx, doc.uri)}:${pos.line + 1}:${pos.character + 1} (the position must be inside a call's parentheses).` };
  }
  const lines: string[] = [];
  help.signatures.forEach((s, i) => lines.push(`${i === help.activeSignature ? '→' : ' '} ${s.label}`));
  const active = help.signatures[help.activeSignature] ?? help.signatures[0];
  const paramIndex = active.activeParameter ?? help.activeParameter;
  const name = paramName(active, paramIndex);
  if (name) lines.push(`active parameter: ${name}`);
  const paramDoc = docText(active.parameters[paramIndex]?.documentation);
  if (paramDoc) lines.push(`  ${paramDoc}`);
  const sigDoc = docText(active.documentation);
  if (sigDoc) lines.push(sigDoc.length > 800 ? `${sigDoc.slice(0, 799)}…` : sigDoc);
  return { text: lines.join('\n') };
}

export async function showInEditor(ctx: HandlerContext, p: ShowInEditorParams): Promise<ToolResult> {
  const uri = workspaceUri(ctx, p.path);
  let doc: vscode.TextDocument;
  try {
    doc = await vscode.workspace.openTextDocument(uri);
  } catch {
    throw new UserError(`NOT_FOUND: ${p.path} does not exist or is not a text file.`);
  }
  if (p.line === undefined) {
    await vscode.window.showTextDocument(doc, { preview: false });
    return { text: `Opened ${rel(ctx, uri)}` };
  }
  const start = Math.min(Math.max(1, p.line), doc.lineCount);
  const end = Math.min(Math.max(start, p.end_line ?? start), doc.lineCount);
  const range = new vscode.Range(start - 1, 0, end - 1, doc.lineAt(end - 1).text.length);
  const editor = await vscode.window.showTextDocument(doc, { preview: false, selection: range });
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  return { text: `Opened ${rel(ctx, uri)} at ${start}-${end}` };
}

export async function showDiff(ctx: HandlerContext, p: ShowDiffParams): Promise<ToolResult> {
  const right = workspaceUri(ctx, p.path);
  try {
    await vscode.workspace.fs.stat(right);
  } catch {
    throw new UserError(`NOT_FOUND: ${p.path} does not exist.`);
  }
  if (p.against) {
    const left = workspaceUri(ctx, p.against);
    await vscode.commands.executeCommand('vscode.diff', left, right, `${rel(ctx, left)} ↔ ${rel(ctx, right)}`, { preview: false });
    return { text: `Opened diff: ${rel(ctx, left)} ↔ ${rel(ctx, right)}` };
  }
  const api = await gitApi();
  if (!api) throw new UserError('CAPABILITY_UNAVAILABLE: the git extension is not active; pass "against" to compare two files.');
  if (!(await repositoryFor(api, right))) throw new UserError(`CAPABILITY_UNAVAILABLE: ${p.path} is not in a git repository; pass "against" to compare two files.`);
  const left = api.toGitUri(right, 'HEAD');
  await vscode.commands.executeCommand('vscode.diff', left, right, `${rel(ctx, right)} (HEAD ↔ working tree)`, { preview: false });
  return { text: `Opened diff: ${rel(ctx, right)} HEAD ↔ working tree` };
}
