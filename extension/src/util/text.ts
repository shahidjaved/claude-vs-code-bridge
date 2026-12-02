// Text helpers for terminal output and diagnostics comparisons. vscode-free; unit-tested.
import type { BaselineItem } from '../../../shared/protocol.ts';

// OSC sequences (ESC ] ... BEL or ESC \), CSI sequences (ESC [ ...), and other two-byte escapes.
const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '').replace(/\r\n/g, '\n').replace(/\r/g, '');
}

/** The last `max` lines (a trailing newline does not count as a line). */
export function tailLines(s: string, max: number): { text: string; omitted: number } {
  const lines = s.replace(/\n$/, '').split('\n');
  if (lines.length === 1 && lines[0] === '') return { text: '', omitted: 0 };
  const omitted = Math.max(0, lines.length - max);
  return { text: lines.slice(omitted).join('\n'), omitted };
}

/** Identity of a problem for comparisons; the line is left out so moved code is not "new". */
export function diagnosticKey(i: BaselineItem): string {
  return [i.severity, i.source ?? '', i.code ?? '', i.message].join('\u0000');
}

/** Problems present only after (added) or only before (removed), per file; duplicates are counted. */
export function diffDiagnostics(before: Map<string, BaselineItem[]>, after: Map<string, BaselineItem[]>): { added: [string, BaselineItem][]; removed: [string, BaselineItem][] } {
  const added: [string, BaselineItem][] = [];
  const removed: [string, BaselineItem][] = [];
  const files = new Set([...before.keys(), ...after.keys()]);
  for (const f of files) {
    const remaining = new Map<string, number>();
    for (const i of before.get(f) ?? []) remaining.set(diagnosticKey(i), (remaining.get(diagnosticKey(i)) ?? 0) + 1);
    for (const i of after.get(f) ?? []) {
      const k = diagnosticKey(i);
      const n = remaining.get(k) ?? 0;
      if (n > 0) remaining.set(k, n - 1);
      else added.push([f, i]);
    }
    for (const i of before.get(f) ?? []) {
      const k = diagnosticKey(i);
      const n = remaining.get(k) ?? 0;
      if (n > 0) {
        remaining.set(k, n - 1);
        removed.push([f, i]);
      }
    }
  }
  return { added, removed };
}

export function awaitWithTimeout<T>(p: PromiseLike<T>, ms: number): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve, reject) => {
    const t = setTimeout(() => resolve(undefined), ms);
    Promise.resolve(p).then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
