## Code navigation, checks and tests (VS Code bridge)
- Check errors with `mcp__plugin_vscode-bridge_vscode__get_diagnostics`; never run tsc/eslint/pyright/mypy/dotnet build just to see errors.
- Definitions: `go_to_definition` or `find_symbol`. Usages: `find_references`. Callers: `get_call_hierarchy`.
- Understand a file with `get_outline` first, then read only the needed range.
- Rename with `rename_symbol` (`dry_run` first if >10 files). Fix errors with `get_code_actions` → `apply_code_action` before hand-editing.
- Run tests with `run_tests` (`changed_only: true` after a change; `names` to rerun failures), not pytest/dotnet test/vitest/jest/npm test.
- After a change: `get_diagnostics` on the changed files, then `run_tests`; fix until both are clean.
- To understand runtime behaviour, debug instead of adding prints: `debug_set_breakpoints` → `debug_start` → `debug_get_variables`/`debug_evaluate`/`debug_step` → `debug_stop`.
- Use the shell only for builds that produce artifacts, running the app, git, package installs, and coverage/watch test runs.
