// VS Code tasks (tasks.json, npm scripts, tsc, …): list, run with exit code and new problems, terminate.
import * as vscode from 'vscode';
import type { BaselineItem, ListTasksParams, RunTaskParams, TerminateTaskParams, ToolResult } from '../../../shared/protocol.ts';
import { awaitWithTimeout, diffDiagnostics } from '../util/text.ts';
import { UserError, inWorkspace, rel, type HandlerContext } from '../util/vsc.ts';
import { baselineItemsOf, type DiagnosticsTracker } from './diagnostics.ts';

const FOREGROUND_WAIT_MS = 300_000;
const BACKGROUND_WAIT_MS = 15_000;
const MAX_PROBLEMS = 30;

function scopeName(task: vscode.Task): string | undefined {
  const s = task.scope;
  if (s === vscode.TaskScope.Global) return 'user';
  if (s === vscode.TaskScope.Workspace) return 'workspace';
  return s && typeof s === 'object' ? s.name : undefined;
}

/** Tasks that belong to this folder, the workspace, or the user. */
async function folderTasks(ctx: HandlerContext): Promise<vscode.Task[]> {
  const all = await vscode.tasks.fetchTasks();
  return all.filter((t) => {
    const s = t.scope;
    return !(s && typeof s === 'object') || s.uri.toString() === ctx.folder.uri.toString();
  });
}

function groupName(t: vscode.Task): string | undefined {
  const g = t.group;
  if (!g) return undefined;
  if (g.id === vscode.TaskGroup.Build.id) return 'build';
  if (g.id === vscode.TaskGroup.Test.id) return 'test';
  return g.id;
}

function describe(t: vscode.Task): string {
  const scope = scopeName(t);
  const bits = [t.source, groupName(t), t.isBackground ? 'background' : undefined, scope === 'user' || scope === 'workspace' ? scope : undefined].filter(Boolean);
  return `  ${t.name}  (${bits.join(', ')})${t.detail ? ` ${t.detail}` : ''}`;
}

export async function listTasks(ctx: HandlerContext, p: ListTasksParams): Promise<ToolResult> {
  const filter = p.filter?.toLowerCase();
  const tasks = (await folderTasks(ctx)).filter((t) => !filter || t.name.toLowerCase().includes(filter) || t.source.toLowerCase().includes(filter));
  if (!tasks.length) return { text: filter ? `No tasks match "${p.filter}".` : 'No tasks found (tasks.json, npm scripts and other task providers report none for this folder).' };
  const running = new Set(vscode.tasks.taskExecutions.map((e) => `${e.task.source}\u0000${e.task.name}`));
  const lines = tasks.slice(0, ctx.maxResults).map((t) => `${describe(t)}${running.has(`${t.source}\u0000${t.name}`) ? '  [running]' : ''}`);
  const more = tasks.length > lines.length ? `\n… ${tasks.length - lines.length} more (use filter)` : '';
  return { text: `${tasks.length} task${tasks.length === 1 ? '' : 's'}:\n${lines.join('\n')}${more}` };
}

async function findTask(ctx: HandlerContext, name: string, source?: string): Promise<vscode.Task> {
  const tasks = await folderTasks(ctx);
  const matches = tasks.filter((t) => t.name === name && (!source || t.source === source));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new UserError(`INVALID_INPUT: several tasks are named "${name}"; pass source:\n${matches.map((t) => `  ${t.name} (source: ${t.source})`).join('\n')}`);
  }
  const near = tasks.filter((t) => t.name.toLowerCase().includes(name.toLowerCase())).slice(0, 10);
  const hint = near.length ? ` Similar: ${near.map((t) => t.name).join(', ')}.` : ' Use list_tasks to see the tasks.';
  throw new UserError(`NOT_FOUND: no task named "${name}"${source ? ` from ${source}` : ''}.${hint}`);
}

function sameTask(a: vscode.Task, b: vscode.Task): boolean {
  return a.name === b.name && a.source === b.source;
}

function snapshot(ctx: HandlerContext): Map<string, BaselineItem[]> {
  const out = new Map<string, BaselineItem[]>();
  for (const [uri] of vscode.languages.getDiagnostics()) {
    if (inWorkspace(ctx, uri)) out.set(rel(ctx, uri), baselineItemsOf(uri));
  }
  return out;
}

function formatItem(path: string, i: BaselineItem): string {
  const tag = [i.source, i.code].filter(Boolean).join(' ');
  return `  ${path}:${i.line} ${i.severity}${tag ? ` [${tag}]` : ''} ${i.message}`;
}

function problemLines(title: string, items: [string, BaselineItem][]): string[] {
  if (!items.length) return [];
  const rank = { error: 0, warning: 1, info: 2, hint: 3 } as const;
  const sorted = [...items].sort((a, b) => rank[a[1].severity] - rank[b[1].severity]);
  const lines = [`${title} (${items.length}):`, ...sorted.slice(0, MAX_PROBLEMS).map(([f, i]) => formatItem(f, i))];
  if (items.length > MAX_PROBLEMS) lines.push(`  … ${items.length - MAX_PROBLEMS} more`);
  return lines;
}

/** Tool-call timeout for run_task: the wait plus headroom. */
export function runTaskTimeoutMs(p: RunTaskParams): number {
  return (p.wait_ms ?? FOREGROUND_WAIT_MS) + 20_000;
}

export async function runTask(ctx: HandlerContext, tracker: DiagnosticsTracker, p: RunTaskParams): Promise<ToolResult> {
  const task = await findTask(ctx, p.name, p.source);
  if (vscode.tasks.taskExecutions.some((e) => sameTask(e.task, task))) {
    return { text: `Task "${task.name}" is already running. Use terminate_task to stop it first, or get_recent_events to see when it ends.`, isError: true };
  }
  const waitMs = Math.max(1000, p.wait_ms ?? (task.isBackground ? BACKGROUND_WAIT_MS : FOREGROUND_WAIT_MS));
  const before = snapshot(ctx);
  const started = Date.now();
  let execution: vscode.TaskExecution | undefined;
  const subs: vscode.Disposable[] = [];
  const ended = new Promise<{ exitCode: number | undefined }>((resolve) => {
    const mine = (e: vscode.TaskExecution): boolean => (execution ? e === execution || sameTask(e.task, task) : sameTask(e.task, task));
    subs.push(
      vscode.tasks.onDidEndTaskProcess((e) => mine(e.execution) && resolve({ exitCode: e.exitCode })),
      // Tasks without a process (or that failed to start) only end.
      vscode.tasks.onDidEndTask((e) => mine(e.execution) && setTimeout(() => resolve({ exitCode: undefined }), 500)),
    );
  });
  try {
    try {
      execution = await vscode.tasks.executeTask(task);
    } catch (err) {
      throw new UserError(`Task "${task.name}" could not start: ${(err as Error).message}`);
    }
    const result = await awaitWithTimeout(ended, waitMs);
    // Problem matchers publish as output arrives; give the last ones a moment.
    await tracker.waitForSettle('all', new Set(), 2000, { batchShortcut: false, minWaitMs: 300 });
    const after = snapshot(ctx);
    const { added, removed } = diffDiagnostics(before, after);
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const head = result
      ? `Task "${task.name}" exited with code ${result.exitCode ?? 'unknown'} in ${secs} s.`
      : `Task "${task.name}" is still running after ${Math.round(waitMs / 1000)} s (left running; terminate_task to stop it).`;
    const lines = [head, ...problemLines('New problems', added), ...problemLines('Resolved problems', removed)];
    if (!added.length && !removed.length) lines.push('No change in reported problems.');
    // A failing build often reports errors the language server already showed: list them too.
    if (result && result.exitCode !== 0) {
      const shown = new Set(added.map(([, i]) => i));
      const errors = [...after].flatMap(([f, items]) => items.filter((i) => i.severity === 'error' && !shown.has(i)).map((i): [string, BaselineItem] => [f, i]));
      lines.push(...problemLines('Errors currently reported in the workspace', errors));
    }
    return { text: lines.join('\n'), ...(result && result.exitCode !== 0 ? { isError: true } : {}) };
  } finally {
    for (const s of subs) s.dispose();
  }
}

export async function terminateTask(ctx: HandlerContext, p: TerminateTaskParams): Promise<ToolResult> {
  const running = vscode.tasks.taskExecutions.filter((e) => e.task.name === p.name);
  if (!running.length) {
    const names = vscode.tasks.taskExecutions.map((e) => e.task.name);
    throw new UserError(`NOT_FOUND: no running task named "${p.name}".${names.length ? ` Running: ${names.join(', ')}.` : ' No tasks are running.'}`);
  }
  const done = new Promise<void>((resolve) => {
    const sub = vscode.tasks.onDidEndTask((e) => {
      if (e.execution.task.name === p.name) {
        sub.dispose();
        resolve();
      }
    });
  });
  for (const e of running) e.terminate();
  const ok = await awaitWithTimeout(done.then(() => true), 5000);
  ctx.log.info(`terminate_task ${p.name}: ${ok ? 'ended' : 'no end event within 5 s'}`);
  return { text: ok ? `Terminated task "${p.name}".` : `Asked task "${p.name}" to terminate; it has not ended yet.` };
}
