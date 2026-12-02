// One-line, content-free summaries of a call's parameters for the audit log and the panel.
// Only names, paths and command lines are kept: never file text, expressions, conditions or args.
import type { Method } from '../../../shared/protocol.ts';

const KEEP = ['path', 'symbol', 'line', 'query', 'name', 'source', 'config', 'program', 'filter', 'task', 'new_name', 'kind', 'id', 'against', 'cwd'] as const;
const COMMAND_METHODS = new Set<string>(['runInTerminal', 'executeCommand']);

function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function summarizeParams(method: Method, params: unknown): string {
  if (!params || typeof params !== 'object') return '';
  const p = params as Record<string, unknown>;
  const parts: string[] = [];
  if (COMMAND_METHODS.has(method) && typeof p.command === 'string') parts.push(cut(p.command.replace(/\s+/g, ' '), 120));
  if (Array.isArray(p.paths) && p.paths.length) {
    const shown = p.paths.slice(0, 3).map((x) => cut(String(x), 80));
    parts.push(shown.join(', ') + (p.paths.length > 3 ? ` +${p.paths.length - 3}` : ''));
  }
  for (const k of KEEP) {
    const v = p[k];
    if (typeof v === 'string' || typeof v === 'number') parts.push(cut(String(v), 80));
  }
  if (Array.isArray(p.names) && p.names.length) parts.push(`${p.names.length} name(s)`);
  if (p.dry_run === true) parts.push('(dry run)');
  return parts.join(' ');
}

/**
 * What the approval prompt shows: unlike the audit summary, the whole command line (nothing hidden
 * past a cut) and execute_command's args (shortened), so the user sees what they approve.
 */
export function approvalDetail(method: Method, params: unknown): string {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
  if (method === 'runInTerminal' && typeof p.command === 'string') {
    return [p.command, typeof p.cwd === 'string' ? `(in ${p.cwd})` : ''].filter(Boolean).join(' ');
  }
  if (method === 'executeCommand' && typeof p.command === 'string') {
    return p.args === undefined ? p.command : `${p.command} args: ${cut(JSON.stringify(p.args), 80)}`;
  }
  return summarizeParams(method, params);
}

/** Files listed by an edit tool's "Changed N files (saved):" block (see formatChangedFiles). */
export function filesFromEditText(text: string): string[] {
  const at = text.search(/Changed \d+ files? \(saved\):\n/);
  if (at < 0) return [];
  const out: string[] = [];
  for (const line of text.slice(at).split('\n').slice(1)) {
    // formatChangedFiles adds "(n edits, n lines)"; code actions list bare paths.
    const m = /^ {2}(\S.*?)(?: {2}\(\d+ edits?, \d+ lines?\))?$/.exec(line);
    if (!m) break;
    out.push(m[1]);
  }
  return out;
}
