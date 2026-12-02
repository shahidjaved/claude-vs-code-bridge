// Before/after comparison of one file's diagnostics, and the validate_changes verdict. Pure.
import type { BaselineItem } from '../../../shared/protocol.ts';
import { diagnosticKey } from '../util/text.ts';

export type Comparison = { kind: 'compared'; added: BaselineItem[]; fixed: BaselineItem[]; still: BaselineItem[] } | { kind: 'no-baseline'; present: BaselineItem[] };

export function compareDiagnostics(current: BaselineItem[], baseline: BaselineItem[] | undefined): Comparison {
  if (!baseline) return { kind: 'no-baseline', present: current };
  const remaining = new Map<string, BaselineItem[]>();
  for (const b of baseline) {
    const k = diagnosticKey(b);
    remaining.set(k, [...(remaining.get(k) ?? []), b]);
  }
  const added: BaselineItem[] = [];
  const still: BaselineItem[] = [];
  for (const c of current) {
    const pool = remaining.get(diagnosticKey(c));
    if (pool?.length) {
      pool.shift();
      still.push(c);
    } else added.push(c);
  }
  return { kind: 'compared', added, fixed: [...remaining.values()].flat(), still };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * `testFailures` undefined = tests were not run; `taskExit` undefined = no task, null = still
 * running or unknown. Passing never claims more than these checks showed.
 */
export function validationVerdict(o: { newErrors: number; testFailures?: number; taskExit?: number | null; unbaselinedErrors?: number }): string {
  const reasons: string[] = [];
  if (o.newErrors > 0) reasons.push(plural(o.newErrors, 'new error'));
  if (o.testFailures !== undefined && o.testFailures > 0) reasons.push(plural(o.testFailures, 'failing test'));
  if (o.taskExit === null) reasons.push('task still running or exit code unknown');
  else if (o.taskExit !== undefined && o.taskExit !== 0) reasons.push(`task exited with ${o.taskExit}`);
  if (reasons.length) return `Validation: FAIL (${reasons.join(', ')})`;
  const ran = [o.testFailures !== undefined ? 'tests' : undefined, o.taskExit !== undefined ? 'task' : undefined].filter(Boolean);
  const unknown = o.unbaselinedErrors ? `; ${plural(o.unbaselinedErrors, 'error')} in files without a baseline, check them` : '';
  return `Validation: PASS (no new errors${ran.length ? `; ${ran.join(' and ')} passed` : ''}${unknown})`;
}
