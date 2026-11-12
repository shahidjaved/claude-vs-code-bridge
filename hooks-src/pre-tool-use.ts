// PreToolUse hook for Bash|PowerShell: redirects type-check, symbol-search and in-place rename
// commands to the VS Code bridge tools, but only while the bridge is actually running.
import { isBridgeResponsive, parseHookInput, projectDirOf, readStdin } from './bridge-client.ts';
import { matchCommand } from './commandMatcher.ts';

async function main(): Promise<void> {
  const input = parseHookInput(await readStdin());
  const command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  const redirect = matchCommand(command);
  if (!redirect) return; // allow: no output, exit 0

  // Fail open: never block Claude when the bridge is down or slow.
  if (!(await isBridgeResponsive(projectDirOf(input), 300))) return;

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: redirect.reason,
      },
    }),
  );
}

main().then(
  () => process.exit(0),
  () => process.exit(0),
);
