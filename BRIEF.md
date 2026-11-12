# Build brief: `claude-vscode-bridge`

You (Claude Code) are building a tool that lets **you** use VS Code's editor APIs (language servers, diagnostics, navigation, refactoring, tests, debugger) instead of running Bash/PowerShell commands like `tsc`, `eslint`, `pyright`, `dotnet build`, `grep`, `rg`, `findstr`, `Select-String`, or `sed`.

The user works mainly in **Python, C#, TypeScript and Node.js**, on **Windows** (PowerShell) and possibly macOS/Linux, so everything must be cross-platform.

Work in phases. Finish and verify Phase 1 completely, show the user the results, and **ask before starting Phase 2**.

Before writing hook or plugin config, check the current Claude Code docs (https://code.claude.com/docs/en/hooks and the plugins reference) because field names change between versions. Check the VS Code API docs (https://code.visualstudio.com/api/references/vscode-api) for any API you are unsure about. Do not invent APIs.

---

## 1. Architecture

Claude Code cannot call VS Code APIs directly, so the system has three parts:

```
Claude Code ──stdio──► MCP server (Node) ──named pipe / unix socket──► VS Code extension ──► VS Code APIs + language servers
     ▲                                                                        
     └── hooks (Node scripts) also talk to the extension over the same socket
```

1. **`extension/`**: a VS Code extension (TypeScript). On activation it starts a local JSON-RPC server for the current workspace and calls VS Code APIs on request.
2. **`mcp-server/`**: a Node/TypeScript MCP server using `@modelcontextprotocol/sdk` over stdio. Each MCP tool forwards to the extension and returns compact results.
3. **`plugin/`**: a Claude Code plugin that bundles the MCP server config, the hooks, and a skill with usage rules, so it installs with one command.

### Repository layout

```
claude-vscode-bridge/
├── extension/
│   ├── package.json
│   ├── src/extension.ts        # activation, server start/stop
│   ├── src/server.ts           # JSON-RPC over net.Server
│   ├── src/handlers/           # one file per tool group
│   │   ├── diagnostics.ts
│   │   ├── navigation.ts
│   │   ├── refactor.ts
│   │   ├── tests.ts            # Phase 2
│   │   └── debug.ts            # Phase 3
│   └── src/util/               # path, position, symbol-resolution helpers
├── mcp-server/
│   ├── package.json
│   └── src/index.ts
├── shared/
│   └── protocol.ts             # request/response types shared by both sides
├── plugin/
│   ├── .claude-plugin/plugin.json
│   ├── .mcp.json
│   ├── hooks/hooks.json
│   ├── scripts/                # hook scripts in Node (not bash/ps)
│   └── skills/editor-first/SKILL.md
├── fixtures/                   # tiny sample projects for testing
│   ├── python/  csharp/  typescript/  node/
└── README.md
```

---

## 2. Transport and discovery

- The extension listens on:
  - **Windows:** `\\.\pipe\claude-vscode-bridge-<hash>`
  - **macOS/Linux:** `<os.tmpdir()>/claude-vscode-bridge-<hash>.sock`
  - `<hash>` = first 12 hex chars of SHA-256 of the normalized, lower-cased workspace folder path.
- Use Node's `net` module, which handles both. Delete a stale socket file before listening on Unix.
- Protocol: newline-delimited JSON-RPC 2.0 (`{"jsonrpc":"2.0","id":1,"method":"getDiagnostics","params":{...}}`).
- **Auth:** on start, the extension generates a random 32-byte token and writes a discovery file at `~/.claude-vscode-bridge/<hash>.json` containing `{ "pipe": "...", "token": "...", "workspace": "...", "pid": 123, "version": "x.y.z" }`. Every request must include the token. Reject anything else. Delete the file on deactivate.
- **Multi-root workspaces:** register one server per workspace folder.
- **MCP server workspace resolution:** use `process.cwd()` (Claude Code's project dir, also available as `CLAUDE_PROJECT_DIR`). Walk up parent directories until a discovery file matches. If none is found, every tool returns a short error: `"VS Code bridge not running for this folder. Open the folder in VS Code with the claude-vscode-bridge extension enabled."`
- Timeouts: 15 s default per request, configurable. Never hang Claude.

---

## 3. Tool design rules (apply to every tool)

- **Compact output.** Return only what Claude needs. Plain structured text or small JSON. No full-file dumps.
- **Paths** relative to the workspace root, forward slashes. **Lines and columns 1-based** in all inputs and outputs (convert to VS Code's 0-based internally).
- **Accept symbol names, not just positions.** Every position-based tool accepts either `{ path, line, column }` **or** `{ path, symbol }`, where `symbol` is a name like `UserService.get_user`. Resolve it with `vscode.executeDocumentSymbolProvider`. If it's ambiguous, return the candidates with lines.
- **Cap results** (default 50) and say how many were omitted.
- Include a **one-line source snippet** with each location so Claude rarely needs to open the file.
- **Errors are short and actionable.**
- Tool descriptions are short and say **what shell command the tool replaces**, so Claude chooses it.
- Open documents with `vscode.workspace.openTextDocument` (not `showTextDocument`). Never steal the user's editor focus.
- Tools that change files (`rename_symbol`, `apply_code_action`, `format_document`, `organize_imports`) must apply a `WorkspaceEdit`, **save** the affected documents, and return the list of changed files with line counts. Support `dry_run: true` to return the planned changes without applying them.

---

## 4. Phase 1 tools (build these first)

| Tool | Replaces | VS Code API |
|---|---|---|
| `bridge_status` | — | Returns workspace, VS Code version, and which language extensions are active (Python/Pylance, C# / C# Dev Kit, TS built-in). |
| `get_diagnostics` | `tsc --noEmit`, `eslint`, `pyright`, `mypy`, `ruff check`, `dotnet build` used only to see errors | `vscode.languages.getDiagnostics` |
| `find_symbol` | `grep`/`rg`/`findstr`/`Select-String` for a class or function name | `vscode.executeWorkspaceSymbolProvider` |
| `get_outline` | reading a whole file to see its structure | `vscode.executeDocumentSymbolProvider` |
| `go_to_definition` | grepping for a definition | `vscode.executeDefinitionProvider` (+ `executeTypeDefinitionProvider`, `executeImplementationProvider` via a `kind` param) |
| `find_references` | `grep -rn name` | `vscode.executeReferenceProvider` |
| `get_type_info` | guessing types from code | `vscode.executeHoverProvider` (strip markdown to plain text) |
| `get_call_hierarchy` | manual tracing of callers | `vscode.prepareCallHierarchy` + `provideIncomingCalls` / `provideOutgoingCalls` |
| `rename_symbol` | `sed` / multi-file find-replace | `vscode.executeDocumentRenameProvider` |
| `get_code_actions` | manual fixes | `vscode.executeCodeActionProvider` for a range or a diagnostic. Returns numbered actions (title, kind, isPreferred). Cache the actions server-side for 2 minutes. |
| `apply_code_action` | — | applies a cached action by number (its `edit` and/or `command`) |
| `organize_imports` | manual import cleanup | code action kind `source.organizeImports` |
| `format_document` | `prettier`, `black`, `dotnet format` on one file | `vscode.executeFormatDocumentProvider` |

### `get_diagnostics` details (most important tool)

Inputs: `paths?: string[]` (files or folders; default = whole workspace), `min_severity?: "error"|"warning"|"info"` (default `"warning"`), `wait_ms?: number` (default 3000).

- For each requested file, call `openTextDocument` so its language server analyzes it.
- **Wait for diagnostics to settle:** listen to `vscode.languages.onDidChangeDiagnostics` and resolve when no change has arrived for 500 ms for the requested URIs, or when `wait_ms` is reached. This is what makes it reliable right after Claude edits a file on disk.
- Output grouped by file: `path:line:col severity [source code] message`. Finish with a summary such as `3 errors, 1 warning in 2 files`. If clean, say `No problems found` and list the files checked.
- Note for the README: Pylance only reports open files by default. Recommend `"python.analysis.diagnosticMode": "workspace"` in workspace settings. For C#, recommend the C# Dev Kit with background analysis set to the full solution.

---

## 5. Hooks (make Claude actually prefer the editor tools)

Write all hook scripts in **Node.js** so they work on Windows and Unix. Each script reads the hook JSON from stdin.

### 5a. `PreToolUse` redirect hook

- Matcher: the shell tools, i.e. `Bash`, plus `PowerShell` if that tool exists in the user's Claude Code version (check the docs).
- If the bridge is **not running** (no discovery file, or the socket doesn't answer within 300 ms), **allow** the command. Never block Claude when the bridge is down.
- If the bridge **is** running, deny these patterns with a reason that names the replacement tool:
  - type-check / lint only: `tsc --noEmit`, `npx tsc` without emit intent, `eslint`, `pyright`, `basedpyright`, `mypy`, `ruff check` → use `get_diagnostics`
  - `dotnet build` **only when** the conversation intent is checking errors; to stay simple, deny `dotnet build` with no output-producing flags and suggest `get_diagnostics`, but allow `dotnet build -c Release`, `dotnet publish`, `dotnet test`, `dotnet run`
  - symbol search: `grep -r`/`grep -rn`, `rg`, `findstr /s`, `Select-String -Recurse`, `git grep` when the pattern looks like an identifier (`^[A-Za-z_][A-Za-z0-9_.]*$`) → use `find_symbol` or `find_references`
  - in-place rename: `sed -i`, `(Get-Content …) -replace … | Set-Content` across multiple files → use `rename_symbol`
- Allow everything else, including searching for plain text, log messages, or config values.
- Use the JSON decision output documented for `PreToolUse` (`permissionDecision: "deny"` with a reason). Confirm the exact shape in the docs. Example reason: `"VS Code bridge is running: use mcp tool get_diagnostics instead of tsc. It returns language-server errors instantly."`
- Add an escape hatch: if the command contains the comment `# bridge:allow`, always allow it.

### 5b. `PostToolUse` auto-diagnostics hook

- Matcher: `Edit|Write|MultiEdit` (check the current edit tool names in the docs).
- After an edit, call the bridge's `getDiagnostics` for the edited file only (wait up to 2500 ms) and return the **errors only** to Claude as additional context using the documented `PostToolUse` output field. If there are no errors, return nothing.
- If the bridge is down, exit silently.
- Result: Claude sees type and lint errors right after every edit, without running anything.

Put the shared "find discovery file and call the socket" logic in one module (`plugin/scripts/bridge-client.js`) that both hooks import.

---

## 6. Skill and usage rules

Create `plugin/skills/editor-first/SKILL.md`, with a description saying it applies whenever Claude is reading, searching, checking or refactoring code in Python, C#, TypeScript or JavaScript. The body should state these routing rules:

- Check errors → `get_diagnostics`. Never run tsc/eslint/pyright/mypy/dotnet build just to see errors.
- Find where something is defined → `go_to_definition` or `find_symbol`.
- Find usages → `find_references`. Find callers → `get_call_hierarchy`.
- Understand a file → `get_outline` first, then read only the needed range.
- Rename anything → `rename_symbol` (use `dry_run` first if more than 10 files would change).
- Fix errors → `get_code_actions` then `apply_code_action` before hand-editing.
- After finishing a change → `get_diagnostics` on the changed files, and fix until clean.
- Use the shell only for building artifacts, running the app, git, package installs, and tests (until Phase 2).

Also produce a short `CLAUDE.md` snippet (5–8 lines) with the same rules, which the user can paste into project `CLAUDE.md` files.

---

## 7. Plugin packaging

- `plugin/.claude-plugin/plugin.json`: name `vscode-bridge`, version, description, author.
- `plugin/.mcp.json`: registers the MCP server (`node ${CLAUDE_PLUGIN_ROOT}/../mcp-server/dist/index.js`, or bundle the built server into the plugin folder with esbuild, which is preferred so the plugin is self-contained).
- `plugin/hooks/hooks.json`: the two hooks, using `${CLAUDE_PLUGIN_ROOT}` for script paths.
- After installing, run `/mcp` to see the **actual tool names** Claude Code assigns (plugin MCP tools get a prefix). Update the hook messages, the skill and the CLAUDE.md snippet to use those exact names.
- Add a local marketplace file so the user can install it with `/plugin marketplace add <path>` and then `/plugin install vscode-bridge`.
- Extension: build a `.vsix` with `@vscode/vsce` (`vsce package`) and install it with `code --install-extension claude-vscode-bridge-x.y.z.vsix`.
- Root `package.json` scripts: `build`, `package`, `install-local` (builds everything, packages the vsix, installs it, and prints the plugin install commands).

---

## 8. Phase 1 acceptance checks

Create small fixtures, each with one deliberate type error, one unused import, and a function used from two files:

- `fixtures/python/` (with `pyrightconfig.json` or settings for Pylance)
- `fixtures/csharp/` (a tiny `.csproj` console app)
- `fixtures/typescript/` (`tsconfig.json`, strict)
- `fixtures/node/` (plain JS with `// @ts-check` and `jsconfig.json`)

Verify, for **each** language, and show the user the results:

1. `bridge_status` shows the language extension as active.
2. `get_diagnostics` finds the type error in under 3 s, with no shell command run.
3. `find_symbol`, `go_to_definition`, `find_references` (finds both call sites), `get_outline`, `get_type_info` and `get_call_hierarchy` all work.
4. `rename_symbol` with `dry_run` lists both files, then applies and saves, and `get_diagnostics` is clean afterwards.
5. `get_code_actions` on the unused import offers a fix, and `apply_code_action` removes it.
6. The `PreToolUse` hook blocks `npx tsc --noEmit` with a helpful reason, and allows it after VS Code is closed.
7. The `PostToolUse` hook reports a type error right after an edit that introduces one.
8. It works on Windows (named pipe) as well as macOS/Linux (socket).

Write unit tests for path/position conversion, symbol resolution and the hook's command matching. Use `@vscode/test-electron` for a few integration tests of the extension.

**Stop here, report results, and ask the user before Phase 2.**

---

## 9. Phase 2: tests

VS Code has no stable public API for running another extension's test controllers and reading back their results, so do **not** rely on the Testing view. Instead, the extension runs the framework's runner itself with machine-readable output, parses it, and returns compact structured results:

| Language | Runner and report format |
|---|---|
| Python | `pytest` with `--junitxml` (or `pytest-json-report` if installed); use the interpreter selected in the Python extension (`ms-python.python` API `getActiveEnvironmentPath`) |
| C# | `dotnet test --logger "trx"` (parse the TRX) |
| TS / Node | detect `vitest`, `jest` or `node --test` from `package.json`; use their JSON/junit reporters |

Tools:
- `list_tests(path?)`: discovered tests (via the runner's collect/list mode).
- `run_tests({ paths?, names?, changed_only? })`: `changed_only` uses `git diff` against HEAD plus a simple import graph to pick affected test files. Output: pass/fail counts, then for failures only: test name, `file:line`, assertion message, and the **first 15 lines** of the stack trace.
- Stream progress to VS Code's output channel "Claude Bridge" so the user can watch.

Update the skill: run tests with `run_tests`, not the shell.

---

## 10. Phase 3: debugger

Use `vscode.debug` and Debug Adapter Protocol requests via `DebugSession.customRequest`:

- `debug_start({ config? , program?, args? })`: by `launch.json` config name, or a generated config for the current file (debugpy for Python, coreclr for C#, node/pwa-node for TS/JS).
- `debug_set_breakpoints({ path, lines[], condition? })` and `debug_clear_breakpoints`.
- `debug_wait_for_stop({ timeout_ms })`: returns reason, location, and the top 10 stack frames.
- `debug_get_variables({ frame?, depth? = 1 })`: locals and arguments, values truncated to 200 chars.
- `debug_evaluate({ expression, frame? })`.
- `debug_step({ kind: "over"|"into"|"out"|"continue" })` then auto-waits for the next stop.
- `debug_stop`.

Always clean up breakpoints the bridge created when the session ends.

---

## 11. Constraints

- TypeScript strict mode everywhere. No `any` in the protocol types.
- No network access other than the local pipe/socket. Bind locally only.
- Never log the auth token or file contents to the output channel at info level.
- The extension must activate on `onStartupFinished` and add no noticeable startup cost.
- Keep the README short: what it does, install steps, recommended settings per language, troubleshooting (bridge not found, language server not ready, Pylance open-files-only mode).
