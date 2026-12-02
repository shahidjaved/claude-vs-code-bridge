// MCP tools for editor context, tasks, terminal, UI, environment and workflow composites.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { EVENT_CATEGORIES, type Method, type MethodParams } from '../../../shared/protocol.ts';

export type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };
export type Forward = <M extends Method>(method: M, params: MethodParams[M], extraTimeout?: number) => Promise<TextResult>;

const pathField = z.string().describe('File path relative to the workspace root (forward slashes) or absolute.');
const position = {
  path: pathField.optional().describe('File path. Optional when `symbol` alone identifies it.'),
  line: z.number().int().min(1).optional().describe('1-based line.'),
  column: z.number().int().min(1).optional().describe('1-based column.'),
  symbol: z.string().optional().describe('Symbol name instead of a position, e.g. "UserService.get_user".'),
};
const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
const ui = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const runs = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;
const TEST_TIMEOUT_DEFAULT = 10 * 60 * 1000;

export function registerWorkspaceTools(server: McpServer, forward: Forward): void {
  server.registerTool(
    'understand_current_context',
    {
      description:
        'What the user is looking at in VS Code: active file, cursor, selected text, the symbol at the cursor, the file outline and problems, and uncommitted git changes. Use when the user says "this", "here", "the selected code", or before working on their current file.',
      inputSchema: {},
      annotations: readOnly,
    },
    () => forward('understandContext', {}),
  );

  server.registerTool(
    'get_editor_context',
    {
      description: 'Cheap snapshot of the editor: active file, cursor, selection text, visible lines and open tabs (* = unsaved).',
      inputSchema: { max_selection_chars: z.number().int().min(0).max(20000).optional().describe('Cap on selected text returned (default 2000).') },
      annotations: readOnly,
    },
    (args) => forward('getEditorContext', args),
  );

  server.registerTool(
    'get_completions',
    {
      description: "Language-server completions at a position: the members, methods and names available there (e.g. after `obj.`). Use to discover an object's API instead of guessing.",
      inputSchema: { ...position, trigger: z.string().optional().describe('Trigger character, e.g. "."'), limit: z.number().int().min(1).optional() },
      annotations: readOnly,
    },
    (args) => forward('getCompletions', args),
  );

  server.registerTool(
    'get_signature_help',
    {
      description: "Signature help inside a call's parentheses: the overloads, the active parameter and its docs.",
      inputSchema: { ...position, trigger: z.string().optional() },
      annotations: readOnly,
    },
    (args) => forward('getSignatureHelp', args),
  );

  server.registerTool(
    'show_in_editor',
    {
      description: 'Open a file in the user\'s VS Code editor and select a line range, to show them something. Changes their editor focus.',
      inputSchema: { path: pathField, line: z.number().int().min(1).optional(), end_line: z.number().int().min(1).optional() },
      annotations: ui,
    },
    (args) => forward('showInEditor', args),
  );

  server.registerTool(
    'show_diff',
    {
      description: "Open VS Code's diff view for a file against its git HEAD version (default) or against another file, for the user to review.",
      inputSchema: { path: pathField, against: z.string().optional().describe('Another workspace file; default: git HEAD.') },
      annotations: ui,
    },
    (args) => forward('showDiff', args),
  );

  server.registerTool(
    'git_changes',
    {
      description: "Uncommitted changes in this folder from VS Code's git extension: branch and changed files (staged, modified, untracked, conflicts). Read-only; use git in the shell to commit or diff.",
      inputSchema: {},
      annotations: readOnly,
    },
    () => forward('gitChanges', {}),
  );

  server.registerTool(
    'list_tasks',
    {
      description: 'List VS Code tasks for this folder (tasks.json, npm scripts, tsc and other task providers) with their group (build/test).',
      inputSchema: { filter: z.string().optional() },
      annotations: readOnly,
    },
    (args) => forward('listTasks', args),
  );

  server.registerTool(
    'run_task',
    {
      description:
        'Run a VS Code task by name and wait for it: exit code, new/resolved problems from its problem matcher, and current errors if it failed. Background/watch tasks return after wait_ms and keep running. May need the user\'s approval in VS Code.',
      inputSchema: {
        name: z.string().min(1),
        source: z.string().optional().describe('Task source when several tasks share a name (e.g. "Workspace", "npm").'),
        wait_ms: z.number().int().min(1000).max(3_600_000).optional().describe('Default 300000 (15000 for background tasks).'),
      },
      annotations: runs,
    },
    (args) => forward('runTask', args, (args.wait_ms ?? 300_000) + 20_000),
  );

  server.registerTool(
    'terminate_task',
    {
      description: 'Stop a running VS Code task by name.',
      inputSchema: { name: z.string().min(1) },
      annotations: runs,
    },
    (args) => forward('terminateTask', args),
  );

  server.registerTool(
    'run_in_terminal',
    {
      description:
        "Run a command in a visible VS Code terminal (\"Claude Bridge\") so the user sees it, and return its output and exit code (via shell integration; in PowerShell a failure may report exit code 1). Use the shell tool instead for commands the user doesn't need to watch. May need the user's approval.",
      inputSchema: {
        command: z.string().min(1),
        cwd: z.string().optional().describe('Working directory inside the workspace (default: folder root).'),
        timeout_ms: z.number().int().min(1000).max(3_600_000).optional().describe('Default 120000; on timeout the command keeps running.'),
        max_output_lines: z.number().int().min(1).max(5000).optional().describe('Default 200 (last lines).'),
      },
      annotations: runs,
    },
    (args) => forward('runInTerminal', args, (args.timeout_ms ?? 120_000) + 20_000),
  );

  server.registerTool(
    'debug_status',
    {
      description: 'Debugger state: active sessions, where the program is stopped (with stack), and all breakpoints including the user\'s.',
      inputSchema: {},
      annotations: readOnly,
    },
    () => forward('debugStatus', {}),
  );

  server.registerTool(
    'list_extensions',
    {
      description: 'Installed VS Code extensions (id, version, * = active). Built-in ones only with include_builtin.',
      inputSchema: { filter: z.string().optional(), include_builtin: z.boolean().optional() },
      annotations: readOnly,
    },
    (args) => forward('listExtensions', args),
  );

  server.registerTool(
    'list_commands',
    {
      description: 'Find VS Code command ids containing a substring (for execute_command).',
      inputSchema: { filter: z.string().min(2).describe('Part of the command id, e.g. "organizeImports".') },
      annotations: readOnly,
    },
    (args) => forward('listCommands', args),
  );

  server.registerTool(
    'execute_command',
    {
      description:
        'Run a VS Code command by id with JSON arguments (find ids with list_commands). Commands that commit, push, change trust or settings, install extensions or type into terminals are blocked. Needs the user\'s approval by default.',
      inputSchema: { command: z.string().min(1), args: z.array(z.any()).optional() },
      annotations: runs,
    },
    (args) => forward('executeCommand', { command: args.command, ...(args.args ? { args: args.args as MethodParams['executeCommand']['args'] } : {}) }),
  );

  server.registerTool(
    'analyze_change_impact',
    {
      description:
        'Before changing a function, class or field: its definition, all references grouped by file, direct callers, and the test files that may be affected. Use instead of several find_references/grep calls.',
      inputSchema: position,
      annotations: readOnly,
    },
    (args) => forward('analyzeImpact', args),
  );

  server.registerTool(
    'validate_changes',
    {
      description:
        "Check changed files before finishing: compares each file's diagnostics with its state before it was first edited (new / fixed / still present), runs the affected tests, optionally a VS Code task, and gives a PASS/FAIL verdict. Default files: uncommitted git changes.",
      inputSchema: {
        paths: z.array(z.string()).optional().describe('Files to validate (default: uncommitted changes).'),
        run_tests: z.boolean().optional().describe('Run affected tests (default true).'),
        task: z.string().optional().describe('Also run this VS Code task, e.g. a build (needs run approval).'),
        reset_baseline: z.boolean().optional().describe('Treat the current problems as the new baseline.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (args) => forward('validateChanges', args, (args.run_tests === false ? 0 : TEST_TIMEOUT_DEFAULT) + (args.task ? 320_000 : 0) + 30_000),
  );

  server.registerTool(
    'get_recent_events',
    {
      description:
        'What happened in VS Code recently: files opened/saved/edited by the user, diagnostics changes, tasks, terminal commands, debug sessions, settings. Pass the returned "next since" to get only newer events. Never includes file contents.',
      inputSchema: {
        since: z.number().int().min(0).optional().describe('"next since" from the previous call; default: the latest events.'),
        categories: z.array(z.enum(EVENT_CATEGORIES as [string, ...string[]])).optional(),
        limit: z.number().int().min(1).max(500).optional().describe('Default 100.'),
        all_folders: z.boolean().optional(),
      },
      annotations: readOnly,
    },
    (args) => forward('getRecentEvents', args as MethodParams['getRecentEvents']),
  );

  server.registerTool(
    'session_report',
    {
      description: 'Report of what the bridge did in this VS Code window: tools called, files changed by bridge edits, tasks and terminal commands, test runs, denied approvals, and current problems in changed files.',
      inputSchema: { since: z.string().optional().describe('ISO date/time.'), all_folders: z.boolean().optional() },
      annotations: readOnly,
    },
    (args) => forward('sessionReport', args),
  );
}
