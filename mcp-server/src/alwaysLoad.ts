// Tools whose definitions load upfront (Claude Code tool search defers the rest until searched).
// Deferred tools are effectively invisible, so this is the set Claude reaches for by default:
// diagnostics, navigation, editing, editor context and validation. The debug_* tools are
// deliberately left out; they are found through tool search when debugging is asked for.
export const ALWAYS_LOAD: ReadonlySet<string> = new Set([
  'get_diagnostics',
  'find_symbol',
  'find_references',
  'go_to_definition',
  'get_outline',
  'rename_symbol',
  'get_code_actions',
  'apply_code_action',
  'run_tests',
  'understand_current_context',
  'analyze_change_impact',
  'validate_changes',
  'git_changes',
  'show_in_editor',
]);
