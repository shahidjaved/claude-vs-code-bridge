// Each file's diagnostics as they were just before its first change in this window, so
// validate_changes can tell new problems from ones that were already there. vscode-free.
import * as path from 'node:path';
import type { BaselineItem } from '../../../shared/protocol.ts';

function key(absPath: string): string {
  const p = path.resolve(absPath);
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

export class DiagnosticBaselines {
  private readonly map = new Map<string, BaselineItem[]>();

  captureIfAbsent(absPath: string, items: BaselineItem[]): void {
    const k = key(absPath);
    if (!this.map.has(k)) this.map.set(k, items);
  }

  has(absPath: string): boolean {
    return this.map.has(key(absPath));
  }

  get(absPath: string): BaselineItem[] | undefined {
    return this.map.get(key(absPath));
  }

  reset(absPath: string, items: BaselineItem[]): void {
    this.map.set(key(absPath), items);
  }
}
