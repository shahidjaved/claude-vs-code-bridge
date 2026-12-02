// Read-only access to the built-in Git extension's API (vscode.git, getAPI(1)).
// Only the members used here are declared; see extensions/git/src/api/git.d.ts in VS Code.
import * as vscode from 'vscode';
import { UserError, inWorkspace, rel, type HandlerContext } from './vsc.ts';

interface GitChange {
  readonly uri: vscode.Uri;
  readonly status: number;
}

interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly HEAD: { readonly name?: string; readonly commit?: string } | undefined;
    readonly indexChanges: GitChange[];
    readonly workingTreeChanges: GitChange[];
    readonly mergeChanges: GitChange[];
    readonly untrackedChanges?: GitChange[];
  };
}

export interface GitApi {
  readonly repositories: GitRepository[];
  getRepository(uri: vscode.Uri): GitRepository | null;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}

interface GitExtension {
  readonly enabled: boolean;
  getAPI(version: 1): GitApi;
}

// Status enum of the Git extension API.
const STATUS = [
  'modified', 'added', 'deleted', 'renamed', 'copied', // index
  'modified', 'deleted', 'untracked', 'ignored', 'intent to add', 'intent to rename', 'type changed', // working tree
  'conflict', 'conflict', 'conflict', 'conflict', 'conflict', 'conflict', 'conflict', // merge
];

export function statusName(status: number): string {
  return STATUS[status] ?? `status ${status}`;
}

/** The Git API, or undefined when the extension is missing or disabled (git.enabled = false). */
export async function gitApi(): Promise<GitApi | undefined> {
  const ext = vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (!ext) return undefined;
  try {
    const exports = ext.isActive ? ext.exports : await ext.activate();
    return exports?.enabled ? exports.getAPI(1) : undefined;
  } catch {
    return undefined;
  }
}

/** The repository containing `uri`; waits briefly because repositories open after activation. */
export async function repositoryFor(api: GitApi, uri: vscode.Uri, waitMs = 3000): Promise<GitRepository | undefined> {
  const until = Date.now() + waitMs;
  for (;;) {
    const repo = api.getRepository(uri);
    if (repo) return repo;
    if (Date.now() >= until) return undefined;
    await new Promise((r) => setTimeout(r, 200));
  }
}

export interface ChangedFile {
  path: string;
  uri: vscode.Uri;
  staged: boolean;
  status: string;
}

export interface Changes {
  available: boolean;
  /** Why git information is missing. */
  reason?: string;
  branch?: string;
  files: ChangedFile[];
}

/** Uncommitted changes inside this workspace folder (the repository may be larger). */
export async function changedFiles(ctx: HandlerContext): Promise<Changes> {
  const api = await gitApi();
  if (!api) return { available: false, reason: 'vscode.git extension not active', files: [] };
  const repo = await repositoryFor(api, ctx.folder.uri);
  if (!repo) return { available: false, reason: 'folder is not in a git repository', files: [] };
  const s = repo.state;
  const out: ChangedFile[] = [];
  const add = (list: GitChange[] | undefined, staged: boolean, conflict = false): void => {
    for (const c of list ?? []) {
      if (!inWorkspace(ctx, c.uri)) continue;
      out.push({ path: rel(ctx, c.uri), uri: c.uri, staged, status: conflict ? 'conflict' : statusName(c.status) });
    }
  };
  add(s.mergeChanges, false, true);
  add(s.indexChanges, true);
  add(s.workingTreeChanges, false);
  add(s.untrackedChanges, false);
  const branch = s.HEAD?.name ?? (s.HEAD?.commit ? `detached at ${s.HEAD.commit.slice(0, 7)}` : undefined);
  return { available: true, ...(branch ? { branch } : {}), files: out };
}

export function formatChanges(ctx: HandlerContext, c: Changes, max = ctx.maxResults): string[] {
  if (!c.available) return [`git: unavailable (${c.reason})`];
  const lines = [`branch: ${c.branch ?? 'unknown'}`];
  if (!c.files.length) lines.push('No uncommitted changes in this folder.');
  for (const f of c.files.slice(0, max)) lines.push(`  ${f.path}  ${f.status}${f.staged ? ' (staged)' : ''}`);
  if (c.files.length > max) lines.push(`  … ${c.files.length - max} more`);
  return lines;
}

export async function gitChanges(ctx: HandlerContext): Promise<{ text: string }> {
  const c = await changedFiles(ctx);
  if (!c.available) throw new UserError(`CAPABILITY_UNAVAILABLE: git information is unavailable (${c.reason}). Use git in the shell instead.`);
  return { text: formatChanges(ctx, c).join('\n') };
}
