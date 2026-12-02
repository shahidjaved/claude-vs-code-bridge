# Capability matrix

Every tool, resource, prompt and event named in the source spec ([source-spec-summary.md](source-spec-summary.md)), and what this project does about it.

**Status** is one of:
- `existing: <tool>`: already provided before this work.
- `new: <tool>`: added by the real-gaps work (0.3.0).
- `skipped: Claude Code built-in (...)`: Claude Code already does this with Read, Write, Edit, Glob, Grep or Bash, so a bridge tool would only duplicate it.
- `not possible: <reason>`: VS Code has no API for it.
- `deferred: <reason>`: possible, but not worth its cost yet.

**Permission** is the bridge policy category (see [security.md](security.md)); `read` is always allowed.

## 6. MCP Tool Categories and Required Functionality

### A. Editor Intelligence

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `get_active_editor` | new: `get_editor_context` | window.activeTextEditor, tabGroups, visibleRanges | read |
| `get_open_editors` | new: `get_editor_context` | window.activeTextEditor, tabGroups, visibleRanges | read |
| `get_document_content` | skipped: Claude Code built-in (Read). Unsaved buffers are flagged by get_editor_context; the bridge never returns file contents | - | n/a (Claude Code) |
| `get_selected_text` | new: `get_editor_context` | window.activeTextEditor, tabGroups, visibleRanges | read |
| `get_cursor_position` | new: `get_editor_context` | window.activeTextEditor, tabGroups, visibleRanges | read |
| `get_visible_ranges` | new: `get_editor_context` | window.activeTextEditor, tabGroups, visibleRanges | read |
| `get_document_metadata` | new: `get_editor_context` | window.activeTextEditor, tabGroups, visibleRanges | read |
| `get_document_symbols` | existing: `get_outline` | vscode.executeDocumentSymbolProvider | read |
| `get_definition` | existing: `go_to_definition` | vscode.executeDefinitionProvider (+ type definition, implementation, declaration) | read |
| `get_references` | existing: `find_references` | vscode.executeReferenceProvider | read |
| `get_hover_information` | existing: `get_type_info` | vscode.executeHoverProvider | read |
| `get_code_actions` | existing: `get_code_actions` | vscode.executeCodeActionProvider | read |
| `get_completion_items` | new: `get_completions` | vscode.executeCompletionItemProvider | read |
| `get_code_lenses` | deferred: reference counts come from find_references; lens commands are UI actions | - | - |
| `get_inlay_hints` | deferred: types and parameters are covered by get_type_info and the new get_signature_help | - | - |
| `get_folding_ranges` | skipped: Claude Code built-in (Read). get_outline already gives symbol line ranges | - | n/a (Claude Code) |
| `get_document_diagnostics` | existing: `get_diagnostics` | languages.getDiagnostics | read |
| `open_file` | new: `show_in_editor` | window.showTextDocument, TextEditor.revealRange | ui |
| `insert_text` | skipped: Claude Code built-in (Edit). Semantic multi-file edits are rename_symbol / apply_code_action (WorkspaceEdit) | - | n/a (Claude Code) |
| `replace_selection` | skipped: Claude Code built-in (Edit). Semantic multi-file edits are rename_symbol / apply_code_action (WorkspaceEdit) | - | n/a (Claude Code) |
| `replace_range` | skipped: Claude Code built-in (Edit). Semantic multi-file edits are rename_symbol / apply_code_action (WorkspaceEdit) | - | n/a (Claude Code) |
| `delete_range` | skipped: Claude Code built-in (Edit). Semantic multi-file edits are rename_symbol / apply_code_action (WorkspaceEdit) | - | n/a (Claude Code) |
| `apply_code_edit` | skipped: Claude Code built-in (Edit). Semantic multi-file edits are rename_symbol / apply_code_action (WorkspaceEdit) | - | n/a (Claude Code) |
| `save_document` | skipped: Claude Code built-in (Write). Bridge edit tools save the files they change | - | n/a (Claude Code) |
| `format_document` | existing: `format_document` | vscode.executeFormatDocumentProvider | edit |
| `reveal_line` | new: `show_in_editor` | window.showTextDocument, TextEditor.revealRange | ui |
| `reveal_range` | new: `show_in_editor` | window.showTextDocument, TextEditor.revealRange | ui |
| `show_diff` | new: `show_diff` | vscode.diff (git HEAD or a second file) | ui |

### B. Workspace Intelligence

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `get_workspace_info` | existing: `bridge_status` | workspace.workspaceFolders, extensions.all | read |
| `get_workspace_folders` | existing: `bridge_status` | workspace.workspaceFolders, extensions.all | read |
| `get_workspace_files` | skipped: Claude Code built-in (Glob) | - | n/a (Claude Code) |
| `search_workspace` | skipped: Claude Code built-in (Grep). Identifier searches go to find_symbol / find_references | - | n/a (Claude Code) |
| `get_file_content` | skipped: Claude Code built-in (Read) | - | n/a (Claude Code) |
| `get_file_metadata` | skipped: Claude Code built-in (Bash) | - | n/a (Claude Code) |
| `get_workspace_configuration` | skipped: Claude Code built-in (Read). .vscode/settings.json; effective merged settings are deferred | - | n/a (Claude Code) |
| `get_workspace_structure` | skipped: Claude Code built-in (Glob) | - | n/a (Claude Code) |
| `get_workspace_events` | new: `get_recent_events` | event ring fed by workspace, window, debug and task events | read |
| `get_dependency_information` | skipped: Claude Code built-in (Read). package.json, pyproject.toml, *.csproj | - | n/a (Claude Code) |
| `create_file` | skipped: Claude Code built-in (Write / Edit) | - | n/a (Claude Code) |
| `update_file` | skipped: Claude Code built-in (Write / Edit) | - | n/a (Claude Code) |
| `delete_file` | skipped: Claude Code built-in (Bash). Covered by Claude Code's own permission prompts | - | n/a (Claude Code) |
| `rename_file` | deferred: a move that also updates imports needs WorkspaceEdit.renameFile plus rename participants; Bash mv moves the file but leaves imports | - | - |
| `create_directory` | skipped: Claude Code built-in (Bash). Covered by Claude Code's own permission prompts | - | n/a (Claude Code) |
| `analyze_current_project` | skipped: Claude Code built-in (Read / Glob). Manifest files say more than any VS Code API; bridge_status lists active language extensions | - | n/a (Claude Code) |
| `identify_project_framework` | skipped: Claude Code built-in (Read / Glob). Manifest files say more than any VS Code API; bridge_status lists active language extensions | - | n/a (Claude Code) |
| `identify_project_entry_points` | skipped: Claude Code built-in (Read / Glob). Manifest files say more than any VS Code API; bridge_status lists active language extensions | - | n/a (Claude Code) |
| `analyze_dependencies` | skipped: Claude Code built-in (Read). package.json, pyproject.toml, *.csproj | - | n/a (Claude Code) |
| `analyze_project_structure` | skipped: Claude Code built-in (Read / Glob). Manifest files say more than any VS Code API; bridge_status lists active language extensions | - | n/a (Claude Code) |
| `find_related_files` | new: `analyze_change_impact` | reference and call-hierarchy providers, test-file import scan | read |
| `analyze_code_impact` | new: `analyze_change_impact` | vscode.executeReferenceProvider, call hierarchy | read |

### C. Diagnostics and Error Intelligence

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `get_diagnostics` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `get_file_diagnostics` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `get_problems_summary` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `get_error_locations` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `get_diagnostic_details` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `get_errors_by_severity` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `get_errors_by_file` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `get_language_features` | existing: `bridge_status` | extensions.all (language extensions and their state) | read |
| `compare_diagnostics` | new: `validate_changes` | diagnostics baseline captured before the first change, compared after | test |
| `detect_new_errors` | new: `validate_changes` | diagnostics baseline captured before the first change, compared after | test |
| `analyze_project_errors` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `detect_regressions` | new: `validate_changes` | diagnostics baseline captured before the first change, compared after | test |
| `analyze_file_errors` | existing: `get_diagnostics` | languages.getDiagnostics (paths, min_severity, settle wait) | read |
| `identify_related_errors` | deferred: relatedInformation is not yet surfaced by get_diagnostics | - | - |
| `suggest_diagnostic_fixes` | existing: `get_code_actions` | vscode.executeCodeActionProvider | read |
| `validate_code_changes` | new: `validate_changes` | diagnostics baseline captured before the first change, compared after | test |

### D. Terminal and Command Execution

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `create_terminal` | new: `run_in_terminal` | window.createTerminal + shell integration executeCommand / read() | run |
| `send_terminal_command` | new: `run_in_terminal` | window.createTerminal + shell integration executeCommand / read() | run |
| `get_active_terminal` | new: `get_recent_events` | onDidOpenTerminal, onDidCloseTerminal, onDidEndTerminalShellExecution (terminal category) | read |
| `get_terminal_list` | new: `get_recent_events` | onDidOpenTerminal, onDidCloseTerminal, onDidEndTerminalShellExecution (terminal category) | read |
| `show_terminal` | new: `execute_command` | workbench.action.terminal.* commands | command |
| `hide_terminal` | new: `execute_command` | workbench.action.terminal.* commands | command |
| `dispose_terminal` | new: `execute_command` | workbench.action.terminal.* commands | command |
| `get_terminal_state` | new: `get_recent_events` | onDidOpenTerminal, onDidCloseTerminal, onDidEndTerminalShellExecution (terminal category) | read |
| `get_terminal_exit_code` | new: `run_in_terminal` | window.createTerminal + shell integration executeCommand / read() | run |
| `run_terminal_command` | new: `run_in_terminal` | window.createTerminal + shell integration executeCommand / read() | run |

### E. Git and Source Control

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `get_scm_repositories` | new: `git_changes` | vscode.git extension API getAPI(1), read-only | read |
| `get_git_status` | new: `git_changes` | vscode.git extension API getAPI(1), read-only | read |
| `get_changed_files` | new: `git_changes` | vscode.git extension API getAPI(1), read-only | read |
| `get_staged_changes` | new: `git_changes` | vscode.git extension API getAPI(1), read-only | read |
| `get_current_branch` | new: `git_changes` | vscode.git extension API getAPI(1), read-only | read |
| `get_branches` | skipped: Claude Code built-in (Bash: git) | - | n/a (Claude Code) |
| `get_diff` | skipped: Claude Code built-in (Bash: git) | - | n/a (Claude Code) |
| `get_file_diff` | skipped: Claude Code built-in (Bash: git) | - | n/a (Claude Code) |
| `get_commit_history` | skipped: Claude Code built-in (Bash: git) | - | n/a (Claude Code) |
| `stage_file` | skipped: Claude Code built-in (Bash: git). Writes stay behind Claude Code's permission prompts; execute_command blocks the git.* write commands | - | n/a (Claude Code) |
| `unstage_file` | skipped: Claude Code built-in (Bash: git). Writes stay behind Claude Code's permission prompts; execute_command blocks the git.* write commands | - | n/a (Claude Code) |
| `create_branch` | skipped: Claude Code built-in (Bash: git). Writes stay behind Claude Code's permission prompts; execute_command blocks the git.* write commands | - | n/a (Claude Code) |
| `checkout_branch` | skipped: Claude Code built-in (Bash: git). Writes stay behind Claude Code's permission prompts; execute_command blocks the git.* write commands | - | n/a (Claude Code) |
| `commit_changes` | skipped: Claude Code built-in (Bash: git). Writes stay behind Claude Code's permission prompts; execute_command blocks the git.* write commands | - | n/a (Claude Code) |
| `discard_changes` | skipped: Claude Code built-in (Bash: git). Writes stay behind Claude Code's permission prompts; execute_command blocks the git.* write commands | - | n/a (Claude Code) |
| `review_code_changes` | new: `review-changes` | prompt over git_changes, show_diff, get_diagnostics, validate_changes | read |
| `analyze_working_tree` | new: `git_changes` | vscode.git extension API getAPI(1), read-only | read |
| `summarize_git_changes` | new: `git_changes` | vscode.git extension API getAPI(1), read-only | read |
| `identify_uncommitted_changes` | new: `git_changes` | vscode.git extension API getAPI(1), read-only | read |
| `compare_branch_changes` | skipped: Claude Code built-in (Bash: git) | - | n/a (Claude Code) |

### F. Debugging and Runtime Intelligence

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `start_debugging` | existing: `debug_start` | debug.startDebugging | debug |
| `stop_debugging` | existing: `debug_stop` | debug.stopDebugging | debug |
| `get_debug_sessions` | new: `debug_status` | debug.activeDebugSession, debug.breakpoints (launch.json via Read) | read |
| `get_debug_configuration` | new: `debug_status` | debug.activeDebugSession, debug.breakpoints (launch.json via Read) | read |
| `add_breakpoint` | existing: `debug_set_breakpoints` | debug.addBreakpoints | debug |
| `remove_breakpoint` | existing: `debug_clear_breakpoints` | debug.removeBreakpoints | debug |
| `get_breakpoints` | new: `debug_status` | debug.activeDebugSession, debug.breakpoints (launch.json via Read) | read |
| `get_debug_state` | new: `debug_status` | debug.activeDebugSession, debug.breakpoints (launch.json via Read) | read |
| `get_call_stack` | existing: `debug_wait_for_stop` | DAP stackTrace via DebugSession.customRequest | debug |
| `get_variables` | existing: `debug_get_variables` | DAP scopes / variables | debug |
| `evaluate_expression` | existing: `debug_evaluate` | DAP evaluate | debug |
| `step_over` | existing: `debug_step` | DAP next / stepIn / stepOut / continue | debug |
| `step_into` | existing: `debug_step` | DAP next / stepIn / stepOut / continue | debug |
| `step_out` | existing: `debug_step` | DAP next / stepIn / stepOut / continue | debug |
| `continue_execution` | existing: `debug_step` | DAP next / stepIn / stepOut / continue | debug |

### G. Testing and Test Automation

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `get_test_controllers` | not possible: no API reads another extension's TestController; the bridge runs pytest, dotnet test, vitest, jest and node --test itself | - | - |
| `get_test_items` | existing: `list_tests` | framework adapters (discovery) | test |
| `get_test_tree` | existing: `list_tests` | framework adapters (discovery) | test |
| `run_all_tests` | existing: `run_tests` | framework adapters (JUnit XML, TRX, JSON reporters) | test |
| `run_selected_tests` | existing: `run_tests` | framework adapters (JUnit XML, TRX, JSON reporters) | test |
| `get_test_results` | existing: `run_tests` | framework adapters (JUnit XML, TRX, JSON reporters) | test |
| `get_failed_tests` | existing: `run_tests` | framework adapters (JUnit XML, TRX, JSON reporters) | test |
| `get_test_output` | existing: `run_tests` | framework adapters (JUnit XML, TRX, JSON reporters) | test |
| `get_test_coverage` | deferred: coverage formats differ per framework | - | - |
| `get_test_configuration` | skipped: Claude Code built-in (Read). vitest / jest / pytest config files | - | n/a (Claude Code) |
| `run_test_file` | existing: `run_tests` | framework adapters (JUnit XML, TRX, JSON reporters) | test |
| `run_test_suite` | existing: `run_tests` | framework adapters (JUnit XML, TRX, JSON reporters) | test |
| `rerun_failed_tests` | existing: `run_tests` | framework adapters (JUnit XML, TRX, JSON reporters) | test |
| `analyze_test_failures` | new: `investigate-test-failures` | prompt over run_tests and the debugger | read |
| `compare_test_results` | deferred: validate_changes reports failures in the affected tests | - | - |
| `analyze_test_coverage` | deferred: coverage formats differ per framework | - | - |
| `generate_test_report` | new: `session_report` | activity log | read |

### H. Tasks and Build Automation

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `get_available_tasks` | new: `list_tasks` | tasks.fetchTasks | read |
| `get_task_definitions` | new: `list_tasks` | tasks.fetchTasks | read |
| `run_task` | new: `run_task` | tasks.executeTask, onDidEndTaskProcess, problem-matcher diagnostics | run |
| `terminate_task` | new: `terminate_task` | TaskExecution.terminate | run |
| `get_task_problems` | new: `run_task` | exit code, problems added and resolved during the task | run |
| `get_build_errors` | new: `run_task` | exit code, problems added and resolved during the task | run |
| `get_build_status` | new: `run_task` | exit code, problems added and resolved during the task | run |

### I. VS Code UI and Interaction

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `show_information` | skipped: Claude Code built-in (chat). Claude talks to the user in Claude Code; VS Code pop-ups raised by an agent would be noise | - | n/a (Claude Code) |
| `show_warning` | skipped: Claude Code built-in (chat). Claude talks to the user in Claude Code; VS Code pop-ups raised by an agent would be noise | - | n/a (Claude Code) |
| `show_error` | skipped: Claude Code built-in (chat). Claude talks to the user in Claude Code; VS Code pop-ups raised by an agent would be noise | - | n/a (Claude Code) |
| `show_input_box` | skipped: Claude Code built-in (chat). Claude talks to the user in Claude Code; VS Code pop-ups raised by an agent would be noise | - | n/a (Claude Code) |
| `show_quick_pick` | skipped: Claude Code built-in (chat). Claude talks to the user in Claude Code; VS Code pop-ups raised by an agent would be noise | - | n/a (Claude Code) |
| `create_output_channel` | not possible: UI is declared by the extension, not created at runtime by a client; the bridge ships its own Claude Bridge panel and output channel | - | - |
| `write_output` | not possible: UI is declared by the extension, not created at runtime by a client; the bridge ships its own Claude Bridge panel and output channel | - | - |
| `create_status_bar_item` | not possible: UI is declared by the extension, not created at runtime by a client; the bridge ships its own Claude Bridge panel and output channel | - | - |
| `update_status_bar` | not possible: UI is declared by the extension, not created at runtime by a client; the bridge ships its own Claude Bridge panel and output channel | - | - |
| `create_tree_view` | not possible: UI is declared by the extension, not created at runtime by a client; the bridge ships its own Claude Bridge panel and output channel | - | - |
| `create_webview_panel` | not possible: UI is declared by the extension, not created at runtime by a client; the bridge ships its own Claude Bridge panel and output channel | - | - |
| `open_uri` | new: `execute_command` | vscode.open | command |
| `execute_command` | new: `execute_command` | commands.executeCommand (denylist + policy) | command |
| `get_available_commands` | new: `list_commands` | commands.getCommands | read |
| `get_extension_list` | new: `list_extensions` | extensions.all | read |
| `get_extension_info` | new: `list_extensions` | extensions.all | read |

### J. Extension and Language Intelligence

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `get_installed_extensions` | new: `list_extensions` | extensions.all | read |
| `get_extension_dependencies` | deferred: rarely needed; the extension's package.json shows it | - | - |
| `get_registered_languages` | deferred: bridge_status covers the languages the bridge supports | - | - |
| `get_language_configuration` | not possible: no API reads another extension's language configuration | - | - |
| `get_language_providers` | not possible: VS Code has no API to enumerate registered providers; the bridge invokes them through vscode.execute*Provider commands instead | - | - |

## 7. Advanced Composite MCP Tools

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `understand_current_context` | new: `understand_current_context` | editor + document symbols + diagnostics + git | read |
| `prepare_code_change` | skipped: Claude Code built-in (planning). Claude plans changes itself; rename_symbol dry_run previews semantic edits | - | n/a (Claude Code) |
| `apply_code_change` | skipped: Claude Code built-in (Edit). Multi-file semantic edits via rename_symbol / apply_code_action | - | n/a (Claude Code) |
| `validate_code_change` | new: `validate_changes` | baselines + diagnostics + affected tests + optional task | test |
| `fix_diagnostics` | new: `fix-diagnostics` | prompt over get_diagnostics, get_code_actions, apply_code_action | read |
| `debug_application` | new: `debug-error` | prompt over the debug_* tools | read |
| `create_development_report` | new: `session_report` | activity log (calls, files changed, approvals) | read |

## 8. MCP Resources

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `vscode://workspace/overview` | deferred: bridge_status and Read / Glob cover this; no resource yet | - | - |
| `vscode://workspace/structure` | deferred: bridge_status and Read / Glob cover this; no resource yet | - | - |
| `vscode://workspace/configuration` | deferred: bridge_status and Read / Glob cover this; no resource yet | - | - |
| `vscode://editor/active-document` | new: `vscode://editor/context` | resource over get_editor_context | read |
| `vscode://editor/selection` | new: `vscode://editor/context` | resource over get_editor_context | read |
| `vscode://editor/diagnostics` | new: `vscode://diagnostics/summary` | resource over get_diagnostics | read |
| `vscode://git/status` | new: `vscode://git/changes` | resource over git_changes | read |
| `vscode://git/changes` | new: `vscode://git/changes` | resource over git_changes | read |
| `vscode://testing/tree` | deferred: list_tests / run_tests tools; results only exist after a run | - | - |
| `vscode://testing/results` | deferred: list_tests / run_tests tools; results only exist after a run | - | - |
| `vscode://debug/session` | new: `vscode://debug/state` | resource over debug_status | read |
| `vscode://extensions/installed` | deferred: list_extensions tool | - | - |

## 9. MCP Prompts

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `analyze-project` | skipped: Claude Code built-in (Read / Glob). See analyze_current_project | - | n/a (Claude Code) |
| `review-current-file` | new: `explain-selection` | prompt; a whole-tree review is review-changes | read |
| `review-git-changes` | new: `review-changes` | prompt | read |
| `debug-current-error` | new: `debug-error` | prompt | read |
| `fix-diagnostics` | new: `fix-diagnostics` | prompt | read |
| `refactor-current-function` | deferred: ordinary Claude Code requests; the editor-first skill already routes them to the bridge tools | - | - |
| `generate-unit-tests` | deferred: ordinary Claude Code requests; the editor-first skill already routes them to the bridge tools | - | - |
| `analyze-test-failures` | new: `investigate-test-failures` | prompt | read |
| `investigate-build-failure` | deferred: validate-changes with a task covers the common case | - | - |
| `prepare-code-review` | new: `review-changes` | prompt | read |
| `validate-current-changes` | new: `validate-changes` | prompt | read |
| `generate-development-report` | deferred: session_report tool | - | - |

## 10. Real-Time Event System

| Spec name | Status | VS Code API | Permission |
|---|---|---|---|
| `onDidChangeActiveTextEditor` | new: `get_recent_events` | onDidChangeActiveTextEditor (debounced, filtered by category) | read |
| `onDidChangeTextDocument` | new: `get_recent_events` | onDidChangeTextDocument (debounced, filtered by category) | read |
| `onDidChangeTextEditorSelection` | new: `get_recent_events` | onDidChangeTextEditorSelection (debounced, filtered by category) | read |
| `onDidChangeVisibleTextEditors` | deferred: active-editor changes carry the useful signal | - | - |
| `onDidOpenTextDocument` | new: `get_recent_events` | onDidOpenTextDocument (debounced, filtered by category) | read |
| `onDidCloseTextDocument` | new: `get_recent_events` | onDidCloseTextDocument (debounced, filtered by category) | read |
| `onDidChangeWorkspaceFolders` | new: `get_recent_events` | onDidChangeWorkspaceFolders (debounced, filtered by category) | read |
| `onDidChangeConfiguration` | new: `get_recent_events` | onDidChangeConfiguration (debounced, filtered by category) | read |
| `onDidChangeDiagnostics` | new: `get_recent_events` | onDidChangeDiagnostics (debounced, filtered by category) | read |
| `onDidChangeTerminalState` | deferred: terminal open / close and shell-execution end are recorded instead | - | - |
| `onDidCloseTerminal` | new: `get_recent_events` | onDidCloseTerminal (debounced, filtered by category) | read |
| `onDidStartDebugSession` | new: `get_recent_events` | onDidStartDebugSession (debounced, filtered by category) | read |
| `onDidTerminateDebugSession` | new: `get_recent_events` | onDidTerminateDebugSession (debounced, filtered by category) | read |
| `onDidChangeBreakpoints` | new: `get_recent_events` | onDidChangeBreakpoints (debounced, filtered by category) | read |
| `onDidStartTask` | new: `get_recent_events` | onDidStartTask (debounced, filtered by category) | read |
| `onDidEndTask` | new: `get_recent_events` | onDidEndTaskProcess (carries the exit code) | read |

## 11. Security and Permission Management

See [security.md](security.md) for how the spec's policy table maps to the bridge's categories.
