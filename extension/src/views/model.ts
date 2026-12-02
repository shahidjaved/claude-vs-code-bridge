// Builds the Claude Bridge activity panel's tree from a snapshot of the window's state. Pure.
import { TOOL_NAME } from '../../../shared/policy.ts';
import type { Method } from '../../../shared/protocol.ts';
import type { ActivityEntry } from '../activity/log.ts';
import type { ApprovalRequest } from '../security/approvalQueue.ts';

export interface ServerInfo {
  folder: string;
  pipe: string;
  requests: number;
  lastRequestAt: number;
}

export interface PanelSnapshot {
  servers: ServerInfo[];
  pending: ApprovalRequest[];
  activity: ActivityEntry[];
  debugLines: string[];
  clock: (time: number) => string;
}

export interface PanelNode {
  id: string;
  label: string;
  description?: string;
  tooltip?: string;
  /** Codicon id. */
  icon?: string;
  contextValue?: string;
  /** Workspace-relative file the node refers to (click opens it). */
  path?: string;
  folder?: string;
  approvalId?: number;
  approvalToken?: string;
  children?: PanelNode[];
}

const RECENT = 50;
const TEST_METHODS: Method[] = ['runTests', 'validateChanges', 'listTests'];
const RUN_METHODS: Method[] = ['runTask', 'terminateTask', 'runInTerminal', 'executeCommand'];

function iconFor(e: ActivityEntry): string {
  if (e.approval === 'denied' || e.approval === 'timeout') return 'circle-slash';
  return e.ok ? 'check' : 'error';
}

function firstPath(e: ActivityEntry): string | undefined {
  if (e.files?.length) return e.files[0];
  const token = e.summary.split(' ')[0];
  return /[\\/]|\.\w{1,5}$/.test(token) ? token : undefined;
}

function entryNode(prefix: string, e: ActivityEntry, clock: (t: number) => string): PanelNode {
  const path = firstPath(e);
  return {
    id: `${prefix}-${e.seq}`,
    label: `${TOOL_NAME[e.method]} ${e.summary}`.trim(),
    description: `${e.durationMs} ms · ${clock(e.time)}`,
    tooltip: [`${TOOL_NAME[e.method]} (${e.category}, ${e.approval})`, e.summary, e.error].filter(Boolean).join('\n'),
    icon: iconFor(e),
    ...(path ? { path, folder: e.folder } : {}),
  };
}

function section(id: string, label: string, children: PanelNode[], empty: string, icon?: string): PanelNode {
  return { id, label, ...(icon ? { icon } : {}), children: children.length ? children : [{ id: `${id}-empty`, label: empty }] };
}

export function buildTree(s: PanelSnapshot): PanelNode[] {
  const newest = [...s.activity].reverse();

  const connection = s.servers.length
    ? s.servers.map((sv) => ({
        id: `conn-${sv.folder}`,
        label: sv.folder,
        description: `${sv.requests} request${sv.requests === 1 ? '' : 's'}${sv.lastRequestAt ? ` · last ${s.clock(sv.lastRequestAt)}` : ''}`,
        tooltip: sv.pipe,
        icon: 'plug',
      }))
    : [{ id: 'conn-none', label: 'Not running (no workspace folder)', icon: 'debug-disconnect' }];

  const pending = s.pending.map((r) => ({
    id: `approval-${r.id}`,
    label: `${TOOL_NAME[r.method]} ${r.summary}`.trim(),
    description: `${r.category} · ${r.folder}`,
    icon: 'question',
    contextValue: 'approval',
    approvalId: r.id,
    approvalToken: r.token,
  }));

  const files: PanelNode[] = [];
  const seen = new Set<string>();
  for (const e of s.activity) {
    for (const f of e.files ?? []) {
      const key = `${e.folder}\u0000${f}`;
      if (seen.has(key)) continue;
      seen.add(key);
      files.push({ id: `file-${e.folder}-${f}`, label: f, description: e.folder, icon: 'file', path: f, folder: e.folder });
    }
  }

  return [
    { id: 'connection', label: 'Connection', icon: 'plug', children: connection },
    section('pending', `Pending approvals (${s.pending.length})`, pending, 'Nothing waiting', 'bell'),
    section('recent', 'Recent activity', newest.slice(0, RECENT).map((e) => entryNode('recent', e, s.clock)), 'No calls yet', 'history'),
    section('files', 'Files changed', files, 'No bridge edits yet', 'files'),
    section('tests', 'Tests', newest.filter((e) => TEST_METHODS.includes(e.method)).slice(0, 5).map((e) => entryNode('test', e, s.clock)), 'No test runs yet', 'beaker'),
    section('runs', 'Tasks & terminal', newest.filter((e) => RUN_METHODS.includes(e.method)).slice(0, 10).map((e) => entryNode('run', e, s.clock)), 'Nothing run yet', 'terminal'),
    section('debug', 'Debug', s.debugLines.slice(0, 12).map((l, i) => ({ id: `debug-${i}`, label: l })), 'No debug session', 'debug'),
  ];
}
