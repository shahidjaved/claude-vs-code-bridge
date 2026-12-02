# claude-vscode-bridge

Give Claude Code the same view of your code that VS Code has.

The bridge connects Claude Code to the language servers, test runners and debuggers already running in your VS Code window. Claude then uses fast, semantic tools in place of shell commands:

| Instead of… | Claude uses… |
|---|---|
| `tsc --noEmit`, `eslint`, `pyright`, `mypy`, `ruff check`, `dotnet build` to see errors | `get_diagnostics` |
| `grep -rn MyClass`, `rg`, `findstr`, `Select-String` | `find_symbol`, `find_references`, `go_to_definition` |
| `sed -i 's/old/new/'` across files | `rename_symbol` (semantic, every reference) |
| `pytest`, `dotnet test`, `npx vitest`, `npx jest`, `npm test` | `run_tests` (only the failures, with `file:line`) |
| adding `print` / `console.log` and rerunning | `debug_*` tools (breakpoints, variables, exceptions) |
| asking you to paste what you're looking at | `understand_current_context` (active file, selection, errors, git changes) |
| running the build and tests by hand before finishing | `validate_changes` (new problems since the change began, plus affected tests) |

It supports **Python, C#, TypeScript and JavaScript**. The design is cross-platform; it has been verified end to end on **Windows**, while macOS/Linux are covered by unit tests only (see [Platform support](#platform-support)).

```
Claude Code ──stdio──► MCP server ──named pipe / unix socket──► VS Code extension ──► language servers,
     │                                    ▲                                          test runners, debuggers
     └── hooks ───────────────────────────┘
```

The project has three parts:
- **VS Code extension** (`extension/`): serves VS Code's APIs over a local, token-protected pipe.
- **MCP server** (`mcp-server/`): exposes those APIs to Claude Code as tools.
- **Claude Code plugin** (`plugin/`): bundles the server, hooks that steer Claude (and its subagents) towards the tools, and a usage skill.

---

## Contents

- [Prerequisites](#prerequisites)
- [Setup](#setup)
- [Verify the setup](#verify-the-setup)
- [Recommended settings per language](#recommended-settings-per-language)
- [Day-to-day use](#day-to-day-use)
- [Tool reference](#tool-reference)
- [Approvals and the activity panel](#approvals-and-the-activity-panel)
- [Prompts and resources](#prompts-and-resources)
- [Hooks](#hooks)
- [Configuration](#configuration)
- [Updating and uninstalling](#updating-and-uninstalling)
- [Troubleshooting](#troubleshooting)
- [Security](#security)
- [Platform support](#platform-support)
- [Development](#development)

---

## Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| [VS Code](https://code.visualstudio.com/) | 1.100 or later | The `code` command must be on your `PATH`. On macOS run *Shell Command: Install 'code' command in PATH*. |
| [Node.js](https://nodejs.org/) | 22 or later | Builds the project and runs the MCP server and hooks. Node 22.18+ is also what lets the debugger run `.ts` files directly. |
| [Claude Code](https://code.claude.com/) | current | The CLI, or the VS Code extension. |
| git | any | Only needed for `run_tests` with `changed_only`. |

VS Code extensions for each language you use:

| Language | Extensions | Also needed |
|---|---|---|
| Python | **Python** (`ms-python.python`), **Pylance** (`ms-python.vscode-pylance`), **Python Debugger** (`ms-python.debugpy`) | `pytest` installed in the selected interpreter, for `run_tests` |
| C# | **C#** (`ms-dotnettools.csharp`); **C# Dev Kit** (`ms-dotnettools.csdevkit`) recommended | .NET SDK (`dotnet --version`) |
| TypeScript / JavaScript | none; built into VS Code | `vitest` or `jest` in the project if you use them; `node --test` works without either |

---

## Setup

You do this once per machine. It takes about five minutes.

### 1. Get the code and install dependencies

```sh
git clone <this repository> claude-vscode-bridge
cd claude-vscode-bridge
npm install
```

### 2. Build and install the VS Code extension

```sh
npm run install-local
```

This one command:
1. builds the extension, the MCP server and the hook scripts;
2. packages `extension/claude-vscode-bridge-<version>.vsix`;
3. installs that file with `code --install-extension`;
4. prints the plugin commands for step 3.

If `code` is not on your `PATH`, run `npm run package` instead. Then install the `.vsix` from VS Code: open the Extensions view, click **…**, and choose **Install from VSIX…**.

**Reload any VS Code windows that are already open** (Command Palette → *Developer: Reload Window*). New windows pick the extension up automatically.

### 3. Install the Claude Code plugin

From a terminal, replacing the path with where you cloned the repository:

```sh
claude plugin marketplace add "/path/to/claude-vscode-bridge"
claude plugin install vscode-bridge@claude-vscode-bridge-local
```

Or, inside the Claude Code **CLI**:

```
/plugin marketplace add /path/to/claude-vscode-bridge
/plugin install vscode-bridge@claude-vscode-bridge-local
```

> **Note:** `/plugin` commands are not available inside the Claude Code **VS Code extension**. There, use the terminal commands above.

The plugin is read directly from the `plugin/` folder of your clone, so keep the clone in place. Plugins load when a session starts, so **start a new Claude Code session** afterwards.

### 4. Open your project in VS Code

Open the project folder in VS Code and leave the window open while Claude works. The bridge starts automatically for every folder in the window.

- If VS Code asks whether you trust the folder, choose **Trust**. The extension does not run in Restricted Mode.
- Claude Code must run in that folder or a subfolder of it. The bridge is found by walking up from Claude's working directory.

### 5. (Optional) Tell Claude the rules in your project

The plugin's skill already teaches Claude when to use each tool. To make it explicit for a project, paste [`plugin/CLAUDE-snippet.md`](plugin/CLAUDE-snippet.md) into that project's `CLAUDE.md`.

---

## Verify the setup

In a new Claude Code session, inside a project that is open in VS Code:

1. **Ask Claude:** *"Run the bridge_status tool."* You should see your workspace path, VS Code's version and the language extensions, for example:
   ```
   Workspace: d:\work\my-app
   VS Code 1.146.0, bridge 0.1.0, extension host pid 12345
   Language extensions:
     Pylance (ms-python.vscode-pylance 2026.4.1): active
     C# (ms-dotnettools.csharp 2.160.4): active, projects loaded
     TypeScript/JavaScript (built-in) (vscode.typescript-language-features 10.0.0): active
   ```
2. **Ask Claude:** *"Check this project for errors."* Claude should call `get_diagnostics`, not run `tsc` or `pyright`.
3. **In the Claude Code CLI,** `/mcp` lists the `vscode` server with its tools. Their full names are `mcp__plugin_vscode-bridge_vscode__<tool>`.

If step 1 says *"VS Code bridge not running for this folder"*, see [Troubleshooting](#troubleshooting).

---

## Recommended settings per language

Put these in the project's `.vscode/settings.json` (or your user settings). None are required, but they give better and faster results.

**Python**
```jsonc
{
  // Report problems for every file, not only open ones.
  "python.analysis.diagnosticMode": "workspace",
  // So run_tests and the debugger use the project's virtual environment.
  "python.defaultInterpreterPath": "${workspaceFolder}/.venv/Scripts/python.exe" // macOS/Linux: .venv/bin/python
}
```

**C#**
```jsonc
{
  // Analyse the whole solution, not just open files.
  "dotnet.backgroundAnalysis.analyzerDiagnosticsScope": "fullSolution",
  "dotnet.backgroundAnalysis.compilerDiagnosticsScope": "fullSolution"
}
```

**TypeScript / JavaScript**
```jsonc
{
  // Project-wide errors, without the bridge opening files as background tabs.
  "typescript.tsserver.experimental.enableProjectDiagnostics": true
}
```
For plain JavaScript, turn on type checking with `"checkJs": true` in `jsconfig.json`, or `// @ts-check` at the top of a file.

**Debugging (any language)**
```jsonc
{
  // Don't bring VS Code to the front every time a breakpoint hits.
  "debug.focusWindowOnBreak": false
}
```

---

## Day-to-day use

You don't call the tools yourself. Ask Claude as usual, and the plugin's skill and hooks steer it to the bridge. Examples:

- *"Why does `checkout()` fail for empty carts?"* Claude uses `find_symbol` and `get_call_hierarchy`, then `debug_set_breakpoints` and `debug_start` to inspect the values.
- *"Rename `UserService` to `AccountService`."* Claude calls `rename_symbol` with `dry_run`, then applies it. Every reference changes and the files are saved.
- *"Fix the type errors and make sure the tests pass."* Claude loops `get_diagnostics` → `get_code_actions`/edits → `run_tests` with `changed_only`.

While you work:
- Keep the project's VS Code window open. If it closes, the tools report that the bridge isn't running, and the hooks stop redirecting.
- Test runs and debugger output stream to VS Code's **Claude Bridge** output channel (*View → Output*).
- When debugging, VS Code shows the session as usual. The bridge only adds or removes its own breakpoints, never yours.

---

## Tool reference

Common conventions:
- Lines and columns are **1-based**. Paths are relative to the workspace root, with forward slashes.
- Every position-based tool accepts `{ "path", "line", "column" }` **or** `{ "path", "symbol": "Class.method" }`. A unique `symbol` works on its own, without `path`.
- Results are compact: capped (default 50) and with a one-line source snippet per location.
- Tools that change files apply the edit, **save** the files, and accept `"dry_run": true` to preview.

### Code intelligence

| Tool | What it does |
|---|---|
| `bridge_status` | Workspace, VS Code version, language extensions and their state. |
| `get_diagnostics` | Errors and warnings from the language servers, for files, folders or the whole workspace. Waits for results to settle after edits. |
| `find_symbol` | Find classes, functions and methods by name across the workspace. |
| `get_outline` | A file's structure with line ranges, so Claude reads only the part it needs. |
| `go_to_definition` | Definition, type definition, implementations or declaration. |
| `find_references` | Every usage of a symbol, grouped by file. |
| `get_type_info` | Hover information: signature, type and docs. |
| `get_call_hierarchy` | Callers and/or callees, optionally several levels deep. |
| `rename_symbol` | Semantic rename across all files. |
| `get_code_actions` / `apply_code_action` | Quick fixes and refactorings, listed by number, then applied. |
| `organize_imports` | Sort and remove imports. For Python and C# it falls back to "remove unused imports/usings". |
| `format_document` | Format a file with the configured formatter. |

### Tests

| Tool | What it does |
|---|---|
| `list_tests` | Discover tests without running them. |
| `run_tests` | Run tests by `paths`, `names`, or `changed_only`. Returns counts, then failures only: name, `file:line`, message and the first 15 stack lines. |

| Language | Runner used | Notes |
|---|---|---|
| Python | `pytest` (JUnit XML) | Uses the interpreter selected in the Python extension. |
| C# | `dotnet test` (TRX) | Projects referencing `Microsoft.NET.Test.Sdk`, xUnit, NUnit or MSTest. Build errors come back one per line. |
| TS / JS | `vitest`, `jest` or `node --test` | Detected from `package.json`; for a path, the nearest `package.json` is used, so monorepos work. |

`changed_only` takes changed files from `git diff HEAD` plus untracked files, then follows imports to pick the affected Python and JS/TS tests. For C#, all test projects run when any C# file changed.

### Debugger

| Tool | What it does |
|---|---|
| `debug_set_breakpoints` | Set breakpoints in a file, with an optional condition such as `i == 3`. |
| `debug_start` | Run a file, or a `.vscode/launch.json` configuration by name (including a `preLaunchTask`). Returns the first stop. |
| `debug_wait_for_stop` | Wait for the next stop or the program's exit. |
| `debug_get_variables` | Locals and arguments of a stack frame (values truncated to 200 characters). |
| `debug_evaluate` | Evaluate an expression in the current frame. |
| `debug_step` | `over`, `into`, `out` or `continue`, then report the next stop. |
| `debug_clear_breakpoints` / `debug_stop` | Clean up. The bridge also removes its breakpoints when a session ends. |

| Language | Debugger | Notes |
|---|---|---|
| Python | debugpy | Uses the selected interpreter. |
| JS / TS | VS Code's built-in JavaScript debugger | `.ts` runs via `tsx` if the project has it, otherwise via Node's type stripping (Node 22.18+). |
| C# | coreclr | The project is built with `dotnet build` first. |

**Exceptions.** `debug_start` stops on **uncaught exceptions** by default and reports the exception, the line and the stack. `break_on_exception` changes that:
- `"all"`: also stop on caught exceptions;
- `"none"`: never stop on exceptions;
- `"default"`: keep VS Code's own exception settings.

There is one limitation in **Node** itself. An exception thrown while an **ES module** first runs (top-level code, and anything it calls directly) counts as *caught*, because Node's loader is waiting on that code. So it can't pause in `uncaught` mode. The bridge then says so and reports where the exception was thrown; rerun with `"all"` to stop at the throw. CommonJS code, and code that runs later (event handlers, servers), pause normally.

### Editor, workspace and git

| Tool | What it does |
|---|---|
| `understand_current_context` | One call for "this": active file, cursor, selection, the enclosing symbol, its errors and the folder's git changes. |
| `get_editor_context` | Active file, cursor, selection, visible range and open tabs (unsaved ones marked). |
| `get_completions` / `get_signature_help` | What the language server offers at a position: completions, and the signature of the call being typed. |
| `analyze_change_impact` | Before changing a symbol: definition, references grouped by file, callers, and the test files that import those files. |
| `show_in_editor` / `show_diff` | Open a file at a line in your editor, or open VS Code's diff view against git HEAD or another file. |
| `git_changes` | Branch and uncommitted changes from VS Code's Git extension (read-only). |
| `get_recent_events` | What happened in the IDE since a sequence number: edits, saves, diagnostics changes, task and terminal ends, debug sessions. Names and paths only, never file contents. |

### Tasks, terminal and VS Code

| Tool | What it does |
|---|---|
| `list_tasks` / `run_task` / `terminate_task` | VS Code tasks (`tasks.json`, npm scripts, detected tasks). `run_task` returns the exit code and the problems the task added or resolved; background tasks return once they are watching. |
| `run_in_terminal` | Run a command in a visible **Claude Bridge** terminal, with output and exit code captured through shell integration. |
| `debug_status` | Debug sessions, where they are stopped, and all breakpoints. |
| `list_extensions` / `list_commands` / `execute_command` | Installed extensions; commands matching a filter; run a VS Code command (some are always blocked, see [docs/security.md](docs/security.md)). |

### Workflows

| Tool | What it does |
|---|---|
| `validate_changes` | Compares errors now with the baseline VS Code captured before each file's first change (new, fixed and remaining problems), runs the tests that import the changed files, and optionally a task. Ends with a verdict. |
| `session_report` | What Claude did through the bridge this session: calls, files changed, approvals, failures. |

Tools that change something (edits, tasks, terminal, commands) may need your approval in VS Code first; see the next section.

---

## Approvals and the activity panel

The extension checks every call against a per-category policy before running it. By default:

| Category | Default | Tools |
|---|---|---|
| read | always allowed | navigation, diagnostics, editor context, git, events, reports, `dry_run` edits |
| edit | **ask** | `rename_symbol`, `apply_code_action`, `organize_imports`, `format_document` |
| test | allow | `list_tests`, `run_tests`, `validate_changes` |
| debug | allow | `debug_*` |
| run | **ask** | `run_task`, `terminate_task`, `run_in_terminal` |
| command | **ask** | `execute_command` |
| ui | allow | `show_in_editor`, `show_diff` |

When a call needs approval, VS Code shows a notification with **Allow**, **Allow for this session** and **Deny**. The request also waits in the **Claude Bridge** panel (activity bar) until you answer or `claudeBridge.approvalTimeoutMs` passes; then Claude gets `APPROVAL_DENIED`. Change the defaults in your **user** settings (a workspace cannot change them):

```json
"claudeBridge.permissions": { "edit": "allow", "run": "ask", "command": "deny" }
```

The **Claude Bridge** panel shows:
- **Connection**: each served folder, how many requests it handled and when.
- **Pending approvals**: with Allow and Deny buttons (right-click for *Allow for This Session*).
- **Recent activity**: the last 50 calls, with status, duration and time; click one to open its file.
- **Files changed**, **Tests**, **Tasks & terminal** and **Debug**.

Its title bar has *Refresh* and *Clear Activity History*; the `...` menu has *Show Status* and *Reset Session Approvals*.

---

## Prompts and resources

The MCP server also offers six workflow prompts. In Claude Code they appear as slash commands:

| Slash command | What it does |
|---|---|
| `/mcp__plugin_vscode-bridge_vscode__review-changes` | Review the uncommitted changes with diagnostics, diffs and validation. |
| `/mcp__plugin_vscode-bridge_vscode__fix-diagnostics` | Fix the errors in a path (or the workspace), trying code actions first. |
| `/mcp__plugin_vscode-bridge_vscode__debug-error` | Reproduce and explain an error under the debugger. |
| `/mcp__plugin_vscode-bridge_vscode__validate-changes` | Validate the current changes and report a verdict. |
| `/mcp__plugin_vscode-bridge_vscode__explain-selection` | Explain the code selected in VS Code. |
| `/mcp__plugin_vscode-bridge_vscode__investigate-test-failures` | Run the failing tests and find the cause. |

There are also five resources Claude can read (or you can attach with `@`): `vscode://editor/context`, `vscode://diagnostics/summary`, `vscode://git/changes`, `vscode://debug/state` and `vscode://events/recent`.

[docs/capability-matrix.md](docs/capability-matrix.md) compares the bridge with the full "VS Code Intelligence Bridge" spec, and explains why some parts are left to Claude Code's own tools.

---

## Hooks

MCP tools alone are easy for Claude to overlook: Claude Code defers MCP tool definitions until it searches for them, and much of the work happens in subagents that never see the plugin's skill. So the plugin steers Claude with several hooks. All of them are silent when the bridge isn't running for the folder.

**At session start, subagent start and after compaction** (`SessionStart`, `SubagentStart`): a short routing guide is added to Claude's context. It says which bridge tool replaces which shell habit, and to debug instead of adding print statements. Subagents get the same guide, since they don't see the main conversation's instructions.

**On prompts about runtime problems** (`UserPromptSubmit`): prompts that mention a crash, an exception, failing tests, "doesn't work", "why does …" and similar get a one-line reminder of the debugger workflow.

**Before shell commands and Grep** (`Bash`, `PowerShell`, `Grep`): while the bridge is running, these are blocked with a message naming the bridge tool to use instead:

| Blocked | Use instead |
|---|---|
| `tsc --noEmit`, `eslint`, `pyright`, `mypy`, `ruff check` | `get_diagnostics` |
| `grep -r`, `rg`, `git grep`, `findstr /s`, `Select-String -Recurse`, or the Grep tool, searching for one code symbol (`UserService`, `parseConfig`, `get_user`, `class Foo`) | `find_symbol` / `find_references` |
| `sed -i`, `perl -pi`, `-replace … \| Set-Content` renaming an identifier | `rename_symbol` |
| `pytest`, `dotnet test`, `vitest`, `jest`, `node --test`, `npm/yarn/pnpm test` | `run_tests` |

Some commands are **not** blocked:
- builds that produce output, e.g. `dotnet build -c Release`, `dotnet publish`, `npx tsc`;
- plain `dotnet build`: it only gets a hint about `get_diagnostics`, because C# analysis in VS Code covers open files by default and misses MSBuild/restore errors, so a build is still the reliable full-solution check;
- fixers such as `eslint --fix`;
- coverage, watch and list-only test runs;
- plain-text searches (log messages, config values, `ALL_CAPS` constants, single lower-case words) and searches in non-code files.

If the bridge isn't running, nothing is blocked. To force a blocked shell command through, append the comment `# bridge:allow`. A blocked Grep goes through if Claude repeats exactly the same search.

**Hints that don't block**: Claude gets a short tip, but the call goes ahead as usual. The hints add no permission decision, so nothing is auto-approved. Each hint is shown at most a few times per session.
- a search for several symbols at once (`Foo|Bar`): use `find_symbol` / `find_references`;
- reading a whole source file (Read without a range, `cat`, `Get-Content`): use `get_outline`, then read only the needed range;
- an edit that adds `print`, `console.log`, `Console.WriteLine` or similar: use breakpoints instead;
- shell output with a stack trace, a Python traceback or test failures (`PostToolUse`/`PostToolUseFailure` on `Bash`/`PowerShell`): use the debugger.

**After file edits** (`Edit`, `Write`, `MultiEdit`): the hook checks the edited file and, if there are errors, shows them to Claude straight away. It is silent when the file is clean.

**In the MCP server itself**: the server sends Claude Code a short usage summary (MCP `instructions`, loaded at session start). It also marks the everyday tools and the whole debugger loop as always loaded (`_meta["anthropic/alwaysLoad"]`, Claude Code 2.1.285 or later), so their descriptions are in context without a tool search. These are `get_diagnostics`, `find_symbol`, `find_references`, `go_to_definition`, `get_outline`, `run_tests`, `understand_current_context`, `validate_changes` and the `debug_*` tools except `debug_clear_breakpoints` and `debug_wait_for_stop`. The other tools are found through tool search when needed. When `run_tests` reports failures, it also suggests the debugger.

---

## Configuration

**VS Code settings** (*Settings → Extensions → Claude Bridge*):

| Setting | Default | Meaning |
|---|---|---|
| `claudeBridge.requestTimeoutMs` | `15000` | Maximum time for one request. Test runs, waits and debug starts have their own, longer limits. |
| `claudeBridge.maxResults` | `50` | Default cap on results per tool call. |
| `claudeBridge.permissions` | edit/run/command `ask`, others `allow` | Per-category policy: `allow`, `ask` or `deny`. User settings only. See [Approvals](#approvals-and-the-activity-panel). |
| `claudeBridge.approvalTimeoutMs` | `120000` | How long a call waits for your answer before it is denied. User settings only. |
| `claudeBridge.events.enabled` | `true` | Record IDE events for `get_recent_events` (names and paths only). |
| `claudeBridge.events.categories` | all | Which event categories to record: editor, document, diagnostics, task, terminal, debug, workspace. |

**Commands** (Command Palette): *Claude Bridge: Show Status*, *Claude Bridge: Restart Server*, *Claude Bridge: Reset Session Approvals*, *Claude Bridge: Clear Activity History*.

**Environment variable for the MCP server:** `CLAUDE_VSCODE_BRIDGE_TIMEOUT_MS` changes the client-side request timeout (default 15000 ms).

---

## Updating and uninstalling

**Update** after pulling new changes:

```sh
git pull
npm install
npm run install-local
```

Then reload your VS Code windows and start a new Claude Code session. The plugin reads from your clone, so it needs no reinstall.

**Uninstall:**

```sh
claude plugin uninstall vscode-bridge@claude-vscode-bridge-local
claude plugin marketplace remove claude-vscode-bridge-local
code --uninstall-extension local.claude-vscode-bridge
```

The folder `~/.claude-vscode-bridge/` holds only temporary discovery files and can be deleted.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| **"VS Code bridge not running for this folder"** | Open the project (or a parent folder of where Claude Code runs) in VS Code. Check that the extension is installed and enabled, then run *Claude Bridge: Show Status*. |
| Bridge not running in a folder you just opened | The folder is probably in **Restricted Mode**. Trust it (*Manage Workspace Trust*). |
| Tools missing in Claude Code | Start a **new** session (plugins load at start-up). Check `claude plugin list`. Remember `/plugin` doesn't work in the VS Code extension; use the terminal commands. |
| Extension changes not taking effect | Reload the VS Code window after `npm run install-local`. |
| **"No problems reported yet … WARNING: the language server had not reported"** | The language server is still starting: Pylance takes about 10 s in a new window, and C# waits for projects to load (`bridge_status` shows "loading projects"). Ask again, or pass a larger `wait_ms`. |
| Python errors missing for files that aren't open | Set `"python.analysis.diagnosticMode": "workspace"`. |
| Tabs briefly appear and close | TypeScript and C# only report errors for files open in a tab, so the bridge opens them as background tabs without moving focus, then closes them. Avoid it with the settings in [Recommended settings](#recommended-settings-per-language). |
| `run_tests`: "pytest is not installed" | Install pytest in the interpreter selected in VS Code (`python -m pip install pytest`), or select a different interpreter. |
| `run_tests`: "vitest/jest is listed but not installed" | Run `npm install` in the project. |
| Debugger doesn't stop on a Node crash | See the ES-module note under [Debugger](#debugger); use `break_on_exception: "all"`. |
| A shell command was blocked and you really need it | Append `# bridge:allow` to the command. |
| Anything else | Open *View → Output → Claude Bridge*. Set the channel's log level to *Debug* for per-request timings. |

---

## Security

- **Local only.** The extension listens on a named pipe (Windows) or a unix socket in the temp folder (macOS/Linux). It never opens a network port.
- **Token-authenticated.** Each window creates a random 32-byte token and writes it to a discovery file in `~/.claude-vscode-bridge/`, inside your user profile. On macOS/Linux the file is created owner-only; on Windows it relies on your profile folder's permissions. Requests without the token are rejected. The file is deleted when the window closes.
- **Trusted folders only.** The extension is disabled in VS Code's Restricted Mode.
- **No secrets in logs.** The auth token and file contents are never written to the output channel.
- **Your breakpoints are yours.** The debugger tools only ever add or remove breakpoints they created.
- **You approve changes.** Edits, tasks, terminal commands and VS Code commands ask first by default, and the policy can only be set in your user settings. Some commands (git writes, settings, trust, extension installs, the bridge's own commands) are always blocked.
- **Audited.** Every call is logged to the output channel and the activity panel with its paths and outcome, never file contents.

The full model, including known limitations, is in [docs/security.md](docs/security.md).

---

## Platform support

| Platform | Status |
|---|---|
| Windows | Verified end to end with Python, C#, TypeScript and Node projects: diagnostics, navigation, refactoring, tests, debugging and hooks. |
| macOS / Linux | Supported by design: the unix socket, paths and process handling are written cross-platform and covered by unit tests. Not yet verified end to end. Please report issues. |

---

## Development

```
extension/        VS Code extension: JSON-RPC server, handlers (diagnostics, navigation, refactor, tests, debug)
mcp-server/       MCP server (stdio), bundled into plugin/server/
hooks-src/        Hook sources, bundled into plugin/scripts/
shared/           Protocol types, discovery and the socket client used by all parts
plugin/           Claude Code plugin: .mcp.json, hooks, editor-first skill, CLAUDE.md snippet
fixtures/         Small sample projects per language, with deliberate errors, tests and debug demos
tests/            Unit tests
```

```sh
npm run build             # bundle the extension, MCP server and hooks (esbuild)
npm run typecheck         # strict TypeScript for every part
npm test                  # unit tests (node --test)
npm run test:integration  # VS Code integration tests against fixtures/typescript (downloads a VS Code build)
npm run package           # build and package the .vsix
npm run install-local     # build, package and install into your VS Code
```

To try changes, run `npm run install-local`, reload the VS Code windows you're testing with, and start a new Claude Code session.
