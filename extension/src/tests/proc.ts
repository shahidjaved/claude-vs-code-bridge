import { spawn, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

export interface ProcResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface ProcOptions {
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  /** Called with each complete output line (stdout and stderr), for progress streaming. */
  onLine?: (line: string) => void;
}

const MAX_CAPTURE = 2 * 1024 * 1024;

function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
}

/** Runs a command without a shell (arguments are passed verbatim), with a hard timeout. */
export function runProcess(command: string, args: string[], opts: ProcOptions): Promise<ProcResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const env = { ...process.env, ...opts.env };
    // Inherited from the VS Code extension host; would make Electron-based tools run as Node.
    delete env.ELECTRON_RUN_AS_NODE;
    // VS Code reports folders with a lower-case drive letter (d:\…). Some tools (vitest/vite) then
    // load modules twice under different path casings and break, so use the true on-disk casing.
    let cwd = opts.cwd;
    try {
      cwd = realpathSync.native(opts.cwd);
    } catch {
      // keep as given
    }
    const child = spawn(command, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32' });

    const lineBuf = { out: '', err: '' };
    const feed = (which: 'out' | 'err', chunk: string): void => {
      if (which === 'out') stdout = (stdout + chunk).slice(-MAX_CAPTURE);
      else stderr = (stderr + chunk).slice(-MAX_CAPTURE);
      if (!opts.onLine) return;
      lineBuf[which] += chunk;
      let nl: number;
      while ((nl = lineBuf[which].indexOf('\n')) >= 0) {
        opts.onLine(lineBuf[which].slice(0, nl).replace(/\r$/, ''));
        lineBuf[which] = lineBuf[which].slice(nl + 1);
      }
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => feed('out', c));
    child.stderr?.on('data', (c: string) => feed('err', c));

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killTree(child.pid);
    }, opts.timeoutMs);

    const finish = (code: number | null, error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) stderr += `\n${error.message}`;
      resolve({ code, stdout, stderr, timedOut, durationMs: Date.now() - started });
    };
    child.on('error', (err) => finish(null, err));
    child.on('close', (code) => finish(code));
  });
}
