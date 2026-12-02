// SessionStart / SubagentStart hook: puts the bridge routing guide into Claude's context while
// the bridge is running for this folder. Silent when the bridge is not running.
import { emitContext, findDiscovery, parseHookInput, projectDirOf, readStdin } from './bridge-client.ts';
import { ROUTING_GUIDE, SKIP_SUBAGENTS, SUBAGENT_GUIDE } from './guidance.ts';

async function main(): Promise<void> {
  const input = parseHookInput(await readStdin());
  if (!findDiscovery(projectDirOf(input))) return;

  switch (input.hook_event_name) {
    case 'SessionStart':
      emitContext('SessionStart', ROUTING_GUIDE);
      return;
    case 'SubagentStart':
      if (input.agent_type && SKIP_SUBAGENTS.has(input.agent_type)) return;
      emitContext('SubagentStart', SUBAGENT_GUIDE);
      return;
  }
}

main().then(
  () => process.exit(0),
  () => process.exit(0),
);
