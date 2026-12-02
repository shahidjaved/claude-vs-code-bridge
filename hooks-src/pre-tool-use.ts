// PreToolUse hook for Bash|PowerShell|Grep|Read|Edit|MultiEdit.
// - Blocks type-check, test-runner, symbol-search and in-place-rename commands that a VS Code
//   bridge tool answers better (only while the bridge answers).
// - Adds non-blocking hints (no permission decision, so nothing is auto-approved) for multi-symbol
//   searches, whole-file reads of source files, and edits that add print-debugging.
import { emitContext, emitDeny, findDiscovery, isBridgeResponsive, parseHookInput, projectDirOf, readStdin, SessionState } from './bridge-client.ts';
import { commandTokens, matchCommand } from './commandMatcher.ts';
import { editAdvice, grepAdvice, readAdvice, shellReadAdvice, type Advice, type GrepInput } from './guidance.ts';

const HINT_LIMITS: Record<string, number> = { 'grep-symbols': 5, 'build-diag': 2,'read-whole': 3, 'print-debug': 3 };
const PING_MS = 1500;

async function main(): Promise<void> {
  const input = parseHookInput(await readStdin());
  const dir = projectDirOf(input);
  const ti = input.tool_input ?? {};
  const toolName = input.tool_name ?? '';

  let advice: Advice | undefined;
  if (toolName === 'Bash' || toolName === 'PowerShell') {
    const command = typeof ti.command === 'string' ? ti.command : '';
    const r = matchCommand(command);
    if (r && !r.hint) {
      // Fail open: never block Claude when the bridge is down or unresponsive.
      if (await isBridgeResponsive(dir, PING_MS)) emitDeny(r.reason);
      return;
    }
    const hintKey = r?.tool.endsWith('get_diagnostics') ? 'build-diag' : 'grep-symbols';
    advice = r ? { action: 'hint', key: hintKey, text: r.reason } : shellReadAdvice(commandTokens(command));
  } else if (toolName === 'Grep') {
    advice = grepAdvice(ti as GrepInput);
    if (advice?.action === 'deny') {
      const state = new SessionState(input.session_id);
      const sig = `grep-denied:${JSON.stringify([ti.pattern, ti.path, ti.glob, ti.type])}`;
      if (state.count(sig) > 0) return; // a repeat of a denied search is a deliberate text search
      if (!(await isBridgeResponsive(dir, PING_MS))) return;
      state.bump(sig);
      emitDeny(advice.text);
      return;
    }
  } else if (toolName === 'Read') {
    advice = readAdvice(ti);
  } else if (toolName === 'Edit' || toolName === 'MultiEdit') {
    advice = editAdvice(ti);
  }

  if (!advice || !findDiscovery(dir)) return;
  if (!new SessionState(input.session_id).take(advice.key, HINT_LIMITS[advice.key] ?? 3)) return;
  emitContext('PreToolUse', advice.text);
}

main().then(
  () => process.exit(0),
  () => process.exit(0),
);
