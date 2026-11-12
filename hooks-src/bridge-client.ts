// Shared "find discovery file and call the socket" logic for the hooks.
// Built to plugin/scripts/bridge-client.cjs and imported by both hook scripts.
export { BridgeUnavailableError, callBridge, isBridgeResponsive, requestFromDir } from '../shared/client.ts';
export { BRIDGE_NOT_RUNNING, findDiscovery, workspaceHash } from '../shared/discovery.ts';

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
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: { command?: unknown; file_path?: unknown; notebook_path?: unknown };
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
