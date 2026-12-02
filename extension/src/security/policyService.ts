// Applies the user's permission policy to each call and asks for approval when the policy says so.
import * as vscode from 'vscode';
import { TOOL_NAME, decide, resolvePolicy, type Category, type Policy } from '../../../shared/policy.ts';
import type { Method } from '../../../shared/protocol.ts';
import type { ApprovalOutcome } from '../activity/log.ts';
import { ApprovalQueue, type ApprovalChoice, type ApprovalRequest } from './approvalQueue.ts';

export const DEFAULT_APPROVAL_TIMEOUT_MS = 120_000;

export interface GateResult {
  allowed: boolean;
  approval: ApprovalOutcome;
  message?: string;
}

/** Reads only the user-level value: these settings are application-scoped so a repo cannot loosen them. */
function userValue<T>(key: string): T | undefined {
  return vscode.workspace.getConfiguration('claudeBridge').inspect<T>(key)?.globalValue;
}

export function approvalTimeoutMs(): number {
  const v = userValue<number>('approvalTimeoutMs');
  return typeof v === 'number' && v >= 10_000 ? v : DEFAULT_APPROVAL_TIMEOUT_MS;
}

export function currentPolicy(): Policy {
  return resolvePolicy(userValue<unknown>('permissions'));
}

const CHOICES: Record<string, ApprovalChoice> = { Allow: 'allow', 'Allow for this session': 'session', Deny: 'deny' };

export class PolicyService implements vscode.Disposable {
  readonly sessionAllowed = new Set<Category>();
  readonly queue: ApprovalQueue;

  constructor() {
    this.queue = new ApprovalQueue({
      show: async (r: ApprovalRequest) => {
        const picked = await vscode.window.showWarningMessage(`Claude wants to run ${TOOL_NAME[r.method]}${r.summary ? `: ${r.summary}` : ''} (${r.folder})`, ...Object.keys(CHOICES));
        return picked ? CHOICES[picked] : undefined;
      },
      onExpiredClick: () => void vscode.window.showInformationMessage('That Claude Bridge request already expired or was answered.'),
      timeoutMs: approvalTimeoutMs,
    });
  }

  /** `detail` is what the prompt shows; `signal` withdraws the request when the caller disconnects. */
  async check(folder: string, method: Method, category: Category, detail: string, signal?: AbortSignal): Promise<GateResult> {
    const policy = currentPolicy();
    const decision = decide(category, policy, this.sessionAllowed);
    const tool = TOOL_NAME[method];
    if (decision === 'allow') return { allowed: true, approval: 'auto' };
    if (decision === 'deny') {
      return { allowed: false, approval: 'denied', message: `APPROVAL_DENIED: ${tool} is blocked by policy (claudeBridge.permissions.${category} = "deny" in VS Code user settings).` };
    }
    const answer = await this.queue.request({ folder, method, category, summary: detail }, signal);
    switch (answer) {
      case 'allow':
        return { allowed: true, approval: 'approved' };
      case 'session':
        this.sessionAllowed.add(category);
        return { allowed: true, approval: 'session' };
      case 'deny':
        return { allowed: false, approval: 'denied', message: `APPROVAL_DENIED: the user denied ${tool} in VS Code. Do not retry it unless they ask; say what you wanted to do instead.` };
      case 'cancelled':
        return { allowed: false, approval: 'denied', message: `APPROVAL_DENIED: the request for ${tool} was withdrawn because the caller disconnected.` };
      case 'timeout':
        return { allowed: false, approval: 'timeout', message: `APPROVAL_DENIED: nobody approved ${tool} in VS Code within ${Math.round(approvalTimeoutMs() / 1000)} s. Ask the user to approve it in VS Code (notification or Claude Bridge panel), then retry.` };
    }
  }

  resetSession(): void {
    this.sessionAllowed.clear();
  }

  dispose(): void {
    this.queue.dispose();
  }
}
