import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DiscoveryInfo } from './protocol.ts';

/** Lower-cased absolute path without a trailing separator. */
export function normalizeWorkspacePath(p: string, platform: NodeJS.Platform = process.platform): string {
  const impl = platform === 'win32' ? path.win32 : path.posix;
  let resolved = impl.resolve(p);
  const root = impl.parse(resolved).root;
  while (resolved.length > root.length && (resolved.endsWith('/') || resolved.endsWith('\\'))) {
    resolved = resolved.slice(0, -1);
  }
  return resolved.toLowerCase();
}

export function workspaceHash(workspacePath: string, platform: NodeJS.Platform = process.platform): string {
  return createHash('sha256').update(normalizeWorkspacePath(workspacePath, platform)).digest('hex').slice(0, 12);
}

export function pipePathFor(hash: string, platform: NodeJS.Platform = process.platform, tmpDir: string = os.tmpdir()): string {
  if (platform === 'win32') return `\\\\.\\pipe\\claude-vscode-bridge-${hash}`;
  return path.posix.join(tmpDir, `claude-vscode-bridge-${hash}.sock`);
}

export function discoveryDir(): string {
  return path.join(os.homedir(), '.claude-vscode-bridge');
}

export function discoveryFileFor(hash: string): string {
  return path.join(discoveryDir(), `${hash}.json`);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readDiscovery(file: string): DiscoveryInfo | undefined {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<DiscoveryInfo>;
    if (typeof raw.pipe !== 'string' || typeof raw.token !== 'string' || typeof raw.workspace !== 'string' || typeof raw.pid !== 'number') {
      return undefined;
    }
    return {
      pipe: raw.pipe,
      token: raw.token,
      workspace: raw.workspace,
      pid: raw.pid,
      version: typeof raw.version === 'string' ? raw.version : 'unknown',
      protocol: typeof raw.protocol === 'number' ? raw.protocol : 0,
      ...(typeof raw.approvalTimeoutMs === 'number' ? { approvalTimeoutMs: raw.approvalTimeoutMs } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * Walks up from `startDir` and returns the discovery info of the first ancestor folder that
 * has a live bridge. Returns undefined if none is found.
 */
export function findDiscovery(startDir: string): DiscoveryInfo | undefined {
  let dir = path.resolve(startDir);
  for (;;) {
    const file = discoveryFileFor(workspaceHash(dir));
    if (existsSync(file)) {
      const info = readDiscovery(file);
      if (info && isProcessAlive(info.pid)) return info;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export const BRIDGE_NOT_RUNNING =
  'VS Code bridge not running for this folder. Open the folder in VS Code with the claude-vscode-bridge extension enabled.';
