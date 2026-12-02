# Security model

The bridge gives Claude Code access to VS Code's language servers, test runners, debugger, tasks, terminal and commands. This document explains what protects that access and where the limits are.

## Transport and authentication

- **No network port.** Each VS Code window listens on a named pipe (Windows) or a unix socket in the temp folder (macOS/Linux), one per workspace folder.
- **Per-window token.** At startup the extension creates a random 32-byte token. It writes the token, the pipe path and the protocol version to a discovery file in `~/.claude-vscode-bridge/<hash>.json`. Every request must carry the token; requests without it are rejected before any handler runs. Being able to connect to the pipe is not enough.
- **File permissions.** On macOS and Linux the discovery file is created owner-only (`0600`). On Windows it relies on the permissions of your user profile folder. The file is deleted when the window closes.
- **No secrets in logs.** The token and file contents are never written to the output channel or the activity log.

## Workspace Trust

The extension declares no Restricted Mode support, so VS Code does not start it in an untrusted folder. Nothing in the bridge bypasses or changes Workspace Trust, and `execute_command` cannot run the `workbench.trust.*` or *Manage Workspace Trust* commands (see the denylist below).

## Workspace boundary

Paths from Claude are resolved against the workspace folder. A path that resolves outside it is refused with `INVALID_INPUT: path is outside the workspace`; this holds for every tool that takes a path or a position. `execute_command` may run `vscode.open` / `vscode.openWith` only on files inside the workspace. Symlinks inside the workspace are not resolved. Broad operations such as `get_diagnostics` without paths only report files inside the folder. With several folders open in one window, each folder has its own server and only sees its own files.

## Permission policy

Every bridge method belongs to one category. The extension checks the category against your policy before the method runs:

| Category | Tools | Default |
|---|---|---|
| `read` | bridge_status, get_diagnostics, find_symbol, get_outline, go_to_definition, find_references, get_type_info, get_call_hierarchy, get_code_actions, get_recent_events, get_editor_context, get_completions, get_signature_help, git_changes, list_tasks, debug_status, list_extensions, list_commands, understand_current_context, analyze_change_impact, session_report; and any edit tool called with `dry_run` | **always allow** (cannot be changed) |
| `edit` | rename_symbol, apply_code_action, organize_imports, format_document | ask |
| `test` | list_tests, run_tests, validate_changes | allow |
| `debug` | debug_* (they run your program) | allow |
| `run` | run_task, terminate_task, run_in_terminal, and validate_changes when it runs a task | ask |
| `command` | execute_command | ask |
| `ui` | show_in_editor, show_diff | allow |

Each category can be set to `allow`, `ask` or `deny`. A `deny` always wins. An "Allow for this session" answer upgrades `ask` to `allow` for that category until VS Code restarts or you run *Claude Bridge: Reset Session Approvals*.

**The policy is a user setting only.** `claudeBridge.permissions` and `claudeBridge.approvalTimeoutMs` have `application` scope, and the extension reads only their user-level value. A repository's `.vscode/settings.json` therefore cannot loosen them.

Example (in your user `settings.json`):

```json
"claudeBridge.permissions": { "edit": "allow", "run": "ask", "command": "deny" }
```

### How the spec's policy table maps to these categories

| Spec operation | Spec default | Bridge |
|---|---|---|
| Read editor content, workspace metadata, diagnostics, Git diff; search workspace | Allow | `read` (always allowed). File contents are read with Claude Code's Read tool, not the bridge. |
| Apply code changes | Configurable approval | `edit` (ask). Plain text edits use Claude Code's Edit tool and its own permission prompts. |
| Create files, delete files | Configurable / explicit approval | Not in the bridge: Claude Code's Write and Bash tools, under Claude Code's permission prompts. |
| Execute terminal commands | Configurable approval | `run` (ask). Hidden commands use Claude Code's Bash tool and its prompts. |
| Commit changes, change branches | Explicit approval | Not in the bridge: Claude Code's Bash tool (`git`). `execute_command` blocks the Git extension's write commands. |
| Modify settings | Explicit approval | Not in the bridge. `execute_command` blocks the settings-editor commands. |
| Start / stop debugging | Configurable approval | `debug` (allow by default; set it to `ask` to be prompted). |

## Approval flow

When a call needs approval:

1. VS Code shows a non-modal notification naming the tool and its target, with **Allow**, **Allow for this session** and **Deny**. Terminal commands are shown in full, and `execute_command` shows its arguments (shortened to 80 characters). Expressions and file contents are never shown.
2. The same request appears under **Pending approvals** in the Claude Bridge panel, with Allow and Deny buttons. The panel's badge shows how many are waiting. Dismissing the notification leaves the request pending in the panel.
3. If nobody answers within `claudeBridge.approvalTimeoutMs` (default 120 s), the call is refused. The MCP server waits that long for the answer before giving up, and picks up a changed timeout straight away. The timer starts when the request arrives, so a request queued behind another has less time on screen.
   If Claude stops waiting first (you cancel in Claude Code, or the connection drops), the request is withdrawn: a late click cannot run something Claude was already told had failed.
4. A refused call returns `APPROVAL_DENIED: <tool> ...` to Claude and does nothing. One notification is shown at a time; further requests queue behind it.

## execute_command denylist

`execute_command` never runs these, whatever the policy says. Every entry is a prefix (compared without case), so `git.commit` also blocks `git.commitStaged`. The list is best-effort: it covers the known dangerous commands, not every command an extension might add.

- terminal input: `workbench.action.terminal.sendSequence`, `runSelectedText`, `runActiveFile`
- extensions: `workbench.extensions.installExtension`, `uninstallExtension`, `workbench.extensions.command.installFromVSIX`
- commands that run other commands or tasks: `runCommands`, `workbench.action.tasks.*` (use `run_task`, which has its own approval), `vscode.openFolder`
- settings editors: `workbench.action.openSettingsJson`, `openGlobalSettings`, `openWorkspaceSettingsFile`, `openApplicationSettingsJson`
- trust: `workbench.trust.*`, `workbench.action.manageTrust`
- the window: `workbench.action.reloadWindow`, `closeWindow`, `quit`
- the bridge itself: `claudeBridge.*`. In addition, the panel's Allow/Deny commands only accept the tree item VS Code passes them, which carries a random per-request token, so no command call can answer an approval.
- Git writes: `git.commit`, `push`, `clean`, `checkout`, `branch`, `reset`, `stash`, `revertChange`, `revertSelectedRanges`, `deleteBranch`, `rebase`, `merge`
- internal commands: anything starting with `_`

## Audit log

Every call is recorded as one line in the **Claude Bridge** output channel and in the activity panel:

```
<tool> <category> <approval> <ok|error> <ms>ms <summary>
```

`approval` is `auto`, `approved`, `session`, `denied` or `timeout`. The summary holds paths, symbol names, task names and command lines only. It never includes file contents, expressions, breakpoint conditions or text that was inserted. The panel keeps the last 500 calls per window; *Clear Activity History* empties it.

The event ring behind `get_recent_events` follows the same rule: names, paths, counts and exit codes, never document contents. It can be turned off (`claudeBridge.events.enabled`) or narrowed to some categories (`claudeBridge.events.categories`).

## Known limitations

- **Commands are not re-gated.** A command run through `execute_command` can itself do things that other categories would gate (for example, a command that formats and saves files). Approving `execute_command` approves whatever that command does. The denylist removes the riskiest ones; keep `command` at `ask` or `deny` if that matters to you.
- **Claude Code's own tools are outside this policy.** Read, Write, Edit and Bash are governed by Claude Code's permission settings, not by the bridge.
- **Terminal exit codes in PowerShell.** With PowerShell's shell integration, `run_in_terminal` may report exit code 1 for any failing command rather than the program's real code. Output is still captured in full.
- **Approval is per window.** Each VS Code window has its own policy session, pending queue and activity log.
