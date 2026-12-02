// Runs a command in a visible integrated terminal and returns its output and exit code, using the
// terminal shell-integration API. Without shell integration the command is not sent at all.
import * as vscode from 'vscode';
import type { RunInTerminalParams, ToolResult } from '../../../shared/protocol.ts';
import { awaitWithTimeout, stripAnsi, tailLines } from '../util/text.ts';
import { UserError, rel, workspaceUri, type HandlerContext } from '../util/vsc.ts';

const TERMINAL_NAME = 'Claude Bridge';
const SHELL_INTEGRATION_WAIT_MS = 5000;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_BUFFER_CHARS = 1_000_000;

/** Bridge terminals with the folder they started in and whether a command is running. */
const owned = new Map<vscode.Terminal, { cwd: string; busy: boolean }>();
vscode.window.onDidCloseTerminal((t) => owned.delete(t));

export function runInTerminalTimeoutMs(p: RunInTerminalParams): number {
  return (p.timeout_ms ?? DEFAULT_TIMEOUT_MS) + 20_000;
}

function shellIntegrationOf(terminal: vscode.Terminal, waitMs: number): Promise<vscode.TerminalShellIntegration | undefined> {
  if (terminal.shellIntegration) return Promise.resolve(terminal.shellIntegration);
  return awaitWithTimeout(
    new Promise<vscode.TerminalShellIntegration>((resolve) => {
      const sub = vscode.window.onDidChangeTerminalShellIntegration((e) => {
        if (e.terminal === terminal) {
          sub.dispose();
          resolve(e.shellIntegration);
        }
      });
    }),
    waitMs,
  );
}

function terminalFor(cwd: vscode.Uri): { terminal: vscode.Terminal; created: boolean } {
  for (const [t, info] of owned) {
    if (t.exitStatus === undefined && !info.busy && info.cwd === cwd.fsPath) return { terminal: t, created: false };
  }
  const terminal = vscode.window.createTerminal({ name: TERMINAL_NAME, cwd });
  owned.set(terminal, { cwd: cwd.fsPath, busy: false });
  return { terminal, created: true };
}

export async function runInTerminal(ctx: HandlerContext, p: RunInTerminalParams): Promise<ToolResult> {
  if (!p.command.trim()) throw new UserError('INVALID_INPUT: command is empty.');
  const cwd = p.cwd ? workspaceUri(ctx, p.cwd) : ctx.folder.uri;
  const timeoutMs = Math.max(1000, p.timeout_ms ?? DEFAULT_TIMEOUT_MS);
  const maxLines = Math.max(1, p.max_output_lines ?? 200);
  const { terminal, created } = terminalFor(cwd);
  terminal.show(true);
  const si = await shellIntegrationOf(terminal, SHELL_INTEGRATION_WAIT_MS);
  if (!si) {
    if (created) {
      owned.delete(terminal);
      terminal.dispose();
    }
    throw new UserError(
      `CAPABILITY_UNAVAILABLE: shell integration did not activate in the terminal within ${SHELL_INTEGRATION_WAIT_MS / 1000} s (unsupported shell, or terminal.integrated.shellIntegration.enabled is off), so the command was not sent. Use the shell tool instead.`,
    );
  }
  const info = owned.get(terminal);
  if (info) info.busy = true;
  let output = '';
  let ended: (code: number | undefined) => void = () => undefined;
  const endPromise = new Promise<number | undefined>((resolve) => (ended = resolve));
  let execution: vscode.TerminalShellExecution | undefined;
  // The terminal stays busy until its command really ends, even after this call returns "left
  // running": a later call must not type into (or interrupt) a command that is still going.
  const sub = vscode.window.onDidEndTerminalShellExecution((e) => {
    if (!execution || e.execution !== execution) return;
    if (info) info.busy = false;
    sub.dispose();
    ended(e.exitCode);
  });
  try {
    execution = si.executeCommand(p.command);
    // Read must start right away so no output is missed.
    const reading = (async () => {
      for await (const chunk of (execution as vscode.TerminalShellExecution).read()) {
        output += chunk;
        if (output.length > MAX_BUFFER_CHARS) output = output.slice(-MAX_BUFFER_CHARS);
      }
    })();
    const finished = await awaitWithTimeout(endPromise.then((code) => ({ code })), timeoutMs);
    await awaitWithTimeout(reading, 1000);
    const { text, omitted } = tailLines(stripAnsi(output).trimEnd(), maxLines);
    const where = rel(ctx, cwd);
    const head = finished
      ? `exit code: ${finished.code ?? 'unknown'}`
      : `Command still running after ${Math.round(timeoutMs / 1000)} s in terminal "${terminal.name}" (left running). Output so far:`;
    const lines = [head, ...(where !== '.' ? [`cwd: ${where}`] : []), ...(omitted ? [`(${omitted} earlier lines omitted)`] : []), text || '(no output)'];
    return { text: lines.join('\n'), ...(finished && finished.code !== 0 ? { isError: true } : {}) };
  } finally {
    if (!execution) {
      // executeCommand threw: nothing is running.
      sub.dispose();
      if (info) info.busy = false;
    }
  }
}
