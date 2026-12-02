// The "Claude Bridge" activity-bar panel: connection, pending approvals, recent calls, files
// changed, tests, tasks and debug state. Native TreeView, refreshed on events (throttled).
import * as vscode from 'vscode';
import type { ActivityLog } from '../activity/log.ts';
import type { ApprovalChoice } from '../security/approvalQueue.ts';
import type { PolicyService } from '../security/policyService.ts';
import { buildTree, type PanelNode, type ServerInfo } from './model.ts';

const THROTTLE_MS = 250;

function debugLines(): string[] {
  const s = vscode.debug.activeDebugSession;
  const bps = vscode.debug.breakpoints.length;
  return [s ? `Session: ${s.name} (${s.type})` : 'No debug session', `${bps} breakpoint${bps === 1 ? '' : 's'}`];
}

export class ActivityPanel implements vscode.TreeDataProvider<PanelNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly view: vscode.TreeView<PanelNode>;
  private readonly disposables: vscode.Disposable[] = [];
  private timer: NodeJS.Timeout | undefined;
  private roots: PanelNode[] = [];
  private readonly activity: ActivityLog;
  private readonly policy: PolicyService;
  private readonly servers: () => ServerInfo[];

  constructor(activity: ActivityLog, policy: PolicyService, servers: () => ServerInfo[]) {
    this.activity = activity;
    this.policy = policy;
    this.servers = servers;
    this.view = vscode.window.createTreeView('claudeBridge.activity', { treeDataProvider: this, showCollapseAll: true });
    const refresh = (): void => this.refresh();
    const answer = (n: PanelNode | undefined, c: ApprovalChoice): boolean =>
      n?.approvalId !== undefined && typeof n.approvalToken === 'string' && policy.queue.answer(n.approvalId, c, n.approvalToken);
    this.disposables.push(
      this.view,
      this.changed,
      activity.onChange(refresh),
      policy.queue.onChange(refresh),
      vscode.debug.onDidStartDebugSession(refresh),
      vscode.debug.onDidTerminateDebugSession(refresh),
      vscode.debug.onDidChangeBreakpoints(refresh),
      vscode.commands.registerCommand('claudeBridge.refresh', refresh),
      vscode.commands.registerCommand('claudeBridge.clearHistory', () => activity.clear()),
      vscode.commands.registerCommand('claudeBridge.resetApprovals', () => {
        policy.resetSession();
        void vscode.window.showInformationMessage('Claude Bridge: "Allow for this session" approvals were reset.');
      }),
      // The tree node carries the request's token; a hand-made argument (e.g. from execute_command) has none.
      vscode.commands.registerCommand('claudeBridge.approve', (n?: PanelNode) => answer(n, 'allow')),
      vscode.commands.registerCommand('claudeBridge.approveSession', (n?: PanelNode) => answer(n, 'session')),
      vscode.commands.registerCommand('claudeBridge.deny', (n?: PanelNode) => answer(n, 'deny')),
      vscode.commands.registerCommand('claudeBridge.openActivityFile', async (folder: string, path: string) => {
        const f = vscode.workspace.workspaceFolders?.find((w) => w.name === folder);
        if (f) await vscode.commands.executeCommand('vscode.open', vscode.Uri.joinPath(f.uri, path));
      }),
    );
    this.rebuild();
  }

  /** Throttled: many calls in a burst cause one rebuild. */
  refresh(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.rebuild();
      this.changed.fire();
    }, THROTTLE_MS);
  }

  private rebuild(): void {
    const pending = this.policy.queue.pending();
    this.roots = buildTree({
      servers: this.servers(),
      pending,
      activity: this.activity.entries(),
      debugLines: debugLines(),
      clock: (t) => new Date(t).toTimeString().slice(0, 8),
    });
    this.view.badge = pending.length ? { value: pending.length, tooltip: `${pending.length} Claude request${pending.length === 1 ? '' : 's'} waiting for approval` } : undefined;
  }

  getTreeItem(n: PanelNode): vscode.TreeItem {
    const expandByDefault = n.id === 'pending' || n.id === 'recent' || n.id === 'connection';
    const item = new vscode.TreeItem(n.label, n.children ? (expandByDefault ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed) : vscode.TreeItemCollapsibleState.None);
    item.id = n.id;
    if (n.description) item.description = n.description;
    if (n.tooltip) item.tooltip = n.tooltip;
    if (n.icon) item.iconPath = new vscode.ThemeIcon(n.icon);
    if (n.contextValue) item.contextValue = n.contextValue;
    if (n.path && n.folder) item.command = { command: 'claudeBridge.openActivityFile', title: 'Open', arguments: [n.folder, n.path] };
    return item;
  }

  getChildren(n?: PanelNode): PanelNode[] {
    return n ? (n.children ?? []) : this.roots;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const d of this.disposables) d.dispose();
  }
}
