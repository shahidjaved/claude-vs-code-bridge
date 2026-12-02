// Debug status, installed extensions, and VS Code commands (list and run, with a denylist).
import * as vscode from 'vscode';
import { isDeniedCommand } from '../../../shared/policy.ts';
import type { ExecuteCommandParams, ListCommandsParams, ListExtensionsParams, ToolResult } from '../../../shared/protocol.ts';
import { UserError, inWorkspace, rel, workspaceUri, type HandlerContext } from '../util/vsc.ts';
import type { DebugManager } from './debug.ts';

const MAX_RESULT_CHARS = 2000;

export async function debugStatus(ctx: HandlerContext, debug: DebugManager): Promise<ToolResult> {
  return { text: (await debug.statusLines(ctx)).join('\n') };
}

export function listExtensions(ctx: HandlerContext, p: ListExtensionsParams): ToolResult {
  const filter = p.filter?.toLowerCase();
  const exts = vscode.extensions.all
    .filter((e) => p.include_builtin || !(e.packageJSON as { isBuiltin?: boolean }).isBuiltin)
    .filter((e) => {
      if (!filter) return true;
      const name = String((e.packageJSON as { displayName?: unknown }).displayName ?? '');
      return e.id.toLowerCase().includes(filter) || name.toLowerCase().includes(filter);
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  if (!exts.length) return { text: filter ? `No extensions match "${p.filter}".` : 'No extensions installed.' };
  const lines = exts.slice(0, ctx.maxResults).map((e) => {
    const pj = e.packageJSON as { version?: string; displayName?: string };
    return `${e.id} ${pj.version ?? '?'}${e.isActive ? ' *' : ''}${pj.displayName ? `  ${pj.displayName}` : ''}`;
  });
  const more = exts.length > lines.length ? `\n… ${exts.length - lines.length} more (use filter)` : '';
  return { text: `${exts.length} extension${exts.length === 1 ? '' : 's'} (* = active):\n${lines.join('\n')}${more}` };
}

export async function listCommands(ctx: HandlerContext, p: ListCommandsParams): Promise<ToolResult> {
  const filter = (p.filter ?? '').trim().toLowerCase();
  if (filter.length < 2) throw new UserError('INVALID_INPUT: filter must be at least 2 characters (there are thousands of commands).');
  const all = await vscode.commands.getCommands(true);
  const hits = all.filter((c) => c.toLowerCase().includes(filter)).sort();
  if (!hits.length) return { text: `No commands contain "${p.filter}".` };
  const shown = hits.slice(0, ctx.maxResults).map((c) => (isDeniedCommand(c) ? `${c}  (blocked for execute_command)` : c));
  const more = hits.length > shown.length ? `\n… ${hits.length - shown.length} more (narrow the filter)` : '';
  return { text: `${shown.join('\n')}${more}` };
}

/** JSON for a command's result: URIs become paths, cycles and functions are dropped. */
function render(ctx: HandlerContext, value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    const json = JSON.stringify(value, (_k, v: unknown) => {
      if (v instanceof vscode.Uri) return v.scheme === 'file' ? rel(ctx, v) : v.toString();
      if (typeof v === 'function') return undefined;
      if (v && typeof v === 'object') {
        if (seen.has(v)) return '[circular]';
        seen.add(v);
      }
      return v;
    });
    return json ?? String(value);
  } catch {
    return '[unserializable result]';
  }
}

export async function executeCommand(ctx: HandlerContext, p: ExecuteCommandParams): Promise<ToolResult> {
  const id = p.command.trim();
  if (isDeniedCommand(id)) throw new UserError(`INVALID_INPUT: command "${id}" is blocked by the bridge (it could commit, push, change trust or settings, install extensions, or type into a terminal). See docs/security.md.`);
  const all = await vscode.commands.getCommands(false);
  if (!all.includes(id)) throw new UserError(`NOT_FOUND: no command "${id}". Use list_commands with part of the name.`);
  let args: unknown[] = p.args ?? [];
  if (id === 'vscode.open' || id === 'vscode.openWith') {
    // Opening a file is how the user's settings.json could be reached and edited: workspace files only.
    const target = args[0];
    const raw = typeof target === 'string' ? target : target && typeof target === 'object' && typeof (target as { path?: unknown }).path === 'string' ? `file://${(target as { path: string }).path}` : undefined;
    if (!raw) throw new UserError(`INVALID_INPUT: ${id} needs a workspace file path or file URI as its first argument.`);
    const uri = /^[a-z][\w+.-]+:/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw) ? vscode.Uri.parse(raw) : workspaceUri(ctx, raw);
    if (uri.scheme !== 'file' || !inWorkspace(ctx, uri)) throw new UserError(`INVALID_INPUT: ${id} may only open files inside the workspace.`);
    args = [uri, ...args.slice(1)];
  }
  const result = await vscode.commands.executeCommand<unknown>(id, ...args);
  if (result === undefined) return { text: 'Command ran (no result).' };
  const text = render(ctx, result);
  return { text: `Command ran. Result:\n${text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}… (${text.length} chars)` : text}` };
}
