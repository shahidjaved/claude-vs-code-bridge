# Design: VS Code bridge, "real gaps" release (0.3.0)

Date: 2026-12-03. Status: draft for approval.

## Intent

The bridge already gives Claude Code VS Code's language intelligence (24 tools: diagnostics,
navigation, refactoring, tests, debugger). A broad spec ("VS Code Intelligence Bridge") asked for
~250 tools. The user chose to build only the **real gaps**: capabilities only a running VS Code
can provide and Claude Code cannot already do with Read/Write/Edit/Bash/git. Everything else from
that spec is recorded in a capability matrix with the reason it is skipped.

Why: Claude already under-uses the bridge (7 bridge calls vs 737 Bash in a measured project).
More tools that duplicate built-ins would dilute tool selection further. New tools must earn
their place by exposing IDE state or IDE actions.

## Goals

1. Claude can see what the user is looking at: active file, selection, cursor, visible range,
   open tabs, and a one-call "understand current context" summary.
2. Claude can run VS Code tasks and a command in the visible terminal and get output, exit code
   and the problems they produce.
3. Claude can show things to the user (open a file at a line, open a diff).
4. Composite workflow tools: change impact, validate changes, session report.
5. A recent-events log Claude can poll.
6. MCP prompts (become slash commands in Claude Code) and MCP resources.
7. Centralized permission policy with VS Code approval dialogs, an audit log, and an activity
   panel in VS Code.

## Non-goals

- File CRUD, text search, arbitrary process execution, git CLI operations (commit, branch,
  stage, checkout): Claude Code has these.
- Rewriting the architecture into `packages/*`, switching to Streamable HTTP, pino, vitest, or a
  JSON response envelope. The existing stdio MCP + named pipe/unix socket + token architecture
  already meets the spec's architecture requirements.
- Reading other extensions' Testing-view results (no stable API), terminal scrollback (no API),
  enumerating registered language providers (no API).

## Anti-goals (failure even if it works)

- A slower or noisier everyday path: existing tools must not get slower, and read tools must
  never prompt.
- Leaking file contents or secrets into the event log, audit log, or panel.
- Approval dialogs that steal focus for read-only calls, or that hang Claude indefinitely.

## Constraints

- Strict TypeScript, no `any` in protocol types; build with the existing esbuild script.
- VS Code engine `^1.100.0` (shell integration API and tasks API are available).
- Compact text output (decided). New error messages start with a stable code:
  `CAPABILITY_UNAVAILABLE:`, `APPROVAL_DENIED:`, `NOT_FOUND:`, `INVALID_INPUT:`.
- Paths relative to the workspace root with forward slashes; 1-based lines/columns.
- Workspace boundary: every path input goes through the existing `uriFor` / `inWorkspace` checks.
- Extension stays disabled in Restricted Mode (no `untrustedWorkspaces` support declared).

## Approaches (decided)

| Decision | Options considered | Chosen |
|---|---|---|
| Approvals | (A) VS Code-side policy per category with modal dialogs; (B) rely on Claude Code's MCP permission prompts, only log | **A**: protects even when Claude Code auto-allows; panel shows pending approvals |
| Activity panel | (A) native TreeView in its own activity-bar container; (B) webview dashboard | **A**: cheap, theme-native, accessible |
| Live events | (A) debounced ring buffer read via `get_recent_events`; (B) also push MCP resource-updated notifications | **A**: Claude Code's handling of resource notifications is unverified |
| Response format | compact text vs JSON envelope | **compact text** + error code prefixes (token cost) |

## Design

### New tools (18)

| Tool | Method | Category | What it does |
|---|---|---|---|
| `get_editor_context` | `getEditorContext` | read | Active file, language, dirty flag, cursor, selection(s) with text (capped 2,000 chars), visible line range, open tabs (dirty marked). |
| `understand_current_context` | `understandContext` | read | Editor context + enclosing symbol at the cursor (document symbols) + the active file's outline (top level) + its diagnostics + git changed files (cap 20). |
| `get_completions` | `getCompletions` | read | `vscode.executeCompletionItemProvider` at a position (or `symbol` + trailing `.`-style member lookup is **not** done; position only). Label, kind, detail; capped. |
| `get_signature_help` | `getSignatureHelp` | read | `vscode.executeSignatureHelpProvider` at a position: signatures, active parameter, docs (plain text). |
| `show_in_editor` | `showInEditor` | ui | Opens a file in the user's editor and reveals/selects a line range (`showTextDocument`, `preserveFocus: false`). Explicit user-facing action, so focus change is intended. |
| `show_diff` | `showDiff` | ui | `vscode.diff` between a file and its git HEAD version (via the `vscode.git` API `toGitUri`), or between two workspace files. |
| `list_tasks` | `listTasks` | read | `tasks.fetchTasks()`: name, source (npm, typescript, workspace…), group (build/test), detail. |
| `run_task` | `runTask` | run | `tasks.executeTask`, waits for `onDidEndTaskProcess` (timeout, default 5 min), returns exit code, duration, and **new diagnostics** that appeared during the run (problem matchers feed `languages.getDiagnostics`; diff before/after). |
| `terminate_task` | `terminateTask` | run | Terminates a running task by name (`TaskExecution.terminate()`). |
| `run_in_terminal` | `runInTerminal` | run | Visible terminal (reuse one named "Claude Bridge" or create), `shellIntegration.executeCommand`, collects `execution.read()` output (tail-capped, ANSI stripped) and `exitCode` from `onDidEndTerminalShellExecution`. If shell integration does not activate within 5 s: `CAPABILITY_UNAVAILABLE:` with advice (use Bash), and the command is **not** sent blind. Optional `cwd`. |
| `debug_status` | `debugStatus` | read | Active/all debug sessions (name, type), stopped state and top frames from `DebugManager` if it owns the session, all breakpoints from `debug.breakpoints` (file:line, condition, enabled). |
| `list_extensions` | `listExtensions` | read | Installed extensions (id, version, active), filter by text; `include_builtin` false by default. |
| `list_commands` | `listCommands` | read | `commands.getCommands(true)` filtered by a required substring; capped. |
| `execute_command` | `executeCommand` | command | Runs a VS Code command id with JSON args. Always policy-checked; a built-in denylist (e.g. `workbench.action.terminal.sendSequence`, `workbench.extensions.installExtension`, `workbench.action.openSettingsJson`… see matrix) is refused outright. Result stringified and capped. |
| `analyze_change_impact` | `analyzeImpact` | read | For `{path, line|symbol}`: definition, references grouped by file, incoming callers (call hierarchy, depth 1), and affected test files (existing `tests/impact.ts` graph over files that reference it). |
| `validate_changes` | `validateChanges` | test (run if `task`) | Changed files (git working tree + index, or `paths`), fresh diagnostics on them compared to each file's **baseline** (new / fixed / still present), then optionally runs affected tests (`run_tests` with those paths, default on) and an optional named task. One report. |
| `get_recent_events` | `getRecentEvents` | read | Events since `since` (sequence number from the previous call) filtered by `categories`; returns the next `since`. |
| `session_report` | `sessionReport` | read | From the activity log: tools called (counts), files changed by bridge edits, tasks/terminal commands with exit codes, test runs with outcomes, current diagnostics of changed files, pending/denied approvals. |

`bridge_status` gains: policy summary, event log size, git API availability.

### Git

Read-only use of the built-in `vscode.git` extension API (`getAPI(1)`): repository for the folder,
`state.workingTreeChanges`, `state.indexChanges`, `state.HEAD`. If the extension is missing or
disabled, git-dependent parts of composite tools say `git: unavailable (vscode.git extension not
active)` and continue; `show_diff` against HEAD returns `CAPABILITY_UNAVAILABLE:`. Types for the
subset used are declared locally (no dependency).

### Permission policy (`extension/src/security/policy.ts`, pure logic in `shared/policy.ts`)

- Every method maps to a category in a shared table: `read`, `edit` (renameSymbol, applyCodeAction,
  organizeImports, formatDocument), `test` (runTests, listTests, validateChanges), `debug`
  (debug*), `run` (runTask, terminateTask, runInTerminal), `command` (executeCommand), `ui`
  (showInEditor, showDiff).
- Setting `claudeBridge.permissions` (object, category → `allow` | `ask` | `deny`). Defaults:
  read/test/debug/ui `allow`; edit/run/command `ask`. `read` cannot be set to ask (a read tool
  never prompts). `dry_run: true` edit calls are treated as read.
- *(Builder-check call)* `claudeBridge.permissions` and `claudeBridge.approvalTimeoutMs` are
  declared with `"scope": "application"`, so only user settings apply; a repo's
  `.vscode/settings.json` cannot loosen the gate. Unknown values fall back to the default.
- "ask" shows a **non-modal** warning notification *(builder-check call: a modal blocks the panel,
  cannot be dismissed from code, and stacks)*: summary of the call (tool, files, command line or
  task name, never file contents), buttons *Allow*, *Allow for this session* (per category, per
  window, until reload), *Deny*. The same pending approval appears in the panel with Approve /
  Deny actions; whichever answers first wins. Approvals are queued: one notification at a time,
  the rest wait in the panel. No answer within `claudeBridge.approvalTimeoutMs` (default 120 s)
  = deny; a late click on an expired notification does nothing and shows "That request already
  expired".
- *(Builder-check call)* Category can depend on params: `categoryFor(method, params)` in
  `shared/policy.ts`. `validate_changes` with `task` is `run`; `dry_run: true` edits are `read`.
  Handlers that may escalate also get a `PolicyService` in their context for in-handler checks
  (none needed in this release beyond the param rule). `execute_command` is `command` and
  additionally refuses the denylist; commands it runs are not re-gated (documented limitation).
- Denied: `APPROVAL_DENIED: <tool> was denied by the user in VS Code (policy: ask).` or
  `(policy: deny; change claudeBridge.permissions.<category>)`.
- Request timeout starts **after** approval. The MCP server adds the approval timeout to its
  client-side timeout for gated categories so it does not give up first.
- Gating happens once in `BridgeServer.handleLine`, before dispatch, so every current and future
  method is covered.

### Diagnostics baseline *(builder-check call)*

A file's baseline is its diagnostics captured just before its **first change in this window**
(first `onDidChangeTextDocument` with content changes, or first on-disk change seen by a file
watcher on source files, whichever comes first), kept per window keyed by absolute path. So
"new" means "introduced since the file was first touched while VS Code was open". If a file has
no baseline (changed before VS Code started), `validate_changes` lists its diagnostics as
"present (no baseline)" rather than "new". Baselines live until window reload;
`validate_changes { reset_baseline: true }` re-captures the current state.

### Multi-root *(builder-check call)*

Activity log, event log, baselines and session approvals are per window. Each entry carries its
folder. Tools and resources return only entries for the requesting folder by default, with paths
relative to that folder; `all_folders: true` on `get_recent_events` / `session_report` includes
the others, with paths prefixed `<folderName>/`. "Allow for this session" covers the whole window.

### Audit and activity log (`extension/src/activity.ts`)

One per window, shared by all folder servers. Each request records: time, folder, method,
category, a param summary (paths, symbol, task name, command line; **no** text bodies, no
`expression`/`args` values beyond 80 chars), approval outcome, duration, ok/error, error first
line, files changed (from edit results). Kept in memory (last 500) and written at info level to
the "Claude Bridge" output channel as one line per call. Feeds the panel and `session_report`.
`session_report` covers the current window lifetime (or `since` an ISO time).

### Event log (`extension/src/events.ts`)

Ring buffer (1,000), monotonically increasing `seq`, timestamps. Categories and sources:
- `editor`: active editor changed (path), selection changed (debounced 1 s, path:line only).
- `document`: opened/closed/saved (path); edited (debounced 2 s per file, change count only).
- `diagnostics`: debounced 1 s, per file error/warning counts when they change.
- `task`: started/ended (name, exit code). `terminal`: opened/closed, shell execution end (command
  line first 120 chars, exit code). `debug`: session start/terminate, breakpoints changed (count).
- `workspace`: folders changed, configuration changed (section affected only for `claudeBridge`,
  `python`, `typescript`, `dotnet`… generic "configuration changed" otherwise).
Only `file`-scheme documents inside workspace folders are recorded (skips output channels, git
URIs, untitled). Setting `claudeBridge.events.enabled` (default true) and
`claudeBridge.events.categories` (default all).

### Activity panel (`extension/src/views/activityPanel.ts`)

Activity-bar container "Claude Bridge" with one TreeView, root nodes:
- **Connection**: per folder pipe status, requests served, last request time.
- **Pending approvals** (badge count on the view): each with inline Approve / Deny commands.
- **Recent activity**: last 50 calls (icon ok/error/denied, method, duration, primary path); click
  opens the path when there is one.
- **Files changed**: files changed by bridge edits this session.
- **Tests**: last run summary. **Tasks & terminal**: last runs with exit codes.
- **Debug**: current session and stop location.
Refresh is event-driven, throttled to 4/s. Commands: refresh, clear history, open output log,
reset session approvals.

### MCP prompts (mcp-server only; text templates)

`review-changes`, `fix-diagnostics` (optional `path`), `debug-error` (optional `description`),
`validate-changes`, `explain-selection`, `investigate-test-failures` (optional `names`). Each
prompt names the bridge tools to call in order and the expected output format. They appear in
Claude Code as `/vscode-bridge:...`-style slash commands (exact naming to verify after install).

### MCP resources

`vscode://editor/context`, `vscode://diagnostics/summary`, `vscode://git/changes`,
`vscode://debug/state`, `vscode://events/recent`. Each forwards to the corresponding method and
returns `text/plain`. No subscriptions (decision 3).

### Steering

New tools get short descriptions saying what they replace or when to use them. Only
`understand_current_context` and `validate_changes` join `ALWAYS_LOAD`; the server
`instructions` text gains two lines (stay under 4,096 chars). Session-start guidance table gains
rows for "what is the user looking at" and "validate before finishing". Plugin version 0.3.0,
extension 0.3.0.

### Docs

- `docs/source-spec-summary.md`: the source spec's tool lists (sections 6 A–J, 7, 8, 9, 10, 11),
  copied from the conversation where the user pasted it, so the matrix can be checked.
- `docs/capability-matrix.md`: every capability in the source spec, sections A–J and 7–10, with
  status (existing tool / new tool / skipped: Claude Code built-in / not possible: reason).
- `docs/security.md`: policy, defaults, approval flow, audit log, boundaries, token.
- README: new tools, settings, panel, prompts.

### Tests

- Unit (`node --test`, existing setup): policy decisions (defaults, overrides, read never asks,
  dry-run), method→category table covers every method, event log (ring wrap, `since`, category
  filter, debounce with fake timers), param summarizer never includes text bodies, ANSI strip and
  output tail cap, diagnostics before/after diff, command denylist.
- Integration (`extension/src/test/suite.ts`): editor context with an opened fixture file and
  selection, list_tasks on a fixture with a `tasks.json`, run_task exit code, event log records
  open/save, policy deny path.
- Live: through Claude Code against the TypeScript fixture: context, task run with a problem,
  validate_changes, terminal run (PowerShell shell integration), approval dialog allow/deny,
  panel shows the calls.

## Left to the builder

`run_task` on background/watch tasks (return once the problem matcher reports the first
"finished" cycle or after `wait_ms`, task left running), how the MCP server learns the approval
timeout (discovery file field), resources without a dedicated method (compose existing ones),
file layout within `extension/src/handlers`, exact output text formats (following existing
style), the panel's icons, the exact denylist entries (documented in the matrix), the fixture
`tasks.json` contents.
