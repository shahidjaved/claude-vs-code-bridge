/** Zero-based position, the shape VS Code uses internally. */
export interface ZeroPos {
  line: number;
  character: number;
}

/** Converts 1-based user input to a 0-based position, clamped to the document. */
export function toZeroBased(line: number, column: number | undefined, lineCount: number, lineText: (zeroLine: number) => string): ZeroPos {
  if (!Number.isFinite(line) || line < 1) throw new Error(`line must be >= 1 (got ${line}).`);
  if (line > lineCount) throw new Error(`line ${line} is past the end of the file (${lineCount} lines).`);
  const zl = Math.floor(line) - 1;
  const text = lineText(zl);
  if (column === undefined) {
    const firstNonBlank = text.search(/\S/);
    return { line: zl, character: firstNonBlank < 0 ? 0 : firstNonBlank };
  }
  if (!Number.isFinite(column) || column < 1) throw new Error(`column must be >= 1 (got ${column}).`);
  return { line: zl, character: Math.min(Math.floor(column) - 1, text.length) };
}

export function toOneBased(pos: ZeroPos): { line: number; column: number } {
  return { line: pos.line + 1, column: pos.character + 1 };
}

/** Finds the column (0-based) of `name` as a whole identifier on a line, or -1. */
export function findIdentifierOnLine(text: string, name: string): number {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
  const m = re.exec(text);
  return m ? m.index : -1;
}

/** Trims a source line into a one-line snippet. */
export function snippet(text: string, max = 120): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}
