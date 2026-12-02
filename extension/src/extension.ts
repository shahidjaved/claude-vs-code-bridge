import * as vscode from 'vscode';
import { DebugManager } from './handlers/debug.ts';
import { DiagnosticsTracker } from './handlers/diagnostics.ts';
import { ActivityLog } from './activity/log.ts';
import { DiagnosticBaselines } from './events/baseline.ts';
import { EventRing } from './events/ring.ts';
import { EventSources } from './events/sources.ts';
import { PolicyService } from './security/policyService.ts';
import { BridgeServer } from './server.ts';
import type { ApprovalRequest } from './security/approvalQueue.ts';
import type { WindowServices } from './services.ts';
import { ActivityPanel } from './views/activityPanel.ts';

const servers = new Map<string, BridgeServer>();
let log: vscode.LogOutputChannel;
let tracker: DiagnosticsTracker;
let debugManager: DebugManager;
let services: WindowServices;
let version = '0.0.0';
let panel: ActivityPanel | undefined;

async function startFor(folder: vscode.WorkspaceFolder): Promise<void> {
  if (folder.uri.scheme !== 'file') return;
  const key = folder.uri.toString();
  if (servers.has(key)) return;
  const server = new BridgeServer(folder, version, log, services);
  servers.set(key, server);
  try {
    await server.start();
  } catch (err) {
    servers.delete(key);
    log.error(`Failed to start bridge for ${folder.uri.fsPath}: ${(err as Error).message}`);
  }
}

function stopFor(folder: vscode.WorkspaceFolder): void {
  const key = folder.uri.toString();
  servers.get(key)?.dispose();
  servers.delete(key);
}

async function startAll(): Promise<void> {
  await Promise.all((vscode.workspace.workspaceFolders ?? []).map(startFor));
}

function stopAll(): void {
  for (const s of servers.values()) s.dispose();
  servers.clear();
}

/** Exported for the integration tests: what the panel shows as pending (tokens included). */
export interface BridgeApi {
  pendingApprovals(): ApprovalRequest[];
}

export function activate(context: vscode.ExtensionContext): BridgeApi {
  version = String((context.extension.packageJSON as { version?: unknown }).version ?? '0.0.0');
  log = vscode.window.createOutputChannel('Claude Bridge', { log: true });
  tracker = new DiagnosticsTracker();
  // One manager per window: debug sessions belong to the window, not to a workspace folder.
  debugManager = new DebugManager();
  const policy = new PolicyService();
  // Audit log: one content-free line per call (paths and command lines only).
  const activity = new ActivityLog((line) => log.info(line));
  const events = new EventRing();
  const baselines = new DiagnosticBaselines();
  services = { tracker, debug: debugManager, policy, activity, events, baselines };
  panel = new ActivityPanel(activity, policy, () =>
    [...servers.values()].map((s) => ({ folder: s.folder.name, pipe: s.pipe, requests: s.requestsServed, lastRequestAt: s.lastRequestAt })),
  );
  context.subscriptions.push(
    panel,
    policy,
    new EventSources(events, baselines),
    log,
    tracker,
    debugManager,
    { dispose: stopAll },
    vscode.workspace.onDidChangeWorkspaceFolders((e) => {
      e.removed.forEach(stopFor);
      void Promise.all(e.added.map(startFor)).then(() => panel?.refresh());
    }),
    vscode.commands.registerCommand('claudeBridge.showStatus', () => {
      const lines = [...servers.values()].map((s) => `${s.folder.name}: ${s.pipe}`);
      void vscode.window.showInformationMessage(lines.length ? `Claude Bridge running for ${lines.join('; ')}` : 'Claude Bridge: no workspace folder open.');
      log.show(true);
    }),
    vscode.commands.registerCommand('claudeBridge.restart', async () => {
      stopAll();
      await startAll();
      panel?.refresh();
      void vscode.window.showInformationMessage('Claude Bridge restarted.');
    }),
  );
  // Starting servers is cheap (one listen per folder); do it without blocking activation.
  void startAll().then(() => panel?.refresh());
  return { pendingApprovals: () => policy.queue.pending() };
}

export function deactivate(): void {
  stopAll();
}
