#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { BridgeUnavailableError, requestFromDir } from '../../shared/client.ts';
import type { Method, MethodParams } from '../../shared/protocol.ts';

const VERSION = '0.1.0';
const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const timeoutMs = Number(process.env.CLAUDE_VSCODE_BRIDGE_TIMEOUT_MS) || 15000;

// Loaded at session start even when tool definitions are deferred (max 4096 chars).
const INSTRUCTIONS = `Semantic code tools and a debugger backed by the language servers in the user's running VS Code (Python/Pylance, C#, TypeScript/JavaScript). Prefer them to shell commands for code work; their answers are exact and compact.
- Errors: get_diagnostics { paths } instead of dotnet build / tsc --noEmit / eslint / pyright / mypy.
- Navigation: find_symbol (by name), go_to_definition, find_references, get_call_hierarchy, get_type_info instead of grep/rg/Grep for identifiers.
- Reading: get_outline gives a file's classes/methods with line ranges; then read only the needed range.
- Changes: rename_symbol (dry_run first), get_code_actions -> apply_code_action, organize_imports, format_document.
- Tests: list_tests, run_tests { paths | names | changed_only } instead of pytest / dotnet test / vitest / jest / npm test. Failures come back with file:line.
- Debugging: when a crash, exception, wrong value or failing test isn't explained by reading the code, use the debugger instead of adding print/log statements: debug_set_breakpoints { path, lines, condition? } -> debug_start { program | config } (stops on uncaught exceptions by default) -> debug_get_variables / debug_evaluate / debug_step -> debug_stop. This also applies when a plan or skill says to add diagnostic logging to gather evidence.
- Positions are { path, line, column } (1-based) or { path?, symbol: "Class.method" }.
- If a tool says the bridge is not running, fall back to the shell.`;

const server = new McpServer({ name: 'vscode-bridge', version: VERSION }, { instructions: INSTRUCTIONS });

// Tools whose definitions load upfront (Claude Code tool search defers the rest until searched).
// The everyday tools and the whole debugger loop: deferred tools are effectively invisible.
const ALWAYS_LOAD = new Set([
  'get_diagnostics',
  'find_symbol',
  'find_references',
  'go_to_definition',
  'get_outline',
  'run_tests',
  'debug_set_breakpoints',
  'debug_start',
  'debug_get_variables',
  'debug_evaluate',
  'debug_step',
  'debug_stop',
]);
const registerTool = server.registerTool.bind(server);
server.registerTool = ((name: string, config: { _meta?: Record<string, unknown> }, cb: unknown) =>
  registerTool(
    name,
    (ALWAYS_LOAD.has(name) ? { ...config, _meta: { ...config._meta, 'anthropic/alwaysLoad': true } } : config) as never,
    cb as never,
  )) as typeof server.registerTool;

type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

async function forward<M extends Method>(method: M, params: MethodParams[M], extraTimeout = 0): Promise<TextResult> {
  try {
    const r = await requestFromDir(projectDir, method, params, timeoutMs + extraTimeout);
    return { content: [{ type: 'text', text: r.text }], isError: r.isError || undefined };
  } catch (err) {
    const message = err instanceof BridgeUnavailableError ? err.message : `Error: ${(err as Error).message}`;
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}

const DEBUG_HINT =
  'If a failure is not explained by its message, find the cause with the debugger instead of adding prints: debug_set_breakpoints in the code under test at the suspicious line, debug_start (a launch.json config or the program), then debug_get_variables / debug_evaluate, then debug_stop. Rerun just these tests with run_tests { names }.';

/** Appends the debugger hint when a test run reports failures. */
function withDebugHint(r: TextResult): TextResult {
  const text = r.content[0]?.text ?? '';
  if (!/\b[1-9]\d* failed\b/.test(text)) return r;
  return { ...r, content: [{ type: 'text', text: `${text}\n\n${DEBUG_HINT}` }] };
}

// ---------- shared schemas ----------

const pathField = z.string().describe('File path relative to the workspace root (forward slashes) or absolute.');
const position = {
  path: pathField.optional().describe('File path. Optional when `symbol` alone identifies it.'),
  line: z.number().int().min(1).optional().describe('1-based line.'),
  column: z.number().int().min(1).optional().describe('1-based column; defaults to the symbol on that line or the first non-blank character.'),
  symbol: z.string().optional().describe('Symbol name instead of a position, e.g. "UserService.get_user" or "parseConfig".'),
};
const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
const mutating = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

// ---------- tools ----------

server.registerTool(
  'bridge_status',
  {
    description: 'Show the VS Code bridge status: workspace, VS Code version, and which language extensions (Pylance, C#, TypeScript) are active.',
    inputSchema: {},
    annotations: readOnly,
  },
  () => forward('status', {}),
);

server.registerTool(
  'get_diagnostics',
  {
    description:
      'Get errors/warnings from VS Code language servers. Use INSTEAD OF `tsc --noEmit`, `eslint`, `pyright`, `mypy`, `ruff check`, or `dotnet build` just to see errors. Waits for fresh results after edits.',
    inputSchema: {
      paths: z.array(z.string()).optional().describe('Files or folders (default: whole workspace).'),
      min_severity: z.enum(['error', 'warning', 'info', 'hint']).optional().describe('Default "warning".'),
      wait_ms: z.number().int().min(0).max(60000).optional().describe('Max time to wait for diagnostics to settle (default 3000).'),
      limit: z.number().int().min(1).optional().describe('Max diagnostics listed (default 50).'),
    },
    annotations: readOnly,
  },
  (args) => forward('getDiagnostics', args, args.wait_ms ?? 3000),
);

server.registerTool(
  'find_symbol',
  {
    description: 'Find classes/functions/methods by name across the workspace. Use INSTEAD OF grep/rg/findstr/Select-String for a symbol name.',
    inputSchema: {
      query: z.string().describe('Symbol name or prefix; "Class.method" narrows by container.'),
      kind: z.string().optional().describe('Filter by kind: Class, Method, Function, Interface, Variable, Property, Enum, …'),
      limit: z.number().int().min(1).optional(),
    },
    annotations: readOnly,
  },
  (args) => forward('findSymbol', args),
);

server.registerTool(
  'get_outline',
  {
    description: "List a file's classes/functions/methods with line ranges. Use INSTEAD OF reading a whole file to see its structure; then read only the needed range.",
    inputSchema: {
      path: pathField,
      depth: z.number().int().min(1).optional().describe('Nesting depth (default 3).'),
    },
    annotations: readOnly,
  },
  (args) => forward('getOutline', args),
);

server.registerTool(
  'go_to_definition',
  {
    description: 'Jump to where a symbol is defined (or its type definition / implementations / declaration). Use INSTEAD OF grepping for a definition.',
    inputSchema: {
      ...position,
      kind: z.enum(['definition', 'type_definition', 'implementation', 'declaration']).optional().describe('Default "definition".'),
    },
    annotations: readOnly,
  },
  (args) => forward('goToDefinition', args),
);

server.registerTool(
  'find_references',
  {
    description: 'Find all usages of a symbol (semantic, not textual). Use INSTEAD OF `grep -rn name` / rg.',
    inputSchema: {
      ...position,
      include_declaration: z.boolean().optional().describe('Include the declaration itself (default false).'),
      limit: z.number().int().min(1).optional(),
    },
    annotations: readOnly,
  },
  (args) => forward('findReferences', args),
);

server.registerTool(
  'get_type_info',
  {
    description: 'Get the type signature and docs of a symbol (hover info). Use instead of guessing types from code.',
    inputSchema: position,
    annotations: readOnly,
  },
  (args) => forward('getTypeInfo', args),
);

server.registerTool(
  'get_call_hierarchy',
  {
    description: 'List callers (incoming) and/or callees (outgoing) of a function. Use instead of manually tracing calls with grep.',
    inputSchema: {
      ...position,
      direction: z.enum(['incoming', 'outgoing', 'both']).optional().describe('Default "incoming".'),
      depth: z.number().int().min(1).max(4).optional().describe('Levels to expand (default 1).'),
      limit: z.number().int().min(1).optional(),
    },
    annotations: readOnly,
  },
  (args) => forward('getCallHierarchy', args),
);

server.registerTool(
  'rename_symbol',
  {
    description: 'Rename a symbol everywhere it is used (semantic rename across files), then save. Use INSTEAD OF sed / multi-file find-and-replace. Use dry_run first for wide renames.',
    inputSchema: {
      ...position,
      new_name: z.string().min(1),
      dry_run: z.boolean().optional().describe('Return planned edits without applying.'),
    },
    annotations: mutating,
  },
  (args) => forward('renameSymbol', args),
);

server.registerTool(
  'get_code_actions',
  {
    description: 'List quick fixes and refactorings for a line/range or symbol (e.g. remove unused import, add missing import). Returns numbered actions for apply_code_action. Try this before hand-editing a fix.',
    inputSchema: {
      ...position,
      end_line: z.number().int().min(1).optional(),
      end_column: z.number().int().min(1).optional(),
      only: z.string().optional().describe('Kind filter: quickfix, refactor, refactor.extract, source, source.organizeImports, …'),
    },
    annotations: readOnly,
  },
  (args) => forward('getCodeActions', args),
);

server.registerTool(
  'apply_code_action',
  {
    description: 'Apply a code action by the id returned from get_code_actions (valid 2 minutes). Saves changed files.',
    inputSchema: {
      id: z.number().int().min(1),
      dry_run: z.boolean().optional(),
    },
    annotations: mutating,
  },
  (args) => forward('applyCodeAction', args),
);

server.registerTool(
  'organize_imports',
  {
    description: "Sort and remove unused imports in a file using the language server. Use instead of manual import cleanup or isort.",
    inputSchema: { path: pathField, dry_run: z.boolean().optional() },
    annotations: mutating,
  },
  (args) => forward('organizeImports', args),
);

server.registerTool(
  'format_document',
  {
    description: 'Format one file with the configured VS Code formatter. Use INSTEAD OF prettier / black / dotnet format on a single file.',
    inputSchema: {
      path: pathField,
      dry_run: z.boolean().optional(),
      tab_size: z.number().int().min(1).optional(),
      insert_spaces: z.boolean().optional(),
    },
    annotations: mutating,
  },
  (args) => forward('formatDocument', args),
);

// ---------- tests (Phase 2) ----------

const TEST_TIMEOUT_DEFAULT = 10 * 60 * 1000;

server.registerTool(
  'list_tests',
  {
    description: 'List discovered tests (pytest, dotnet test, vitest, jest, node:test) without running them. Use instead of `pytest --collect-only` / `dotnet test --list-tests`.',
    inputSchema: {
      paths: z.array(z.string()).optional().describe('Test files/folders or .csproj (default: whole workspace).'),
      timeout_ms: z.number().int().min(10000).optional(),
    },
    annotations: readOnly,
  },
  (args) => forward('listTests', args, (args.timeout_ms ?? TEST_TIMEOUT_DEFAULT) + 20000),
);

server.registerTool(
  'run_tests',
  {
    description:
      'Run tests and get pass/fail counts plus failures only (name, file:line, message, first 15 stack lines). Use INSTEAD OF `pytest`, `dotnet test`, `npx vitest run`, `npx jest`, `node --test`, `npm test`. Progress streams to the "Claude Bridge" output channel.',
    inputSchema: {
      paths: z.array(z.string()).optional().describe('Test files, folders, or .csproj (default: all detected runners).'),
      names: z.array(z.string()).optional().describe('Test names/substrings to select; pytest node ids ("test_x.py::test_y") work too.'),
      changed_only: z.boolean().optional().describe('Only tests affected by uncommitted git changes (import graph; C# at project level).'),
      timeout_ms: z.number().int().min(10000).optional().describe('Default 600000 (10 min).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async (args) => withDebugHint(await forward('runTests', args, (args.timeout_ms ?? TEST_TIMEOUT_DEFAULT) + 20000)),
);

// ---------- debugger (Phase 3) ----------

const debugAnn = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

server.registerTool(
  'debug_start',
  {
    description:
      'Start debugging in VS Code: a launch.json config by name, or a file (Python via debugpy, JS/TS via node, C# via coreclr after dotnet build). Set breakpoints first; returns the first stop (or "running"). Use instead of adding print statements.',
    inputSchema: {
      config: z.string().optional().describe('Name of a .vscode/launch.json configuration.'),
      program: z.string().optional().describe('File to run (.py, .js/.ts, .cs/.csproj/.dll). Default: the active editor file.'),
      args: z.array(z.string()).optional(),
      stop_on_entry: z.boolean().optional(),
      break_on_exception: z
        .enum(['uncaught', 'all', 'none', 'default'])
        .optional()
        .describe('Stop on exceptions: "uncaught" (default) = crashes only; "all" = every thrown exception, even caught ones; "none"; "default" = keep VS Code\'s settings.'),
      wait_ms: z.number().int().min(0).max(120000).optional().describe('Wait this long for the first stop (default 5000).'),
    },
    annotations: debugAnn,
  },
  (args) => forward('debugStart', args, 240000 + (args.wait_ms ?? 5000)),
);

server.registerTool(
  'debug_set_breakpoints',
  {
    description: "Set the bridge's breakpoints in one file (replaces the bridge's earlier ones there; your own breakpoints are never touched). Optional condition expression.",
    inputSchema: {
      path: z.string(),
      lines: z.array(z.number().int().min(1)).min(1).describe('1-based line numbers.'),
      condition: z.string().optional().describe('Break only when this expression is true, e.g. "i == 3".'),
    },
    annotations: debugAnn,
  },
  (args) => forward('debugSetBreakpoints', args),
);

server.registerTool(
  'debug_clear_breakpoints',
  {
    description: 'Remove breakpoints set by the bridge (in one file, or all). User breakpoints are kept.',
    inputSchema: { path: z.string().optional() },
    annotations: debugAnn,
  },
  (args) => forward('debugClearBreakpoints', args),
);

server.registerTool(
  'debug_wait_for_stop',
  {
    description: 'Wait until the debuggee stops (breakpoint, step, exception) or exits. Returns reason, location with source line, top 10 stack frames and new program output.',
    inputSchema: { timeout_ms: z.number().int().min(100).max(600000).optional().describe('Default 30000.') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  (args) => forward('debugWaitForStop', args, (args.timeout_ms ?? 30000) + 20000),
);

server.registerTool(
  'debug_get_variables',
  {
    description: 'Locals and arguments of a stack frame while stopped (values truncated to 200 chars). depth > 1 expands objects.',
    inputSchema: {
      frame: z.number().int().min(0).optional().describe('Frame index from the stack (default 0 = top).'),
      depth: z.number().int().min(1).max(4).optional().describe('Default 1.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  (args) => forward('debugGetVariables', args),
);

server.registerTool(
  'debug_evaluate',
  {
    description: 'Evaluate an expression in a stopped frame (like the Debug Console). Can call functions, so it may have side effects.',
    inputSchema: { expression: z.string().min(1), frame: z.number().int().min(0).optional() },
    annotations: debugAnn,
  },
  (args) => forward('debugEvaluate', args),
);

server.registerTool(
  'debug_step',
  {
    description: 'Step over/into/out of the current line, or continue; then waits for the next stop and returns it like debug_wait_for_stop.',
    inputSchema: {
      kind: z.enum(['over', 'into', 'out', 'continue']),
      timeout_ms: z.number().int().min(100).max(600000).optional().describe('Default 10000 (30000 for continue).'),
    },
    annotations: debugAnn,
  },
  (args) => forward('debugStep', args, (args.timeout_ms ?? 30000) + 20000),
);

server.registerTool(
  'debug_stop',
  {
    description: "Stop the debug session and remove the bridge's breakpoints. Returns exit code and the tail of program output.",
    inputSchema: {},
    annotations: debugAnn,
  },
  () => forward('debugStop', {}),
);

await server.connect(new StdioServerTransport());
