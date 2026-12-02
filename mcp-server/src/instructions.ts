// Loaded at session start even when tool definitions are deferred (max 4096 chars).
export const INSTRUCTIONS = `Semantic code tools backed by the language servers in the user's running VS Code (Python/Pylance, C#, TypeScript/JavaScript). Prefer them to shell commands for code work; their answers are exact and compact.
- Errors: get_diagnostics { paths } instead of dotnet build / tsc --noEmit / eslint / pyright / mypy.
- Navigation: find_symbol (by name), go_to_definition, find_references, get_call_hierarchy, get_type_info instead of grep/rg/Grep for identifiers.
- Reading: get_outline gives a file's classes/methods with line ranges; then read only the needed range.
- Changes: rename_symbol (dry_run first), get_code_actions -> apply_code_action, organize_imports, format_document.
- Tests: list_tests, run_tests { paths | names | changed_only } instead of pytest / dotnet test / vitest / jest / npm test. Failures come back with file:line.
- Context: understand_current_context shows what the user has open and selected (file, selection, symbol at the cursor, problems, git changes); use it when they say "this", "here" or "the selected code". get_editor_context, git_changes and show_in_editor (open a file at a line for the user) are the smaller pieces.
- Before finishing a change: validate_changes (diagnostics compared with each file's state before it was first edited, plus affected tests). analyze_change_impact before changing a widely used symbol. run_task / run_in_terminal run VS Code tasks or a command in the visible terminal; the user may have to approve them in VS Code.
- A debugger (debug_* tools) exists for when the user asks to debug; find it with tool search.
- Positions are { path, line, column } (1-based) or { path?, symbol: "Class.method" }.
- A result starting APPROVAL_DENIED means the user declined in VS Code: do not retry it on your own.
- If a tool says the bridge is not running, fall back to the shell.`;
