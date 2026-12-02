# Source spec: tool, resource, prompt and event lists

The lists below are copied from sections 6 to 11 of the original "VS Code Intelligence Bridge" spec that this work was measured against. Only headings, list items and the policy table are kept; the spec's prose is summarised in [capability-matrix.md](capability-matrix.md) and [security.md](security.md). Names in backticks are the ones the matrix must account for.

## 6. MCP Tool Categories and Required Functionality

### A. Editor Intelligence

*Expose tools for:*

- `get_active_editor`
- `get_open_editors`
- `get_document_content`
- `get_selected_text`
- `get_cursor_position`
- `get_visible_ranges`
- `get_document_metadata`
- `get_document_symbols`
- `get_definition`
- `get_references`
- `get_hover_information`
- `get_code_actions`
- `get_completion_items`
- `get_code_lenses`
- `get_inlay_hints`
- `get_folding_ranges`
- `get_document_diagnostics`

*Editor manipulation:*

- `open_file`
- `insert_text`
- `replace_selection`
- `replace_range`
- `delete_range`
- `apply_code_edit`
- `save_document`
- `format_document`
- `reveal_line`
- `reveal_range`
- `show_diff`

### B. Workspace Intelligence

*Expose:*

- `get_workspace_info`
- `get_workspace_folders`
- `get_workspace_files`
- `search_workspace`
- `get_file_content`
- `get_file_metadata`
- `get_workspace_configuration`
- `get_workspace_structure`
- `get_workspace_events`
- `get_dependency_information`

*File operations:*

- `create_file`
- `update_file`
- `delete_file`
- `rename_file`
- `create_directory`

*Advanced capabilities:*

- `analyze_current_project`
- `identify_project_framework`
- `identify_project_entry_points`
- `analyze_dependencies`
- `analyze_project_structure`
- `find_related_files`
- `analyze_code_impact`

### C. Diagnostics and Error Intelligence

*Expose:*

- `get_diagnostics`
- `get_file_diagnostics`
- `get_problems_summary`
- `get_error_locations`
- `get_diagnostic_details`
- `get_errors_by_severity`
- `get_errors_by_file`
- `get_language_features`
- `compare_diagnostics`
- `detect_new_errors`

*Implement advanced workflows:*

- `analyze_project_errors`
- `detect_regressions`
- `analyze_file_errors`
- `identify_related_errors`
- `suggest_diagnostic_fixes`
- `validate_code_changes`

### D. Terminal and Command Execution

*Expose:*

- `create_terminal`
- `send_terminal_command`
- `get_active_terminal`
- `get_terminal_list`
- `show_terminal`
- `hide_terminal`
- `dispose_terminal`
- `get_terminal_state`
- `get_terminal_exit_code`
- `run_terminal_command`

*Important technical consideration:*

*Support:*

- Command timeout.
- Process cancellation.
- Output capture.
- Exit-code reporting.
- Working-directory selection.
- Environment-variable controls.
- Command allowlists or permission policies.

### E. Git and Source Control

*Expose:*

- `get_scm_repositories`
- `get_git_status`
- `get_changed_files`
- `get_staged_changes`
- `get_current_branch`
- `get_branches`
- `get_diff`
- `get_file_diff`
- `get_commit_history`
- `stage_file`
- `unstage_file`
- `create_branch`
- `checkout_branch`
- `commit_changes`
- `discard_changes`

*Implement advanced operations:*

- `review_code_changes`
- `analyze_working_tree`
- `summarize_git_changes`
- `identify_uncommitted_changes`
- `compare_branch_changes`

### F. Debugging and Runtime Intelligence

*Expose:*

- `start_debugging`
- `stop_debugging`
- `get_debug_sessions`
- `get_debug_configuration`
- `add_breakpoint`
- `remove_breakpoint`
- `get_breakpoints`
- `get_debug_state`
- `get_call_stack`
- `get_variables`
- `evaluate_expression`
- `step_over`
- `step_into`
- `step_out`
- `continue_execution`

*Important:*

### G. Testing and Test Automation

*Expose:*

- `get_test_controllers`
- `get_test_items`
- `get_test_tree`
- `run_all_tests`
- `run_selected_tests`
- `get_test_results`
- `get_failed_tests`
- `get_test_output`
- `get_test_coverage`
- `get_test_configuration`
- Playwright
- Jest
- Vitest
- Mocha
- Pytest

*Implement:*

- `run_test_file`
- `run_test_suite`
- `rerun_failed_tests`
- `analyze_test_failures`
- `compare_test_results`
- `analyze_test_coverage`
- `generate_test_report`

### H. Tasks and Build Automation

*Expose:*

- `get_available_tasks`
- `get_task_definitions`
- `run_task`
- `terminate_task`
- `get_task_problems`
- `get_build_errors`
- `get_build_status`

*Support:*

- npm scripts
- TypeScript compilation
- ESLint
- Prettier
- Production builds
- Unit testing
- Custom workspace tasks

### I. VS Code UI and Interaction

*Create tools for:*

- `show_information`
- `show_warning`
- `show_error`
- `show_input_box`
- `show_quick_pick`
- `create_output_channel`
- `write_output`
- `create_status_bar_item`
- `update_status_bar`
- `create_tree_view`
- `create_webview_panel`
- `open_uri`
- `execute_command`
- `get_available_commands`
- `get_extension_list`
- `get_extension_info`

*The panel should show:*

- Claude connection status.
- Active Claude task.
- Current workspace.
- Current active file.
- MCP tool activity.
- Files being read.
- Files being modified.
- Commands being executed.
- Diagnostic results.
- Test execution status.
- Debugging status.
- Pending approvals.
- Recent operation history.

### J. Extension and Language Intelligence

*Expose:*

- `get_installed_extensions`
- `get_extension_info`
- `get_extension_dependencies`
- `get_registered_languages`
- `get_language_configuration`
- `get_available_commands`
- `get_language_providers`

*Investigate:*

- Completion providers.
- Definition providers.
- Reference providers.
- Hover providers.
- Code action providers.
- Document symbol providers.
- Semantic token providers.

## 7. Advanced Composite MCP Tools

*Implement:*

### `understand_current_context`

*Return:*

- Active workspace.
- Active file.
- Selected code.
- Cursor location.
- Relevant document symbols.
- Diagnostics.
- Related files when available.
- Current Git changes.

### `analyze_current_project`

*Analyze:*

- Project framework.
- Language.
- Package manager.
- Dependencies.
- Entry points.
- Source structure.
- Configuration.
- Test framework.
- Build system.

### `analyze_code_impact`

*Before modifying code:*

- Find definitions.
- Find references.
- Identify dependent files.
- Inspect related tests.
- Identify potentially affected components.

### `prepare_code_change`

*Return:*

- Target files.
- Target ranges.
- Proposed changes.
- Reason for changes.
- Potential impact.
- Validation plan.

### `apply_code_change`

### `validate_code_change`

*After modifications:*

1. Inspect changed files.
2. Retrieve diagnostics.
3. Run formatting where appropriate.
4. Run relevant build tasks.
5. Execute relevant tests.
6. Compare diagnostics before and after.
7. Review Git diffs.
8. Generate a validation report.

### `review_code_changes`

*Analyze:*

- Changed files.
- Code quality.
- Potential regressions.
- Error introduction.
- Test coverage.
- Unnecessary modifications.
- Security concerns.

### `fix_diagnostics`

### `debug_application`

*Coordinate:*

- Debug configuration discovery.
- Debug session management.
- Breakpoint management.
- Runtime state inspection where supported.
- Error collection.
- Debugging report generation.

### `create_development_report`

*Return:*

- Work completed.
- Files modified.
- Commands executed.
- Diagnostics before and after.
- Tests executed.
- Test outcomes.
- Git changes.
- Outstanding problems.

## 8. MCP Resources

*Design resources such as:*

- `vscode://workspace/overview`
- `vscode://workspace/structure`
- `vscode://workspace/configuration`
- `vscode://editor/active-document`
- `vscode://editor/selection`
- `vscode://editor/diagnostics`
- `vscode://git/status`
- `vscode://git/changes`
- `vscode://testing/tree`
- `vscode://testing/results`
- `vscode://debug/session`
- `vscode://extensions/installed`

## 9. MCP Prompts

*Suggested prompts:*

- `analyze-project`
- `review-current-file`
- `review-git-changes`
- `debug-current-error`
- `fix-diagnostics`
- `refactor-current-function`
- `generate-unit-tests`
- `analyze-test-failures`
- `investigate-build-failure`
- `prepare-code-review`
- `validate-current-changes`
- `generate-development-report`

## 10. Real-Time Event System

*Examples:*

- `onDidChangeActiveTextEditor`
- `onDidChangeTextDocument`
- `onDidChangeTextEditorSelection`
- `onDidChangeVisibleTextEditors`
- `onDidOpenTextDocument`
- `onDidCloseTextDocument`
- `onDidChangeWorkspaceFolders`
- `onDidChangeConfiguration`
- `onDidChangeDiagnostics`
- `onDidChangeTerminalState`
- `onDidCloseTerminal`
- `onDidStartDebugSession`
- `onDidTerminateDebugSession`
- `onDidChangeBreakpoints`
- `onDidStartTask`
- `onDidEndTask`

*Requirements:*

- Avoid flooding Claude with unnecessary events.
- Support filtering by event category.
- Support event batching or debouncing.
- Maintain event timestamps.
- Handle reconnection.
- Allow subscriptions to be enabled or disabled.
- Do not transmit document contents unless required and authorized.

## 11. Security and Permission Management

*Suggested initial policy:*

| Operation | Default policy |
|---|---|
| Read editor content | Allow |
| Read workspace metadata | Allow |
| Search workspace | Allow |
| Read diagnostics | Allow |
| Read Git diff | Allow |
| Apply code changes | Configurable approval |
| Create files | Configurable approval |
| Delete files | Explicit approval |
| Execute terminal commands | Configurable approval |
| Commit changes | Explicit approval |
| Change branches | Explicit approval |
| Modify settings | Explicit approval |
| Start debugging | Configurable approval |
| Stop debugging | Configurable approval |

*Additional requirements:*

- Localhost-only server binding by default.
- Secure session authentication.
- Random session tokens.
- Workspace trust verification.
- Workspace boundary enforcement.
- Protection against path traversal.
- Protection against accidental access to secrets.
- No hardcoded credentials.
- No arbitrary remote access.
- Tool-level permission policies.
- Audit logging.
- Request timeouts.
- Cancellation support.
- Clear error handling.
- Safe handling of shell arguments.
- Explicit user approval for destructive actions.
