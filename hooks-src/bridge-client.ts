// Shared "find discovery file and call the socket" logic for the hooks.
// Built to plugin/scripts/bridge-client.cjs and imported by both hook scripts.
export { BridgeUnavailableError, callBridge, isBridgeResponsive, requestFromDir } from '../shared/client.ts';
export { BRIDGE_NOT_RUNNING, findDiscovery, workspaceHash } from '../shared/discovery.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Reads all of stdin as a string. */
export function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c: string) => (data += c));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

export interface HookInput {
  cwd?: string;
  session_id?: string;
  hook_event_name?: string;
  agent_type?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown> & { command?: unknown; file_path?: unknown; notebook_path?: unknown };
  tool_response?: unknown;
  error?: unknown;
}

/** Writes a hook result that adds context for Claude (no permission decision). */
export function emitContext(hookEventName: string, text: string): void {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }));
}

export function emitDeny(reason: string): void {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
}

/**
 * Small per-session counter store so hints don't repeat every call. Best effort: any I/O error
 * just means the hint is shown.
 */
export class SessionState {
  private readonly file: string;
  private data: Record<string, number> = {};

  constructor(sessionId: string | undefined) {
    const id = (sessionId || 'default').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) || 'default';
    const dir = path.join(os.tmpdir(), 'claude-vscode-bridge-hints');
    this.file = path.join(dir, `${id}.json`);
    try {
      mkdirSync(dir, { recursive: true });
      this.data = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, number>;
    } catch {
      this.data = {};
    }
  }

  count(key: string): number {
    return this.data[key] ?? 0;
  }

  bump(key: string): number {
    this.data[key] = this.count(key) + 1;
    try {
      writeFileSync(this.file, JSON.stringify(this.data));
    } catch {
      /* ignore */
    }
    return this.data[key];
  }

  /** Returns true (and counts it) while the key has been used fewer than `limit` times. */
  take(key: string, limit: number): boolean {
    if (this.count(key) >= limit) return false;
    this.bump(key);
    return true;
  }
}

export function parseHookInput(raw: string): HookInput {
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' ? (v as HookInput) : {};
  } catch {
    return {};
  }
}

export function projectDirOf(input: HookInput): string {
  return process.env.CLAUDE_PROJECT_DIR || (typeof input.cwd === 'string' ? input.cwd : '') || process.cwd();
}
