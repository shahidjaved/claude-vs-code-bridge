import * as vscode from 'vscode';
import type {
  FindReferencesParams,
  FindSymbolParams,
  GetCallHierarchyParams,
  GetOutlineParams,
  GetTypeInfoParams,
  GoToDefinitionParams,
  ToolResult,
} from '../../../shared/protocol.ts';
import { markdownToPlain } from '../util/markdown.ts';
import { cleanContainerName, cleanSymbolName, type SymbolNode } from '../util/symbols.ts';
import {
  LineReader,
  UserError,
  formatLocation,
  getSymbolTree,
  inWorkspace,
  kindName,
  locRange,
  locUri,
  omittedNote,
  openDoc,
  rel,
  resolvePosition,
  searchWorkspaceSymbols,
  type AnyLocation,
  type HandlerContext,
} from '../util/vsc.ts';

// ---------- bridge_status ----------

const LANGUAGE_EXTENSIONS: { id: string; label: string }[] = [
  { id: 'ms-python.python', label: 'Python' },
  { id: 'ms-python.vscode-pylance', label: 'Pylance' },
  { id: 'ms-dotnettools.csharp', label: 'C#' },
  { id: 'ms-dotnettools.csdevkit', label: 'C# Dev Kit' },
  { id: 'vscode.typescript-language-features', label: 'TypeScript/JavaScript (built-in)' },
  { id: 'dbaeumer.vscode-eslint', label: 'ESLint' },
];

export async function status(ctx: HandlerContext, bridgeVersion: string, csharpState: string, policyLine: string): Promise<ToolResult> {
  const lines = [
    `Workspace: ${ctx.root}`,
    `VS Code ${vscode.version}, bridge ${bridgeVersion}, extension host pid ${process.pid}`,
    policyLine,
    'Language extensions:',
  ];
  for (const { id, label } of LANGUAGE_EXTENSIONS) {
    const ext = vscode.extensions.getExtension(id);
    const state = !ext ? 'not installed' : ext.isActive ? 'active' : 'installed, not active yet (activates when a matching file is opened)';
    const version = ext ? ` ${String((ext.packageJSON as { version?: unknown }).version ?? '')}` : '';
    lines.push(`  ${label} (${id}${version}): ${state}${id === 'ms-dotnettools.csharp' && ext?.isActive ? `, ${csharpState}` : ''}`);
  }
  const pyMode = vscode.workspace.getConfiguration('python.analysis', ctx.folder.uri).get<string>('diagnosticMode');
  if (vscode.extensions.getExtension('ms-python.vscode-pylance') && pyMode !== 'workspace') {
    lines.push(`Note: python.analysis.diagnosticMode is "${pyMode ?? 'openFilesOnly'}"; get_diagnostics opens files itself, but "workspace" gives whole-project results.`);
  }
  const openDocs = vscode.workspace.textDocuments.filter((d) => d.uri.scheme === 'file').length;
  lines.push(`Open documents: ${openDocs}`);
  return { text: lines.join('\n') };
}

// ---------- find_symbol ----------

export async function findSymbol(ctx: HandlerContext, params: FindSymbolParams): Promise<ToolResult> {
  if (!params.query?.trim()) throw new UserError('query is required.');
  const limit = params.limit ?? ctx.maxResults;
  const query = params.query.trim();
  const last = query.split('.').pop() ?? query;
  let results = await searchWorkspaceSymbols(ctx, last);
  if (params.kind) {
    const k = params.kind.toLowerCase();
    results = results.filter((s) => kindName(s.kind).toLowerCase() === k);
  }
  if (query.includes('.')) {
    const container = query.split('.').slice(0, -1).join('.').toLowerCase();
    const filtered = results.filter((s) => cleanContainerName(s.containerName).toLowerCase().endsWith(container));
    if (filtered.length) results = filtered;
  }
  const lq = last.toLowerCase();
  const score = (s: vscode.SymbolInformation): number => {
    const n = cleanSymbolName(s.name);
    const nameScore = n === last ? 0 : n.toLowerCase() === lq ? 1 : n.toLowerCase().startsWith(lq) ? 2 : 3;
    return nameScore + (inWorkspace(ctx, s.location.uri) ? 0 : 10);
  };
  results = [...results].sort((a, b) => score(a) - score(b) || rel(ctx, a.location.uri).localeCompare(rel(ctx, b.location.uri)));
  if (results.length === 0) return { text: `No symbols matching "${query}". (Workspace symbol search needs the language server to have indexed the project; if it just started, retry.)` };
  const reader = new LineReader();
  const shown = results.slice(0, limit);
  const lines = await Promise.all(
    shown.map(async (s) => {
      const c = cleanContainerName(s.containerName);
      const container = c ? `${c}.` : '';
      return `${kindName(s.kind)} ${container}${cleanSymbolName(s.name)}  ${await formatLocation(ctx, reader, s.location.uri, s.location.range.start)}`;
    }),
  );
  return { text: lines.join('\n') + omittedNote(results.length, shown.length) };
}

// ---------- get_outline ----------

export async function getOutline(ctx: HandlerContext, params: GetOutlineParams): Promise<ToolResult> {
  if (!params.path) throw new UserError('path is required.');
  const doc = await openDoc(ctx, params.path);
  const depth = Math.max(1, params.depth ?? 3);
  const tree = await getSymbolTree(doc);
  if (tree.length === 0) return { text: `${rel(ctx, doc.uri)} (${doc.lineCount} lines): no symbols reported (empty file, unsupported language, or language server still loading).` };
  const out: string[] = [`${rel(ctx, doc.uri)} (${doc.lineCount} lines)`];
  const maxLines = ctx.maxResults * 4;
  let total = 0;
  const CALLABLE = new Set(['Function', 'Method', 'Constructor']);
  const walk = (nodes: SymbolNode[], level: number, parentKind = ''): void => {
    for (const n of [...nodes].sort((a, b) => a.rangeStart.line - b.rangeStart.line)) {
      // Locals and parameters inside functions are noise in an outline.
      if (CALLABLE.has(parentKind) && (n.kind === 'Variable' || n.kind === 'Constant')) continue;
      total++;
      if (out.length <= maxLines) {
        const span = n.rangeStart.line === n.rangeEnd.line ? `L${n.rangeStart.line + 1}` : `L${n.rangeStart.line + 1}-${n.rangeEnd.line + 1}`;
        out.push(`${'  '.repeat(level)}${n.kind} ${n.name}  ${span}`);
      }
      if (level + 1 < depth) walk(n.children, level + 1, n.kind);
    }
  };
  walk(tree, 0);
  return { text: out.join('\n') + omittedNote(total, out.length - 1) };
}

// ---------- go_to_definition ----------

const DEFINITION_COMMANDS: Record<NonNullable<GoToDefinitionParams['kind']>, string> = {
  definition: 'vscode.executeDefinitionProvider',
  type_definition: 'vscode.executeTypeDefinitionProvider',
  implementation: 'vscode.executeImplementationProvider',
  declaration: 'vscode.executeDeclarationProvider',
};

async function locations(command: string, uri: vscode.Uri, pos: vscode.Position): Promise<AnyLocation[]> {
  const r = await vscode.commands.executeCommand<AnyLocation[] | AnyLocation | undefined>(command, uri, pos);
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

function dedupe(locs: AnyLocation[]): AnyLocation[] {
  const seen = new Set<string>();
  return locs.filter((l) => {
    const r = locRange(l);
    const key = `${locUri(l).toString()}#${r.start.line}:${r.start.character}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function goToDefinition(ctx: HandlerContext, params: GoToDefinitionParams): Promise<ToolResult> {
  const kind = params.kind ?? 'definition';
  const command = DEFINITION_COMMANDS[kind];
  if (!command) throw new UserError('kind must be one of definition, type_definition, implementation, declaration.');
  const { doc, pos } = await resolvePosition(ctx, params);
  const locs = dedupe(await locations(command, doc.uri, pos));
  const word = doc.getText(doc.getWordRangeAtPosition(pos)) || '?';
  if (locs.length === 0) return { text: `No ${kind.replace('_', ' ')} found for "${word}" at ${rel(ctx, doc.uri)}:${pos.line + 1}:${pos.character + 1}.` };
  const reader = new LineReader();
  const shown = locs.slice(0, ctx.maxResults);
  const lines = await Promise.all(shown.map((l) => formatLocation(ctx, reader, locUri(l), locRange(l).start)));
  return { text: `${kind.replace('_', ' ')} of "${word}":\n${lines.join('\n')}${omittedNote(locs.length, shown.length)}` };
}

// ---------- find_references ----------

export async function findReferences(ctx: HandlerContext, params: FindReferencesParams): Promise<ToolResult> {
  const limit = params.limit ?? ctx.maxResults;
  const { doc, pos } = await resolvePosition(ctx, params);
  const word = doc.getText(doc.getWordRangeAtPosition(pos)) || '?';
  let refs = (await vscode.commands.executeCommand<vscode.Location[] | undefined>('vscode.executeReferenceProvider', doc.uri, pos)) ?? [];
  if (!params.include_declaration) {
    const defs = await locations('vscode.executeDefinitionProvider', doc.uri, pos);
    refs = refs.filter((r) => !defs.some((d) => locUri(d).toString() === r.uri.toString() && r.range.contains(locRange(d).start)));
  }
  refs = dedupe(refs) as vscode.Location[];
  refs.sort((a, b) => rel(ctx, a.uri).localeCompare(rel(ctx, b.uri)) || a.range.start.line - b.range.start.line);
  if (refs.length === 0) return { text: `No references to "${word}" found${params.include_declaration ? '' : ' (excluding the declaration)'}.` };
  const reader = new LineReader();
  const shown = refs.slice(0, limit);
  const out: string[] = [];
  let currentFile = '';
  for (const r of shown) {
    const file = rel(ctx, r.uri);
    if (file !== currentFile) {
      out.push(file);
      currentFile = file;
    }
    out.push(`  ${r.range.start.line + 1}:${r.range.start.character + 1}  ${await reader.snippet(r.uri, r.range.start.line)}`);
  }
  const files = new Set(refs.map((r) => r.uri.toString())).size;
  return { text: `${refs.length} reference${refs.length === 1 ? '' : 's'} to "${word}" in ${files} file${files === 1 ? '' : 's'}:\n${out.join('\n')}${omittedNote(refs.length, shown.length)}` };
}

// ---------- get_type_info ----------

export async function getTypeInfo(ctx: HandlerContext, params: GetTypeInfoParams): Promise<ToolResult> {
  const { doc, pos } = await resolvePosition(ctx, params);
  const hovers = (await vscode.commands.executeCommand<vscode.Hover[] | undefined>('vscode.executeHoverProvider', doc.uri, pos)) ?? [];
  const parts: string[] = [];
  for (const h of hovers) {
    for (const c of h.contents) {
      if (typeof c === 'string') parts.push(markdownToPlain(c));
      else if ('language' in c) parts.push(c.value);
      else parts.push(markdownToPlain(c.value));
    }
  }
  const text = [...new Set(parts.map((p) => p.trim()).filter(Boolean))].join('\n\n');
  const where = `${rel(ctx, doc.uri)}:${pos.line + 1}:${pos.character + 1}`;
  if (!text) return { text: `No type information at ${where} ("${doc.getText(doc.getWordRangeAtPosition(pos))}").` };
  const capped = text.length > 2500 ? text.slice(0, 2500) + '\n… (truncated)' : text;
  return { text: capped };
}

// ---------- get_call_hierarchy ----------

function itemLabel(ctx: HandlerContext, item: vscode.CallHierarchyItem): string {
  const d = item.detail?.trim();
  const detail = d ? (d.startsWith('(') ? ` ${d}` : ` (${d})`) : '';
  return `${kindName(item.kind)} ${item.name}${detail}  ${rel(ctx, item.uri)}:${item.selectionRange.start.line + 1}`;
}

export async function getCallHierarchy(ctx: HandlerContext, params: GetCallHierarchyParams): Promise<ToolResult> {
  const direction = params.direction ?? 'incoming';
  const depth = Math.min(Math.max(params.depth ?? 1, 1), 4);
  const limit = params.limit ?? ctx.maxResults;
  const { doc, pos } = await resolvePosition(ctx, params);
  const items = (await vscode.commands.executeCommand<vscode.CallHierarchyItem[] | undefined>('vscode.prepareCallHierarchy', doc.uri, pos)) ?? [];
  if (items.length === 0) return { text: `No call hierarchy available at ${rel(ctx, doc.uri)}:${pos.line + 1}:${pos.character + 1} (not a function/method, or the language server does not support it).` };
  const reader = new LineReader();
  const out: string[] = [];
  let emitted = 0;
  let total = 0;

  const expand = async (item: vscode.CallHierarchyItem, dir: 'incoming' | 'outgoing', level: number, seen: Set<string>): Promise<void> => {
    if (level > depth) return;
    const key = `${item.uri.toString()}#${item.selectionRange.start.line}:${item.selectionRange.start.character}`;
    if (seen.has(key)) return;
    const nextSeen = new Set(seen).add(key);
    const indent = '  '.repeat(level);
    if (dir === 'incoming') {
      const calls = (await vscode.commands.executeCommand<vscode.CallHierarchyIncomingCall[] | undefined>('vscode.provideIncomingCalls', item)) ?? [];
      for (const c of calls) {
        total++;
        if (emitted >= limit) continue;
        emitted++;
        const at = c.fromRanges[0];
        const site = at ? `  call at ${at.start.line + 1}:${at.start.character + 1}: ${await reader.snippet(c.from.uri, at.start.line)}` : '';
        out.push(`${indent}${itemLabel(ctx, c.from)}${c.fromRanges.length > 1 ? ` [${c.fromRanges.length} calls]` : ''}${site}`);
        await expand(c.from, dir, level + 1, nextSeen);
      }
    } else {
      const calls = (await vscode.commands.executeCommand<vscode.CallHierarchyOutgoingCall[] | undefined>('vscode.provideOutgoingCalls', item)) ?? [];
      for (const c of calls) {
        total++;
        if (emitted >= limit) continue;
        emitted++;
        const at = c.fromRanges[0];
        const site = at ? `  called at ${rel(ctx, item.uri)}:${at.start.line + 1}` : '';
        out.push(`${indent}${itemLabel(ctx, c.to)}${site}`);
        await expand(c.to, dir, level + 1, nextSeen);
      }
    }
  };

  for (const item of items) {
    out.push(itemLabel(ctx, item));
    for (const dir of direction === 'both' ? (['incoming', 'outgoing'] as const) : [direction]) {
      out.push(dir === 'incoming' ? ' Incoming calls (callers):' : ' Outgoing calls (callees):');
      const before = out.length;
      await expand(item, dir, 1, new Set());
      if (out.length === before) out.push('  (none)');
    }
  }
  return { text: out.join('\n') + omittedNote(total, emitted) };
}
