import type { ZeroPos } from './positions.ts';

/** Minimal document-symbol tree, independent of the vscode module so it can be unit-tested. */
export interface SymbolNode {
  name: string;
  kind: string;
  selectionStart: ZeroPos;
  rangeStart: ZeroPos;
  rangeEnd: ZeroPos;
  children: SymbolNode[];
}

export interface FlatSymbol {
  /** Dotted path such as `UserService.get_user`. */
  qualifiedName: string;
  name: string;
  kind: string;
  node: SymbolNode;
}

/** Strips parameter lists, generics and decorations that some servers include in names,
 *  e.g. C# `Add(int, int)` or `List<T>`, TS `constructor`, Python `get_user`. */
export function cleanSymbolName(name: string): string {
  let n = name.trim();
  const paren = n.indexOf('(');
  if (paren > 0) n = n.slice(0, paren);
  const angle = n.indexOf('<');
  if (angle > 0) n = n.slice(0, angle);
  return n.trim();
}

/** Normalizes workspace-symbol container names, e.g. Roslyn's `in Calculator (project Fixture)` → `Calculator`. */
export function cleanContainerName(container: string | undefined): string {
  return (container ?? '')
    .trim()
    .replace(/^in\s+/, '')
    .replace(/\s*\((project|file)\s[^)]*\)$/, '')
    .replace(/::/g, '.');
}

export function flattenSymbols(nodes: SymbolNode[], prefix = ''): FlatSymbol[] {
  const out: FlatSymbol[] = [];
  for (const node of nodes) {
    const name = cleanSymbolName(node.name);
    const qualifiedName = prefix ? `${prefix}.${name}` : name;
    out.push({ qualifiedName, name, kind: node.kind, node });
    out.push(...flattenSymbols(node.children, qualifiedName));
  }
  return out;
}

export type SymbolMatch =
  | { status: 'found'; symbol: FlatSymbol }
  | { status: 'ambiguous'; candidates: FlatSymbol[] }
  | { status: 'not_found'; suggestions: FlatSymbol[] };

/**
 * Resolves a (possibly qualified) symbol name against a document-symbol tree.
 * Priority: exact qualified name, then suffix match on dotted segments, then plain name.
 * `::` and `#` are accepted as separators too.
 */
export function resolveSymbol(nodes: SymbolNode[], query: string): SymbolMatch {
  const q = query.trim().replace(/::|#/g, '.').replace(/\(\)$/, '');
  const flat = flattenSymbols(nodes);
  const ql = q.toLowerCase();

  const pick = (list: FlatSymbol[]): SymbolMatch | undefined => {
    if (list.length === 1) return { status: 'found', symbol: list[0] };
    if (list.length > 1) {
      // Prefer the outermost declaration when a name repeats in nested scopes (e.g. overloads).
      const uniqueQualified = new Set(list.map((s) => s.qualifiedName));
      if (uniqueQualified.size === 1) return { status: 'found', symbol: list[0] };
      return { status: 'ambiguous', candidates: list };
    }
    return undefined;
  };

  const exact = flat.filter((s) => s.qualifiedName === q);
  const byExact = pick(exact);
  if (byExact) return byExact;

  const suffix = flat.filter((s) => s.qualifiedName.endsWith('.' + q));
  const bySuffix = pick(suffix);
  if (bySuffix) return bySuffix;

  const insensitive = flat.filter((s) => s.qualifiedName.toLowerCase() === ql || s.qualifiedName.toLowerCase().endsWith('.' + ql));
  const byInsensitive = pick(insensitive);
  if (byInsensitive) return byInsensitive;

  const last = (q.split('.').pop() ?? q).toLowerCase();
  const suggestions = flat.filter((s) => s.name.toLowerCase().includes(last)).slice(0, 10);
  return { status: 'not_found', suggestions };
}
