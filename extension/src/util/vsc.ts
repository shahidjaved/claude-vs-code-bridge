import * as vscode from 'vscode';
import type { PositionInput } from '../../../shared/protocol.ts';
import { isInside, toAbsolute, toRelative } from './paths.ts';
import { findIdentifierOnLine, snippet, toZeroBased } from './positions.ts';
import { cleanContainerName, cleanSymbolName, resolveSymbol, type FlatSymbol, type SymbolNode } from './symbols.ts';

/** An error whose message is shown to Claude as-is (no stack). */
export class UserError extends Error {}

export interface HandlerContext {
  folder: vscode.WorkspaceFolder;
  root: string;
  maxResults: number;
  log: vscode.LogOutputChannel;
}

export const SOURCE_GLOB = '**/*.{py,pyi,cs,ts,tsx,mts,cts,js,jsx,mjs,cjs}';
export const EXCLUDE_GLOB = '**/{node_modules,bin,obj,.venv,venv,env,.git,dist,out,build,__pycache__,.vscode-test,.mypy_cache,.pytest_cache}/**';

export function rel(ctx: HandlerContext, uri: vscode.Uri): string {
  return uri.scheme === 'file' ? toRelative(ctx.root, uri.fsPath) : uri.toString();
}

export function uriFor(ctx: HandlerContext, p: string): vscode.Uri {
  return vscode.Uri.file(toAbsolute(ctx.root, p));
}

export function inWorkspace(ctx: HandlerContext, uri: vscode.Uri): boolean {
  return uri.scheme === 'file' && isInside(ctx.root, uri.fsPath);
}

/** A path input as a URI, refusing anything outside the workspace folder. */
export function workspaceUri(ctx: HandlerContext, p: string): vscode.Uri {
  const uri = uriFor(ctx, p);
  if (!inWorkspace(ctx, uri)) throw new UserError(`INVALID_INPUT: path is outside the workspace: ${p}`);
  return uri;
}

export async function openDoc(ctx: HandlerContext, p: string): Promise<vscode.TextDocument> {
  // Every position-based tool opens its file here, so this is where the workspace boundary holds.
  const uri = workspaceUri(ctx, p);
  try {
    return await vscode.workspace.openTextDocument(uri);
  } catch {
    throw new UserError(`File not found or not readable: ${toRelative(ctx.root, uri.fsPath)}`);
  }
}

export const SYMBOL_KIND_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(vscode.SymbolKind)
    .filter(([, v]) => typeof v === 'number')
    .map(([k, v]) => [v as number, k]),
);

export function kindName(kind: vscode.SymbolKind): string {
  return SYMBOL_KIND_NAMES[kind] ?? 'Symbol';
}

/** Reads single lines for snippets, using open documents first and caching file reads per request. */
export class LineReader {
  private readonly cache = new Map<string, string[]>();

  async line(uri: vscode.Uri, zeroLine: number): Promise<string> {
    const key = uri.toString();
    let lines = this.cache.get(key);
    if (!lines) {
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
      if (open) {
        lines = open.getText().split(/\r?\n/);
      } else {
        try {
          const bytes = await vscode.workspace.fs.readFile(uri);
          lines = new TextDecoder('utf-8').decode(bytes).split(/\r?\n/);
        } catch {
          lines = [];
        }
      }
      this.cache.set(key, lines);
    }
    return lines[zeroLine] ?? '';
  }

  async snippet(uri: vscode.Uri, zeroLine: number): Promise<string> {
    return snippet(await this.line(uri, zeroLine));
  }
}

export async function formatLocation(ctx: HandlerContext, reader: LineReader, uri: vscode.Uri, pos: vscode.Position): Promise<string> {
  const s = await reader.snippet(uri, pos.line);
  return `${rel(ctx, uri)}:${pos.line + 1}:${pos.character + 1}${s ? `  ${s}` : ''}`;
}

export function omittedNote(total: number, shown: number): string {
  return total > shown ? `\n(${total - shown} more omitted; narrow the query or raise limit)` : '';
}

/** Polls `fn` until `ok(result)` or the deadline. Language servers often return nothing while starting. */
export async function retryUntil<T>(fn: () => Thenable<T> | Promise<T>, ok: (v: T) => boolean, timeoutMs: number, intervalMs = 400): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await fn();
  while (!ok(last) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
    last = await fn();
  }
  return last;
}

function toNode(s: vscode.DocumentSymbol): SymbolNode {
  return {
    name: s.name,
    kind: kindName(s.kind),
    selectionStart: { line: s.selectionRange.start.line, character: s.selectionRange.start.character },
    rangeStart: { line: s.range.start.line, character: s.range.start.character },
    rangeEnd: { line: s.range.end.line, character: s.range.end.character },
    children: s.children.map(toNode),
  };
}

/** Document symbols as a plain tree. Flat SymbolInformation results are nested by containerName. */
export async function getSymbolTree(doc: vscode.TextDocument, waitMs = 5000): Promise<SymbolNode[]> {
  const result = await retryUntil(
    () =>
      vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined>(
        'vscode.executeDocumentSymbolProvider',
        doc.uri,
      ),
    (r) => Array.isArray(r) && r.length > 0,
    doc.getText().trim() ? waitMs : 0,
  );
  if (!result || result.length === 0) return [];
  if ('children' in result[0]) return (result as vscode.DocumentSymbol[]).map(toNode);
  const infos = result as vscode.SymbolInformation[];
  const nodes: SymbolNode[] = infos.map((i) => ({
    name: i.name,
    kind: kindName(i.kind),
    selectionStart: { line: i.location.range.start.line, character: i.location.range.start.character },
    rangeStart: { line: i.location.range.start.line, character: i.location.range.start.character },
    rangeEnd: { line: i.location.range.end.line, character: i.location.range.end.character },
    children: [],
  }));
  const byName = new Map<string, SymbolNode>();
  nodes.forEach((n) => byName.set(cleanSymbolName(n.name), n));
  const roots: SymbolNode[] = [];
  infos.forEach((info, idx) => {
    const parent = info.containerName ? byName.get(cleanSymbolName(info.containerName.split('.').pop() ?? '')) : undefined;
    if (parent && parent !== nodes[idx]) parent.children.push(nodes[idx]);
    else roots.push(nodes[idx]);
  });
  return roots;
}

function describeCandidates(list: FlatSymbol[]): string {
  return list
    .slice(0, 15)
    .map((s) => `  ${s.kind} ${s.qualifiedName} (line ${s.node.selectionStart.line + 1})`)
    .join('\n');
}

export interface ResolvedPosition {
  doc: vscode.TextDocument;
  pos: vscode.Position;
  /** Symbol node when the position came from a symbol name. */
  symbol?: SymbolNode;
}

/** Opens one file per language so servers that only index open projects (tsserver) wake up. */
export async function warmUpLanguages(ctx: HandlerContext): Promise<void> {
  const groups = ['**/*.{ts,tsx,mts,cts}', '**/*.{js,jsx,mjs,cjs}', '**/*.py', '**/*.cs'];
  for (const g of groups) {
    const files = await vscode.workspace.findFiles(new vscode.RelativePattern(ctx.folder, g), EXCLUDE_GLOB, 1);
    if (files[0]) await vscode.workspace.openTextDocument(files[0]).then(undefined, () => undefined);
  }
}

async function workspaceSymbols(query: string): Promise<vscode.SymbolInformation[]> {
  return (await vscode.commands.executeCommand<vscode.SymbolInformation[] | undefined>('vscode.executeWorkspaceSymbolProvider', query)) ?? [];
}

export async function searchWorkspaceSymbols(ctx: HandlerContext, query: string): Promise<vscode.SymbolInformation[]> {
  let found = await workspaceSymbols(query);
  if (found.length === 0) {
    await warmUpLanguages(ctx);
    found = await retryUntil(() => workspaceSymbols(query), (r) => r.length > 0, 6000, 500);
  }
  return found;
}

/** Resolves `{path, line, column}` or `{path?, symbol}` to a document position. */
export async function resolvePosition(ctx: HandlerContext, input: PositionInput): Promise<ResolvedPosition> {
  if (!input.path && !input.symbol) throw new UserError('Provide `path` with `line` (and optional `column`), or a `symbol` name.');

  if (!input.path && input.symbol) {
    const parts = input.symbol.replace(/::|#/g, '.').split('.');
    const last = parts[parts.length - 1];
    const container = parts.slice(0, -1).join('.');
    const all = await searchWorkspaceSymbols(ctx, last);
    let matches = all.filter((s) => cleanSymbolName(s.name) === last);
    if (container) matches = matches.filter((s) => cleanContainerName(s.containerName).endsWith(container));
    const inWs = matches.filter((s) => inWorkspace(ctx, s.location.uri));
    if (inWs.length) matches = inWs;
    if (matches.length === 0) throw new UserError(`Symbol "${input.symbol}" not found in the workspace. Try find_symbol with a partial name.`);
    const uniqueFiles = new Set(matches.map((m) => m.location.uri.toString()));
    if (matches.length > 1 && uniqueFiles.size > 1) {
      const lines = matches
        .slice(0, 15)
        .map((m) => `  ${kindName(m.kind)} ${m.containerName ? cleanContainerName(m.containerName) + '.' : ''}${cleanSymbolName(m.name)}  ${rel(ctx, m.location.uri)}:${m.location.range.start.line + 1}`);
      throw new UserError(`"${input.symbol}" is ambiguous. Pass path (and/or line) for one of:\n${lines.join('\n')}`);
    }
    const target = matches[0];
    try {
      return await resolvePosition(ctx, { path: rel(ctx, target.location.uri), symbol: input.symbol });
    } catch {
      // Document symbols disagree with the workspace index; fall back to the indexed line.
      return resolvePosition(ctx, { path: rel(ctx, target.location.uri), line: target.location.range.start.line + 1, symbol: last });
    }
  }

  const doc = await openDoc(ctx, input.path as string);

  if (input.line !== undefined) {
    let column = input.column;
    if (column === undefined && input.symbol) {
      if (input.line < 1 || input.line > doc.lineCount) throw new UserError(`line ${input.line} is outside the file (${doc.lineCount} lines).`);
      const name = cleanSymbolName(input.symbol.split('.').pop() ?? input.symbol);
      const idx = findIdentifierOnLine(doc.lineAt(input.line - 1).text, name);
      if (idx < 0) throw new UserError(`"${name}" does not appear on line ${input.line} of ${input.path}.`);
      column = idx + 1;
    }
    try {
      const z = toZeroBased(input.line, column, doc.lineCount, (l) => doc.lineAt(l).text);
      return { doc, pos: new vscode.Position(z.line, z.character) };
    } catch (err) {
      throw new UserError((err as Error).message);
    }
  }

  const tree = await getSymbolTree(doc);
  if (tree.length === 0) throw new UserError(`No symbols reported for ${input.path}. The language server may still be loading; retry, or pass line/column.`);
  const match = resolveSymbol(tree, input.symbol as string);
  if (match.status === 'found') {
    const s = match.symbol.node.selectionStart;
    let pos = new vscode.Position(s.line, s.character);
    // Some servers put the selection start on a keyword or decorator; snap to the name if it is on that line.
    const lineText = doc.lineAt(s.line).text;
    const idx = findIdentifierOnLine(lineText.slice(s.character), match.symbol.name);
    if (idx > 0) pos = new vscode.Position(s.line, s.character + idx);
    return { doc, pos, symbol: match.symbol.node };
  }
  if (match.status === 'ambiguous') {
    throw new UserError(`"${input.symbol}" is ambiguous in ${input.path}. Use a qualified name or pass line:\n${describeCandidates(match.candidates)}`);
  }
  const hint = match.suggestions.length ? `\nSimilar symbols:\n${describeCandidates(match.suggestions)}` : '';
  throw new UserError(`Symbol "${input.symbol}" not found in ${input.path}.${hint}`);
}

export type AnyLocation = vscode.Location | vscode.LocationLink;

export function locUri(l: AnyLocation): vscode.Uri {
  return 'targetUri' in l ? l.targetUri : l.uri;
}

export function locRange(l: AnyLocation): vscode.Range {
  return 'targetUri' in l ? (l.targetSelectionRange ?? l.targetRange) : l.range;
}

// ---------- WorkspaceEdit helpers ----------

export interface EditSummary {
  files: { uri: vscode.Uri; edits: number; lines: number }[];
}

export function summarizeEdit(edit: vscode.WorkspaceEdit): EditSummary {
  const files = edit.entries().map(([uri, edits]) => {
    const touched = new Set<number>();
    for (const e of edits) {
      for (let l = e.range.start.line; l <= e.range.end.line; l++) touched.add(l);
      const added = e.newText.split('\n').length - 1;
      for (let i = 1; i <= added; i++) touched.add(e.range.start.line + i);
    }
    return { uri, edits: edits.length, lines: touched.size };
  });
  return { files };
}

/** Renders a preview of each text edit (first few per file). */
export async function previewEdit(ctx: HandlerContext, edit: vscode.WorkspaceEdit, perFile = 8): Promise<string> {
  const out: string[] = [];
  const entries = edit.entries();
  for (const [uri, edits] of entries) {
    out.push(`${rel(ctx, uri)} (${edits.length} edit${edits.length === 1 ? '' : 's'})`);
    let doc: vscode.TextDocument | undefined;
    try {
      doc = await vscode.workspace.openTextDocument(uri);
    } catch {
      doc = undefined;
    }
    const sorted = [...edits].sort((a, b) => a.range.start.compareTo(b.range.start));
    for (const e of sorted.slice(0, perFile)) {
      const oldText = doc ? doc.getText(e.range) : '';
      const show = (t: string): string => JSON.stringify(t.length > 80 ? t.slice(0, 79) + '…' : t);
      out.push(`  L${e.range.start.line + 1}:${e.range.start.character + 1}  ${show(oldText)} → ${show(e.newText)}`);
    }
    if (sorted.length > perFile) out.push(`  … ${sorted.length - perFile} more edits`);
  }
  return out.join('\n');
}

export async function saveUris(uris: Iterable<vscode.Uri>): Promise<void> {
  for (const uri of uris) {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString()) ?? (await vscode.workspace.openTextDocument(uri));
    if (doc.isDirty) await doc.save();
  }
}

/** Applies a WorkspaceEdit, saves every touched document, and returns a short summary. */
export async function applyAndSave(ctx: HandlerContext, edit: vscode.WorkspaceEdit): Promise<string> {
  const summary = summarizeEdit(edit);
  if (summary.files.length === 0) return 'No changes.';
  const ok = await vscode.workspace.applyEdit(edit);
  if (!ok) throw new UserError('VS Code refused the edit (a file may have changed meanwhile). Retry the request.');
  await saveUris(summary.files.map((f) => f.uri));
  return formatChangedFiles(ctx, summary);
}

export function formatChangedFiles(ctx: HandlerContext, summary: EditSummary): string {
  const lines = summary.files.map((f) => `  ${rel(ctx, f.uri)}  (${f.edits} edit${f.edits === 1 ? '' : 's'}, ${f.lines} line${f.lines === 1 ? '' : 's'})`);
  return `Changed ${summary.files.length} file${summary.files.length === 1 ? '' : 's'} (saved):\n${lines.join('\n')}`;
}
