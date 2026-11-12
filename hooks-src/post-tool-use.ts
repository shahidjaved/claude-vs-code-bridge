// PostToolUse hook for Edit|Write|MultiEdit: after an edit, asks the bridge for errors in the
// edited file and feeds them back to Claude as additional context. Silent when clean or down.
import { callBridge, findDiscovery, parseHookInput, projectDirOf, readStdin } from './bridge-client.ts';

const CHECKED_EXT = /\.(py|pyi|cs|ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

async function main(): Promise<void> {
  const input = parseHookInput(await readStdin());
  const ti = input.tool_input ?? {};
  const file = typeof ti.file_path === 'string' ? ti.file_path : '';
  if (!file || !CHECKED_EXT.test(file)) return;

  const info = findDiscovery(projectDirOf(input));
  if (!info) return;

  const result = await callBridge(info, 'getDiagnostics', { paths: [file], min_severity: 'error', wait_ms: 2500, limit: 20 }, 6000);
  if (result.isError || !result.counts || result.counts.errors === 0) return;

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: `VS Code reports errors in the file you just edited:\n${result.text}\nFix them (get_code_actions may offer quick fixes) before moving on.`,
      },
    }),
  );
}

main().then(
  () => process.exit(0),
  () => process.exit(0),
);
