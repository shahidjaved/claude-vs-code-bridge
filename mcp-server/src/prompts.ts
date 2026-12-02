// Reusable workflow prompts. Claude Code lists MCP prompts as slash commands.
// Pure data so the texts are unit-tested; tool names go through tool(), which rejects unknown ones.
import { TOOL_PREFIX } from '../../hooks-src/guidance.ts';
import { TOOL_NAME } from '../../shared/policy.ts';

const KNOWN = new Set(Object.values(TOOL_NAME));

function tool(name: string): string {
  if (!KNOWN.has(name)) throw new Error(`Prompt refers to unknown tool ${name}`);
  return `${TOOL_PREFIX}${name}`;
}

export interface PromptArg {
  name: string;
  description: string;
}

export interface WorkflowPrompt {
  name: string;
  title: string;
  description: string;
  args: PromptArg[];
  render(args: Record<string, string | undefined>): string;
}

const HONESTY = 'Report only what the tools showed. Absence of diagnostics or failing tests does not prove the code is correct; say what was not checked.';

export const PROMPTS: WorkflowPrompt[] = [
  {
    name: 'review-changes',
    title: 'Review uncommitted changes',
    description: 'Review the uncommitted changes in this folder using git, diagnostics, impact and tests.',
    args: [],
    render: () => `Review my uncommitted changes in this workspace.

Steps:
1. ${tool('git_changes')} to list changed files (fall back to \`git status\` if it is unavailable).
2. Read the diff with \`git diff\` for each changed file.
3. ${tool('validate_changes')} { run_tests: true } for new problems and affected tests.
4. For any changed function or class that other code uses, ${tool('analyze_change_impact')} to see callers and tests.
5. ${tool('session_report')} if the changes were made in this session, to see what the bridge already ran.

## Output
- **Summary**: what changed, in 2–4 sentences.
- **Problems**: new errors/warnings and failing tests, with file:line.
- **Risks**: callers or behaviour that may break, unnecessary changes, security concerns.
- **Suggestions**: concrete fixes, most important first.
${HONESTY}`,
  },
  {
    name: 'fix-diagnostics',
    title: 'Fix diagnostics',
    description: 'Fix the errors and warnings in a file (default: the active file), preferring language-server quick fixes.',
    args: [{ name: 'path', description: 'File to fix (default: the active editor file).' }],
    render: (a) => `Fix the problems in ${a.path ? `\`${a.path}\`` : 'the file I have open (find it with ' + tool('get_editor_context') + ')'}.

Steps:
1. ${tool('get_diagnostics')} { paths: [the file] } to list errors and warnings.
2. For each problem, ${tool('get_code_actions')} at its line; apply a fitting quick fix with ${tool('apply_code_action')} (dry_run first if it touches other files).
3. Hand-edit only what no quick fix covers.
4. ${tool('validate_changes')} { paths: [the file] } to confirm nothing new broke.

## Output
A list of the problems with what fixed each (quick fix or edit), then the validation verdict and anything left unfixed with the reason.
${HONESTY}`,
  },
  {
    name: 'debug-error',
    title: 'Debug an error',
    description: 'Find the cause of a crash, exception or wrong value with the VS Code debugger instead of print statements.',
    args: [{ name: 'description', description: 'What goes wrong, e.g. an error message or the wrong output.' }],
    render: (a) => `Find the cause of this problem: ${a.description ?? '(ask me what goes wrong if it is not clear from the context)'}.

Steps:
1. ${tool('understand_current_context')} and ${tool('get_diagnostics')} to rule out compile errors.
2. ${tool('debug_status')} to see existing sessions and breakpoints.
3. ${tool('debug_set_breakpoints')} at the suspicious line (with a condition if the bug needs a specific case), then ${tool('debug_start')} (a launch.json config or the program; it stops on uncaught exceptions by default).
4. ${tool('debug_get_variables')} / ${tool('debug_evaluate')} to read state; ${tool('debug_step')} to move. Do not add print/log statements to gather evidence.
5. ${tool('debug_stop')} when done.

## Output
- **Cause**: the line and the state that proves it.
- **Fix**: the change you propose (apply it only if I asked you to fix it).
- **Check**: how you verified, or how to verify.
${HONESTY}`,
  },
  {
    name: 'validate-changes',
    title: 'Validate changes before finishing',
    description: 'Check the changes made so far: new problems, affected tests, and optionally a build task.',
    args: [{ name: 'task', description: 'Optional VS Code task to run as well, e.g. "build".' }],
    render: (a) => `Validate the changes made so far before we call this done.

Steps:
1. ${tool('validate_changes')} { run_tests: true${a.task ? `, task: "${a.task}"` : ''} }.${a.task ? '' : ` If a build task exists (see ${tool('list_tasks')}), consider passing it as task.`}
2. If it reports new errors, fix them and run it again. If tests fail, investigate with ${tool('run_tests')} { names } and the debugger.
3. ${tool('session_report')} for what was run in this session.

## Output
The verdict line, the new problems and failing tests (file:line), what you fixed, and what remains.
${HONESTY}`,
  },
  {
    name: 'explain-selection',
    title: 'Explain the selected code',
    description: 'Explain the code selected in the editor, using types, definitions and callers from the language server.',
    args: [],
    render: () => `Explain the code I have selected in VS Code.

Steps:
1. ${tool('understand_current_context')} for the selection, the enclosing symbol and problems.
2. ${tool('get_type_info')} and ${tool('go_to_definition')} for the identifiers that matter.
3. ${tool('get_call_hierarchy')} (incoming) to see who calls it.

## Output
- **What it does**, in plain words.
- **How**: the important steps, with the types involved.
- **Used by**: callers that matter.
- **Watch out for**: edge cases or problems you noticed.
${HONESTY}`,
  },
  {
    name: 'investigate-test-failures',
    title: 'Investigate failing tests',
    description: 'Run the failing tests, find why they fail (with the debugger when needed) and propose fixes.',
    args: [{ name: 'names', description: 'Test names or substrings (comma-separated); default: run the affected or all tests.' }],
    render: (a) => `Investigate why ${a.names ? `these tests fail: ${a.names}` : 'the tests fail'}.

Steps:
1. ${tool('run_tests')} ${a.names ? `{ names: [${a.names.split(',').map((n) => JSON.stringify(n.trim())).join(', ')}] }` : '{ changed_only: true } (or with no arguments for all tests)'} to reproduce; note each failure's file:line and message.
2. Read the test and the code under test (${tool('get_outline')} first, then only the needed lines).
3. If the message does not explain it, set a breakpoint in the code under test with ${tool('debug_set_breakpoints')} and run ${tool('debug_start')}; inspect with ${tool('debug_get_variables')} / ${tool('debug_evaluate')}.
4. After a fix, ${tool('run_tests')} { names } again, then ${tool('validate_changes')}.

## Output
Per failing test: cause (with evidence), fix (applied or proposed), result after the fix.
${HONESTY}`,
  },
];
