#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { BridgeUnavailableError, requestFromDir } from '../../shared/client.ts';
import type { Method, MethodParams } from '../../shared/protocol.ts';

const VERSION = '0.1.0';
const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const timeoutMs = Number(process.env.CLAUDE_VSCODE_BRIDGE_TIMEOUT_MS) || 15000;

const server = new McpServer({ name: 'vscode-bridge', version: VERSION });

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
  (args) => forward('runTests', args, (args.timeout_ms ?? TEST_TIMEOUT_DEFAULT) + 20000),
);

await server.connect(new StdioServerTransport());
