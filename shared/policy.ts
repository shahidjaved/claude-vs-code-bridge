// Central permission policy: which category each bridge method belongs to, the default decision
// per category, and the commands execute_command refuses outright. Pure; unit-tested directly.
import type { Method } from './protocol.ts';

export type Category = 'read' | 'edit' | 'test' | 'debug' | 'run' | 'command' | 'ui';
export type Decision = 'allow' | 'ask' | 'deny';
export type Policy = Record<Category, Decision>;

export const CATEGORIES: readonly Category[] = ['read', 'edit', 'test', 'debug', 'run', 'command', 'ui'];

export const DEFAULT_POLICY: Readonly<Policy> = Object.freeze({
  read: 'allow',
  edit: 'ask',
  test: 'allow',
  debug: 'allow',
  run: 'ask',
  command: 'ask',
  ui: 'allow',
});

export const METHOD_CATEGORY: Readonly<Record<Method, Category>> = {
  status: 'read',
  getDiagnostics: 'read',
  findSymbol: 'read',
  getOutline: 'read',
  goToDefinition: 'read',
  findReferences: 'read',
  getTypeInfo: 'read',
  getCallHierarchy: 'read',
  renameSymbol: 'edit',
  getCodeActions: 'read',
  applyCodeAction: 'edit',
  organizeImports: 'edit',
  formatDocument: 'edit',
  listTests: 'test',
  runTests: 'test',
  debugStart: 'debug',
  debugSetBreakpoints: 'debug',
  debugClearBreakpoints: 'debug',
  debugWaitForStop: 'debug',
  debugGetVariables: 'debug',
  debugEvaluate: 'debug',
  debugStep: 'debug',
  debugStop: 'debug',
  getRecentEvents: 'read',
  getEditorContext: 'read',
  getCompletions: 'read',
  getSignatureHelp: 'read',
  showInEditor: 'ui',
  showDiff: 'ui',
  gitChanges: 'read',
  listTasks: 'read',
  runTask: 'run',
  terminateTask: 'run',
  runInTerminal: 'run',
  debugStatus: 'read',
  listExtensions: 'read',
  listCommands: 'read',
  executeCommand: 'command',
  understandContext: 'read',
  analyzeImpact: 'read',
  validateChanges: 'test',
  sessionReport: 'read',
};

/** The MCP tool name Claude sees for each method. */
export const TOOL_NAME: Readonly<Record<Method, string>> = {
  status: 'bridge_status',
  getDiagnostics: 'get_diagnostics',
  findSymbol: 'find_symbol',
  getOutline: 'get_outline',
  goToDefinition: 'go_to_definition',
  findReferences: 'find_references',
  getTypeInfo: 'get_type_info',
  getCallHierarchy: 'get_call_hierarchy',
  renameSymbol: 'rename_symbol',
  getCodeActions: 'get_code_actions',
  applyCodeAction: 'apply_code_action',
  organizeImports: 'organize_imports',
  formatDocument: 'format_document',
  listTests: 'list_tests',
  runTests: 'run_tests',
  debugStart: 'debug_start',
  debugSetBreakpoints: 'debug_set_breakpoints',
  debugClearBreakpoints: 'debug_clear_breakpoints',
  debugWaitForStop: 'debug_wait_for_stop',
  debugGetVariables: 'debug_get_variables',
  debugEvaluate: 'debug_evaluate',
  debugStep: 'debug_step',
  debugStop: 'debug_stop',
  getRecentEvents: 'get_recent_events',
  getEditorContext: 'get_editor_context',
  getCompletions: 'get_completions',
  getSignatureHelp: 'get_signature_help',
  showInEditor: 'show_in_editor',
  showDiff: 'show_diff',
  gitChanges: 'git_changes',
  listTasks: 'list_tasks',
  runTask: 'run_task',
  terminateTask: 'terminate_task',
  runInTerminal: 'run_in_terminal',
  debugStatus: 'debug_status',
  listExtensions: 'list_extensions',
  listCommands: 'list_commands',
  executeCommand: 'execute_command',
  understandContext: 'understand_current_context',
  analyzeImpact: 'analyze_change_impact',
  validateChanges: 'validate_changes',
  sessionReport: 'session_report',
};

function field(params: unknown, name: string): unknown {
  return params && typeof params === 'object' ? (params as Record<string, unknown>)[name] : undefined;
}

/** The category a specific call falls in; it can depend on the call's parameters. */
export function categoryFor(method: Method, params: unknown): Category {
  const base = METHOD_CATEGORY[method];
  if (base === 'edit' && field(params, 'dry_run') === true) return 'read';
  // validate_changes can also run a VS Code task: that needs the stricter "run" approval.
  if (method === 'validateChanges' && typeof field(params, 'task') === 'string' && field(params, 'task') !== '') return 'run';
  return base;
}

/** Merges a user setting over the defaults. Invalid entries are ignored; reads are always allowed. */
export function resolvePolicy(raw: unknown): Policy {
  const policy: Policy = { ...DEFAULT_POLICY };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const c of CATEGORIES) {
      const v = (raw as Record<string, unknown>)[c];
      if (v === 'allow' || v === 'ask' || v === 'deny') policy[c] = v;
    }
  }
  policy.read = 'allow';
  return policy;
}

/** Final decision for a call: deny always wins; "allow for this session" upgrades ask. */
export function decide(category: Category, policy: Readonly<Policy>, sessionAllowed: ReadonlySet<Category>): Decision {
  const d = policy[category];
  if (d === 'ask' && sessionAllowed.has(category)) return 'allow';
  return d;
}

/** bridge_status line: each category's decision, with session approvals marked. */
export function describePolicy(policy: Readonly<Policy>, sessionAllowed: ReadonlySet<Category>): string {
  const parts = CATEGORIES.map((c) => `${c} ${policy[c]}${policy[c] === 'ask' && sessionAllowed.has(c) ? ' (allowed this session)' : ''}`);
  return `Permissions: ${parts.join(', ')}`;
}

/** Commands execute_command never runs. Every entry is a prefix: `git.commit` also blocks `git.commitStaged`. */
export const COMMAND_DENYLIST: readonly string[] = [
  'workbench.action.terminal.sendSequence',
  'workbench.action.terminal.runSelectedText',
  'workbench.action.terminal.runActiveFile',
  'workbench.extensions.installExtension',
  'workbench.extensions.uninstallExtension',
  'workbench.extensions.command.installFromVSIX',
  // Commands that run other commands or tasks would bypass this list and the run category.
  'runCommands',
  'workbench.action.tasks.',
  'vscode.openFolder',
  'workbench.action.openSettingsJson',
  'workbench.action.openGlobalSettings',
  'workbench.action.openWorkspaceSettingsFile',
  'workbench.action.openApplicationSettingsJson',
  'workbench.trust.',
  'workbench.action.manageTrust',
  'workbench.action.reloadWindow',
  'workbench.action.closeWindow',
  'workbench.action.quit',
  'claudeBridge.',
  'git.commit',
  'git.push',
  'git.clean',
  'git.checkout',
  'git.branch',
  'git.reset',
  'git.stash',
  'git.revertChange',
  'git.revertSelectedRanges',
  'git.deleteBranch',
  'git.rebase',
  'git.merge',
  '_',
];

export function isDeniedCommand(id: string): boolean {
  const lower = id.toLowerCase();
  return COMMAND_DENYLIST.some((d) => lower.startsWith(d.toLowerCase()));
}
