# claude-vscode-bridge

Lets Claude Code use VS Code's language servers instead of shell commands. You get diagnostics, symbol search, definitions, references, hover types, call hierarchy, rename, code actions, organize imports and formatting. Claude stops running `tsc`, `eslint`, `pyright`, `mypy`, `dotnet build`, `grep`, `rg` or `sed` for these jobs. It works for Python, C#, TypeScript and JavaScript on Windows, macOS and Linux.

```
Claude Code ──stdio──► MCP server ──named pipe / unix socket──► VS Code extension ──► language servers
     └── hooks (PreToolUse redirect, PostToolUse diagnostics) use the same socket
```

## Install

```sh
npm install
npm run install-local     # build, package the .vsix, install it into VS Code
```

Then, in Claude Code:

```
/plugin marketplace add <path to this repo>
/plugin install vscode-bridge@claude-vscode-bridge-local
```

Restart Claude Code and run `/mcp`. The tools appear as `mcp__plugin_vscode-bridge_vscode__<tool>`. Open the project folder in VS Code; the bridge starts automatically for each workspace folder.

Optional: paste [plugin/CLAUDE-snippet.md](plugin/CLAUDE-snippet.md) into a project's `CLAUDE.md`.

## Tools

`bridge_status`, `get_diagnostics`, `find_symbol`, `get_outline`, `go_to_definition`, `find_references`, `get_type_info`, `get_call_hierarchy`, `rename_symbol`, `get_code_actions`, `apply_code_action`, `organize_imports`, `format_document`, `list_tests`, `run_tests`, and the eight `debug_*` tools.

**Tests.** The bridge runs each framework's own runner with machine-readable output and returns pass/fail counts plus only the failures. Each failure comes with its `file:line`, message and the first 15 stack lines. Progress streams to the *Claude Bridge* output channel.

| Language | Runner | Notes |
|---|---|---|
| Python | `pytest --junitxml` | Uses the interpreter selected in the Python extension. pytest must be installed in it. |
| C# | `dotnet test --logger trx` | Runs projects that reference `Microsoft.NET.Test.Sdk`, xUnit, NUnit or MSTest. Build errors are reported compactly. |
| TS/JS | vitest (JSON reporter), jest (`--json`), `node --test` (junit reporter) | Detected from `package.json`. With `paths`, the nearest `package.json` is used, so monorepos work. |

**Debugger.** `debug_start`, `debug_set_breakpoints`, `debug_clear_breakpoints`, `debug_wait_for_stop`, `debug_get_variables`, `debug_evaluate`, `debug_step`, `debug_stop`.

| Language | Adapter | Notes |
|---|---|---|
| Python | `debugpy` (Python Debugger extension) | Uses the selected interpreter. |
| JS / TS | built-in `node` (js-debug) | `.ts` runs via `tsx` if the project has it, otherwise via Node's built-in type stripping (Node 22.18+). |
| C# | `coreclr` (C# extension) | The project is built with `dotnet build -c Debug` first; build errors are returned compactly. |

You can also pass any `.vscode/launch.json` configuration with `config`, including ones with a `preLaunchTask`.

**Exceptions.** `break_on_exception` sets the debugger's exception filters for the session, using each adapter's own filter names:

| Mode | Behaviour |
|---|---|
| `uncaught` (default) | Stop on crashes. |
| `all` | Also stop on caught exceptions. |
| `none` | Never stop on exceptions. |
| `default` | Keep VS Code's settings. |

The bridge pauses briefly at program entry to set the filters before any code runs, then continues. That pause is hidden unless you pass `stop_on_entry: true`. One limitation of Node itself: an exception thrown while an ES module is being evaluated (top-level code and whatever it calls synchronously) counts as *caught*, because Node's loader awaits the evaluation, so `uncaught` cannot pause there. In that case the result says so and reports the throw site; use `all` to stop at the throw. CommonJS code and code running after module evaluation pause normally. Stops are observed through VS Code's Debug Adapter Protocol tracker, and stack frames from runtime internals are hidden. The bridge only ever adds or removes its own breakpoints, and removes them when the session ends. Set `"debug.focusWindowOnBreak": false` if you don't want VS Code to come to the front when a breakpoint hits.

`changed_only` takes changed files from `git diff HEAD` plus untracked files, then follows imports to pick the affected Python and JS/TS test files. For C#, all test projects run whenever any `.cs` or `.csproj` file changed.

- Positions are 1-based. Every position tool accepts `{ path, line, column }` or `{ path, symbol: "Class.method" }`.
- Paths are relative to the workspace root and use forward slashes.
- Tools that change files save them. They also accept `dry_run: true`.

## Hooks

- **PreToolUse** (`Bash|PowerShell`): while the bridge is running, it blocks the following and names the bridge tool to use instead.
  - Type-check or lint runs: `tsc --noEmit`, `eslint`, `pyright`, `mypy`, `ruff check`, and plain `dotnet build`.
  - Identifier searches: `grep -r`, `rg`, `git grep`, `findstr /s`, `Select-String -Recurse`.
  - In-place identifier renames: `sed -i`, `perl -pi`, `-replace | Set-Content`.
  - Test runs: `pytest`, `dotnet test`, `vitest`, `jest`, `node --test`, `npm/yarn/pnpm test`. Coverage, watch and list-only runs are still allowed.

  If the bridge is down, nothing is blocked. Append `# bridge:allow` to force a command through.
- **PostToolUse** (`Edit|Write|MultiEdit`): after each edit, it reports any errors in the edited file back to Claude.

## Recommended settings

- **Python (Pylance):** by default Pylance reports diagnostics for open files only. `get_diagnostics` opens the files it checks, but for whole-project results set this in `.vscode/settings.json`:
  `"python.analysis.diagnosticMode": "workspace"`
- **C#:** install the C# Dev Kit and set background analysis to the full solution: `"dotnet.backgroundAnalysis.analyzerDiagnosticsScope": "fullSolution"` and `"dotnet.backgroundAnalysis.compilerDiagnosticsScope": "fullSolution"`.
- **TypeScript/JavaScript:** built in. For plain JS, add `// @ts-check` or `"checkJs": true` in `jsconfig.json`.

## Troubleshooting

- **"VS Code bridge not running for this folder"**: open the folder (or a parent of Claude's working directory) in VS Code with the extension enabled. Run *Claude Bridge: Show Status*. Discovery files live in `~/.claude-vscode-bridge/`.
- **Folder opened in Restricted Mode**: the extension does not run in untrusted workspaces. Trust the folder (*Manage Workspace Trust*).
- **"No problems reported yet … WARNING: the language server had not reported"**: the server is still starting. Pylance needs about 10 s in a fresh window; C# waits until projects finish loading (`bridge_status` shows "loading projects"). Retry, or pass a larger `wait_ms`.
- **Tabs briefly appearing**: the TypeScript extension and the C# extension only report diagnostics for files open in an editor tab. `get_diagnostics` and `get_code_actions` open those files as background tabs, without moving focus or changing the active editor, and close them afterwards. To avoid this, set `"typescript.tsserver.experimental.enableProjectDiagnostics": true` and the C# full-solution scopes shown above.
- **`organize_imports` in Python or C#**: Pylance and Roslyn expose no organize-imports action through the VS Code API, so the tool falls back to their "remove unused imports/usings" fix (it does not sort). Install the isort extension for full organize-imports in Python.
- **Logs**: the *Claude Bridge* output channel. Set its log level to Debug for per-request timings.

## Development

```sh
npm run typecheck         # strict TS for extension, MCP server, hooks, tests
npm test                  # unit tests (paths, positions, symbol resolution, hook command matching)
npm run test:integration  # @vscode/test-electron against fixtures/typescript
```
