// PostToolUse / PostToolUseFailure hook.
// - Edit|Write|MultiEdit: asks the bridge for errors in the edited file and feeds them back.
// - Bash|PowerShell: when the output shows a stack trace or test failures, suggests rerunning just the failures.
// Silent when clean or when the bridge is down.
import { callBridge, emitContext, findDiscovery, parseHookInput, projectDirOf, readStdin, SessionState } from './bridge-client.ts';
import { failureAdvice, flattenStrings, SOURCE_EXT } from './guidance.ts';

async function main(): Promise<void> {
  const input = parseHookInput(await readStdin());
  const event = input.hook_event_name === 'PostToolUseFailure' ? 'PostToolUseFailure' : 'PostToolUse';
  const ti = input.tool_input ?? {};
  const info = findDiscovery(projectDirOf(input));
  if (!info) return;

  if (input.tool_name === 'Bash' || input.tool_name === 'PowerShell') {
    const output = flattenStrings([input.tool_response, input.error]).join('\n').slice(-200_000);
    const advice = failureAdvice(output);
    if (advice && new SessionState(input.session_id).take(advice.key, 5)) emitContext(event, advice.text);
    return;
  }

  if (event !== 'PostToolUse') return;
  const file = typeof ti.file_path === 'string' ? ti.file_path : '';
  if (!file || !SOURCE_EXT.test(file)) return;

  const result = await callBridge(info, 'getDiagnostics', { paths: [file], min_severity: 'error', wait_ms: 2500, limit: 20 }, 6000);
  if (result.isError || !result.counts || result.counts.errors === 0) return;

  emitContext(
    'PostToolUse',
    `VS Code reports errors in the file you just edited:\n${result.text}\nFix them (get_code_actions may offer quick fixes) before moving on.`,
  );
}

main().then(
  () => process.exit(0),
  () => process.exit(0),
);
