---
name: editor-first
description: Use for any code work in Python, C#, TypeScript or JavaScript while the VS Code bridge is running. Finds definitions/usages, checks errors, renames, applies fixes, runs tests and tasks, reads what the user has open, and validates changes through the user's VS Code instead of grep/rg, tsc/eslint/pyright/mypy/dotnet build, sed, and pytest/dotnet test/vitest/jest.
when_to_use: You need where a symbol is defined or used; you are about to grep for an identifier, read a whole source file, run a type-checker or build to see errors, or run a test runner; the user refers to "this", "here" or their selection; you are about to change a widely used symbol or are finishing a change; you are delegating code work to a subagent.
---

# Editor-first code work

The `vscode` MCP server (tools named `mcp__plugin_vscode-bridge_vscode__*`) answers from the language servers running in the user's VS Code. The answers are semantic, fast and compact. Prefer these tools over shell commands.

## Routing rules

| Need | Use | Not |
|---|---|---|
| Check errors | `get_diagnostics` (pass `paths` to scope it) | `tsc --noEmit`, `eslint`, `pyright`, `mypy`, `ruff check`, `dotnet build` |
| Where is X defined | `go_to_definition`, or `find_symbol` if you only know the name | grep / rg / findstr / Select-String |
| Who uses X | `find_references` | `grep -rn X` |
| Who calls X | `get_call_hierarchy` (`direction: "incoming"`) | manual tracing |
| Understand a file | `get_outline` first, then Read only the needed line range | reading the whole file |
| What type is X | `get_type_info` | guessing |
| Rename anything | `rename_symbol`. Use `dry_run: true` first if more than about 10 files may change. | `sed -i`, multi-file find/replace |
| Fix an error | `get_code_actions` on the error line, then `apply_code_action { id }` | hand-editing first |
| Tidy imports / format | `organize_imports`, `format_document` | isort, prettier, black, dotnet format on one file |
| Run tests | `run_tests` (narrow with `paths`, `names`, or `changed_only: true`) | `pytest`, `dotnet test`, `npx vitest run`, `npx jest`, `node --test`, `npm test` |
| See which tests exist | `list_tests` | `pytest --collect-only`, `dotnet test --list-tests` |
| What the user has open or selected ("this", "here") | `understand_current_context` (or the cheaper `get_editor_context`) | asking them to paste it |
| Members available on an object, or a call's parameters | `get_completions`, `get_signature_help` | guessing an API |
| Before changing a function/class many places use | `analyze_change_impact` (references, callers, affected tests) | several grep / `find_references` calls |
| Check your change before you finish | `validate_changes` (new problems compared with before the edit, plus affected tests; add `task` for a build) | running build and tests by hand |
| Run a VS Code task (build, lint, npm script) | `list_tasks`, then `run_task { name }` | asking the user |
| Run something the user should watch | `run_in_terminal` (visible terminal, output + exit code) | — |
| Show the user a file or a diff | `show_in_editor`, `show_diff` | pasting large code into chat |
| What happened in VS Code meanwhile | `get_recent_events { since }` | asking the user |
| Step through code (when the user asks to debug) | the `debug_*` tools; load them with tool search | — |

## Debugger (on request)

The `debug_*` tools are not loaded by default; find them with tool search when the user asks to debug. Set breakpoints with `debug_set_breakpoints`, start with `debug_start` (`program` or a launch.json `config`; it stops on uncaught exceptions), inspect with `debug_get_variables` / `debug_evaluate` / `debug_step`, and always finish with `debug_stop`. The user's own breakpoints are never touched.

## Workflow

1. Positions: pass `{ path, line, column }` (1-based) **or** `{ path, symbol: "Class.method" }`. `symbol` alone also works when it is unique in the workspace.
2. After finishing a change, run `get_diagnostics` on the changed files and fix until clean. A hook also reports errors after each edit automatically.
3. Then run `run_tests` with `changed_only: true` (or the relevant `paths`). It returns counts and only the failures with `file:line`, so jump straight to the failing line. Rerun only the failing tests with `names`.
4. Use the shell only for building artifacts, running the app, git, package installs, and test runs that need coverage or watch mode.
5. When you hand code work to a subagent, tell it these tools exist and to use them.
6. If a tool says the bridge is not running, fall back to the shell. The hooks then allow shell commands again.
7. Tools that edit files, run tasks or terminal commands, or run VS Code commands may need the user's approval in VS Code. A result starting `APPROVAL_DENIED` means they declined (or nobody answered): do not retry on your own; say what you wanted to do.
8. Finish substantial work with `validate_changes`, and use `session_report` when the user asks what you did through the bridge.
9. A blocked shell command can be forced by appending `# bridge:allow`. Do this only for genuine plain-text searches or builds that produce output.
