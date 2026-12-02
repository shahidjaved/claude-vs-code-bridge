// Objects shared by every folder's bridge server in one VS Code window.
import type { ActivityLog } from './activity/log.ts';
import type { DebugManager } from './handlers/debug.ts';
import type { DiagnosticsTracker } from './handlers/diagnostics.ts';
import type { PolicyService } from './security/policyService.ts';

export interface WindowServices {
  tracker: DiagnosticsTracker;
  debug: DebugManager;
  policy: PolicyService;
  activity: ActivityLog;
}
