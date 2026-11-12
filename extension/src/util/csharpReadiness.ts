import * as vscode from 'vscode';

/**
 * Tracks whether the C# language server has finished loading projects. Before that, Roslyn
 * publishes empty diagnostics for files it treats as "miscellaneous", which would look clean.
 *
 * Uses the C# extension's exported `experimental.languageServerEvents.onServerStateChange`
 * (state 3 = project initialization complete, 0 = stopped, 1 = started), checked at runtime
 * because it is an experimental API. When the event cannot be observed, readiness is unknown
 * and callers fall back to time-based settling.
 */
const CSHARP_ID = 'ms-dotnettools.csharp';
const STATE_STOPPED = 0;
const STATE_STARTED = 1;
const STATE_PROJECTS_LOADED = 3;
/** If we never see "projects loaded", stop assuming it is still loading after this long. */
const MAX_ASSUMED_LOADING_MS = 90_000;
/** When we subscribe to an already-running server at window startup, the event may have been missed. */
const MAX_ASSUMED_LOADING_LATE_MS = 30_000;

type ServerStateEvent = (listener: (e: { state?: unknown }) => unknown) => vscode.Disposable;

function serverStateEvent(exports: unknown): ServerStateEvent | undefined {
  const exp = exports as { experimental?: { languageServerEvents?: { onServerStateChange?: unknown } } } | undefined;
  const ev = exp?.experimental?.languageServerEvents?.onServerStateChange;
  return typeof ev === 'function' ? (ev as ServerStateEvent) : undefined;
}

export class CSharpReadiness implements vscode.Disposable {
  private state: 'unknown' | 'loading' | 'ready' = 'unknown';
  private subscribedAt = 0;
  private loadingCapMs = MAX_ASSUMED_LOADING_MS;
  private sub: vscode.Disposable | undefined;
  private poll: NodeJS.Timeout | undefined;
  private readonly waiters = new Set<() => void>();

  constructor() {
    const ext = vscode.extensions.getExtension(CSHARP_ID);
    if (!ext) return;
    // At window startup an already-active server is most likely still loading projects.
    if (ext.isActive) this.subscribe(ext.exports, 'startup');
    else {
      // Cheap poll so we never force-activate the C# extension in non-C# workspaces.
      let tries = 0;
      this.poll = setInterval(() => {
        if (ext.isActive) {
          this.subscribe(ext.exports, 'fresh');
          this.stopPolling();
        } else if (++tries > 300) this.stopPolling();
      }, 1000);
    }
  }

  private stopPolling(): void {
    if (this.poll) clearInterval(this.poll);
    this.poll = undefined;
  }

  /**
   * `fresh`: the C# extension activated just now, so projects cannot be loaded yet.
   * `startup`: it was already active when this window's bridge started; assume loading, briefly.
   * `late`: it has been running for a while; readiness unknown until an event arrives.
   */
  private subscribe(exports: unknown, when: 'fresh' | 'startup' | 'late'): void {
    if (this.sub) return;
    const ev = serverStateEvent(exports);
    if (!ev) return;
    this.subscribedAt = Date.now();
    this.state = when === 'late' ? 'unknown' : 'loading';
    this.loadingCapMs = when === 'startup' ? MAX_ASSUMED_LOADING_LATE_MS : MAX_ASSUMED_LOADING_MS;
    this.sub = ev((e) => {
      if (e.state === STATE_PROJECTS_LOADED) {
        this.state = 'ready';
        for (const w of this.waiters) w();
        this.waiters.clear();
      } else if (e.state === STATE_STOPPED || e.state === STATE_STARTED) {
        this.state = 'loading';
      }
    });
  }

  /** True while we know (or must assume) Roslyn is still loading projects. */
  isLoading(): boolean {
    if (this.state !== 'loading') return false;
    if (Date.now() - this.subscribedAt > this.loadingCapMs) {
      this.state = 'unknown';
      return false;
    }
    return true;
  }

  /**
   * Waits until projects are loaded or `timeoutMs` passes. `waited` tells whether the server
   * was loading (so earlier diagnostics are stale); `ready` is false on timeout.
   */
  async waitUntilReady(timeoutMs: number): Promise<{ ready: boolean; waited: boolean }> {
    // We only get here with .cs files open, so activating the C# extension is expected.
    const ext = vscode.extensions.getExtension(CSHARP_ID);
    if (ext && !this.sub) {
      const wasActive = ext.isActive;
      try {
        const exports = await ext.activate();
        this.subscribe(exports, wasActive ? 'late' : 'fresh');
        this.stopPolling();
      } catch {
        return { ready: true, waited: false };
      }
    }
    if (!this.isLoading()) return { ready: true, waited: false };
    const remainingCap = Math.max(0, this.subscribedAt + this.loadingCapMs - Date.now());
    return new Promise((resolve) => {
      const done = (ok: boolean): void => {
        clearTimeout(timer);
        this.waiters.delete(onReady);
        resolve({ ready: ok, waited: true });
      };
      const onReady = (): void => done(true);
      // Hitting the assumed-loading cap (event probably missed) counts as ready.
      const timer = setTimeout(() => done(remainingCap <= timeoutMs), Math.min(timeoutMs, remainingCap));
      this.waiters.add(onReady);
    });
  }

  describe(): string {
    if (!this.sub) return 'not observed';
    return this.isLoading() ? 'loading projects' : this.state === 'ready' ? 'projects loaded' : 'running (load state unknown)';
  }

  dispose(): void {
    this.stopPolling();
    this.sub?.dispose();
    this.waiters.clear();
  }
}
