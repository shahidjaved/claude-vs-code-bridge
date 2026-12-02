// Request/response types shared by the extension, the MCP server and the hooks.
// All lines and columns are 1-based. Paths are workspace-relative with forward slashes
// (absolute paths are also accepted on input).

export const PROTOCOL_VERSION = 2;

export type Severity = 'error' | 'warning' | 'info' | 'hint';

/** A position given either as line/column or as a symbol name inside a file. */
export interface PositionInput {
  /** File path, relative to the workspace root or absolute. Optional when `symbol` is given. */
  path?: string;
  /** 1-based line. */
  line?: number;
  /** 1-based column. Defaults to the first non-blank character (or the symbol on that line). */
  column?: number;
  /** Symbol name such as `UserService.get_user`. */
  symbol?: string;
}

/** Any JSON value (execute_command arguments). */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type EventCategory = 'editor' | 'document' | 'diagnostics' | 'task' | 'terminal' | 'debug' | 'workspace';

export const EVENT_CATEGORIES: readonly EventCategory[] = ['editor', 'document', 'diagnostics', 'task', 'terminal', 'debug', 'workspace'];

/** One diagnostic reduced to what before/after comparisons need (1-based line). */
export interface BaselineItem {
  line: number;
  severity: Severity;
  message: string;
  source?: string;
  code?: string;
}

export interface StatusParams {
  [key: string]: never;
}

export interface GetDiagnosticsParams {
  paths?: string[];
  min_severity?: Severity;
  wait_ms?: number;
  limit?: number;
}

export interface FindSymbolParams {
  query: string;
  kind?: string;
  limit?: number;
}

export interface GetOutlineParams {
  path: string;
  depth?: number;
}

export type DefinitionKind = 'definition' | 'type_definition' | 'implementation' | 'declaration';

export interface GoToDefinitionParams extends PositionInput {
  kind?: DefinitionKind;
}

export interface FindReferencesParams extends PositionInput {
  include_declaration?: boolean;
  limit?: number;
}

export type GetTypeInfoParams = PositionInput;

export interface GetCallHierarchyParams extends PositionInput {
  direction?: 'incoming' | 'outgoing' | 'both';
  depth?: number;
  limit?: number;
}

export interface RenameSymbolParams extends PositionInput {
  new_name: string;
  dry_run?: boolean;
}

export interface GetCodeActionsParams extends PositionInput {
  end_line?: number;
  end_column?: number;
  /** Code action kind filter, e.g. `quickfix`, `refactor`, `source.organizeImports`. */
  only?: string;
}

export interface ApplyCodeActionParams {
  id: number;
  dry_run?: boolean;
}

export interface FileEditParams {
  path: string;
  dry_run?: boolean;
}

export interface FormatDocumentParams extends FileEditParams {
  tab_size?: number;
  insert_spaces?: boolean;
}

export interface ListTestsParams {
  paths?: string[];
  timeout_ms?: number;
}

export interface RunTestsParams {
  /** Test files, folders, or (C#) .csproj files. */
  paths?: string[];
  /** Test names or substrings; pytest node ids (`file::test`) are passed through. */
  names?: string[];
  /** Run only tests affected by uncommitted git changes. */
  changed_only?: boolean;
  timeout_ms?: number;
}

export interface DebugStartParams {
  /** Name of a configuration in .vscode/launch.json. */
  config?: string;
  /** File to run (.py, .js/.ts, .cs/.csproj/.dll); default: the active editor's file. */
  program?: string;
  args?: string[];
  stop_on_entry?: boolean;
  /** Exception breakpoints for this session: uncaught (default), all thrown, none, or VS Code's current settings. */
  break_on_exception?: 'uncaught' | 'all' | 'none' | 'default';
  /** How long to wait for the first stop before returning (default 5000; 0 = return at once). */
  wait_ms?: number;
}

export interface DebugBreakpointsParams {
  path: string;
  lines: number[];
  condition?: string;
}

export interface DebugClearBreakpointsParams {
  path?: string;
}

export interface DebugWaitParams {
  timeout_ms?: number;
}

export interface DebugVariablesParams {
  frame?: number;
  depth?: number;
}

export interface DebugEvaluateParams {
  expression: string;
  frame?: number;
}

export interface DebugStepParams {
  kind: 'over' | 'into' | 'out' | 'continue';
  timeout_ms?: number;
}

export interface GetRecentEventsParams {
  /** Sequence number from the previous call's "next since"; omitted = the latest `limit` events. */
  since?: number;
  categories?: EventCategory[];
  limit?: number;
  /** Include events from the window's other workspace folders. */
  all_folders?: boolean;
}

export interface GetEditorContextParams {
  /** Cap on selected text returned (default 2000). */
  max_selection_chars?: number;
}

export interface CompletionParams extends PositionInput {
  /** Trigger character, e.g. "." */
  trigger?: string;
  limit?: number;
}

export interface SignatureHelpParams extends PositionInput {
  trigger?: string;
}

export interface ShowInEditorParams {
  path: string;
  line?: number;
  end_line?: number;
}

export interface ShowDiffParams {
  path: string;
  /** Another workspace file to compare with; default: the file's git HEAD version. */
  against?: string;
}

export interface GitChangesParams {
  [key: string]: never;
}

export interface ListTasksParams {
  filter?: string;
}

export interface RunTaskParams {
  /** Task label/name as list_tasks shows it. */
  name: string;
  /** Task source (e.g. "Workspace", "npm", "typescript") when several tasks share a name. */
  source?: string;
  /** How long to wait for the task to end (default 300000; 15000 for background tasks). */
  wait_ms?: number;
}

export interface TerminateTaskParams {
  name: string;
}

export interface RunInTerminalParams {
  command: string;
  /** Working directory inside the workspace (default: the folder root). */
  cwd?: string;
  /** Default 120000. */
  timeout_ms?: number;
  /** Default 200. */
  max_output_lines?: number;
}

export interface DebugStatusParams {
  [key: string]: never;
}

export interface ListExtensionsParams {
  filter?: string;
  include_builtin?: boolean;
}

export interface ListCommandsParams {
  /** Substring of the command id (at least 2 characters). */
  filter: string;
}

export interface ExecuteCommandParams {
  command: string;
  args?: JsonValue[];
}

export interface UnderstandContextParams {
  [key: string]: never;
}

export type AnalyzeImpactParams = PositionInput;

export interface ValidateChangesParams {
  /** Files to validate; default: uncommitted changes (git). */
  paths?: string[];
  /** Run tests affected by the files (default true). */
  run_tests?: boolean;
  /** A VS Code task to run as well (e.g. a build); needs "run" approval. */
  task?: string;
  /** Make the current diagnostics the new baseline. */
  reset_baseline?: boolean;
}

export interface SessionReportParams {
  /** ISO date/time; default: since the VS Code window started. */
  since?: string;
  all_folders?: boolean;
}

export interface MethodParams {
  status: StatusParams;
  getDiagnostics: GetDiagnosticsParams;
  findSymbol: FindSymbolParams;
  getOutline: GetOutlineParams;
  goToDefinition: GoToDefinitionParams;
  findReferences: FindReferencesParams;
  getTypeInfo: GetTypeInfoParams;
  getCallHierarchy: GetCallHierarchyParams;
  renameSymbol: RenameSymbolParams;
  getCodeActions: GetCodeActionsParams;
  applyCodeAction: ApplyCodeActionParams;
  organizeImports: FileEditParams;
  formatDocument: FormatDocumentParams;
  listTests: ListTestsParams;
  runTests: RunTestsParams;
  debugStart: DebugStartParams;
  debugSetBreakpoints: DebugBreakpointsParams;
  debugClearBreakpoints: DebugClearBreakpointsParams;
  debugWaitForStop: DebugWaitParams;
  debugGetVariables: DebugVariablesParams;
  debugEvaluate: DebugEvaluateParams;
  debugStep: DebugStepParams;
  debugStop: Record<string, never>;
  getRecentEvents: GetRecentEventsParams;
  getEditorContext: GetEditorContextParams;
  getCompletions: CompletionParams;
  getSignatureHelp: SignatureHelpParams;
  showInEditor: ShowInEditorParams;
  showDiff: ShowDiffParams;
  gitChanges: GitChangesParams;
  listTasks: ListTasksParams;
  runTask: RunTaskParams;
  terminateTask: TerminateTaskParams;
  runInTerminal: RunInTerminalParams;
  debugStatus: DebugStatusParams;
  listExtensions: ListExtensionsParams;
  listCommands: ListCommandsParams;
  executeCommand: ExecuteCommandParams;
  understandContext: UnderstandContextParams;
  analyzeImpact: AnalyzeImpactParams;
  validateChanges: ValidateChangesParams;
  sessionReport: SessionReportParams;
}

export type Method = keyof MethodParams;

export const METHODS: readonly Method[] = [
  'status',
  'getDiagnostics',
  'findSymbol',
  'getOutline',
  'goToDefinition',
  'findReferences',
  'getTypeInfo',
  'getCallHierarchy',
  'renameSymbol',
  'getCodeActions',
  'applyCodeAction',
  'organizeImports',
  'formatDocument',
  'listTests',
  'runTests',
  'debugStart',
  'debugSetBreakpoints',
  'debugClearBreakpoints',
  'debugWaitForStop',
  'debugGetVariables',
  'debugEvaluate',
  'debugStep',
  'debugStop',
  'getRecentEvents',
  'getEditorContext',
  'getCompletions',
  'getSignatureHelp',
  'showInEditor',
  'showDiff',
  'gitChanges',
  'listTasks',
  'runTask',
  'terminateTask',
  'runInTerminal',
  'debugStatus',
  'listExtensions',
  'listCommands',
  'executeCommand',
  'understandContext',
  'analyzeImpact',
  'validateChanges',
  'sessionReport',
];

export interface DiagnosticCounts {
  errors: number;
  warnings: number;
  infos: number;
  hints: number;
}

/** Every method returns compact text for Claude, plus optional machine-readable extras. */
export interface ToolResult {
  text: string;
  isError?: boolean;
  counts?: DiagnosticCounts;
  /** Workspace-relative files the call changed (edit tools), for the activity log. */
  files?: string[];
}

export interface RpcRequest<M extends Method = Method> {
  jsonrpc: '2.0';
  id: number;
  method: M;
  params: MethodParams[M];
  /** Auth token from the discovery file. */
  token: string;
}

export interface RpcError {
  code: number;
  message: string;
}

export interface RpcResponse {
  jsonrpc: '2.0';
  id: number | null;
  result?: ToolResult;
  error?: RpcError;
}

export const RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unauthorized: -32001,
  timeout: -32002,
} as const;

export interface DiscoveryInfo {
  pipe: string;
  token: string;
  workspace: string;
  pid: number;
  version: string;
  protocol: number;
  /** How long the extension waits for a user approval (ms); clients add it to their timeout. */
  approvalTimeoutMs?: number;
}
