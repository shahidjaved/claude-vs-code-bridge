// Picks test files affected by a set of changed files, using a simple import graph.
// Pure: file access is injected, so it is unit-tested directly.
import * as path from 'node:path';

export interface ImpactFs {
  /** Returns file contents, or undefined if the file does not exist. */
  read(absPath: string): string | undefined;
  exists(absPath: string): boolean;
}

const JS_EXT = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const MAX_DEPTH = 6;

/** Import specifiers found in a source file. */
export function importsOf(file: string, text: string): string[] {
  const out: string[] = [];
  if (file.endsWith('.py') || file.endsWith('.pyi')) {
    for (const m of text.matchAll(/^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+([\w*, \t()]+)/gm)) {
      out.push(m[1]);
      // `from pkg import mod` may import a submodule.
      if (!m[1].endsWith('.') || /^\.+$/.test(m[1])) {
        for (const name of m[2].replace(/[()]/g, '').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
          if (name !== '*') out.push(m[1].endsWith('.') ? `${m[1]}${name}` : `${m[1]}.${name}`);
        }
      }
    }
    for (const m of text.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)$/gm)) {
      for (const name of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) out.push(name);
    }
    return out;
  }
  for (const m of text.matchAll(/(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    out.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  }
  return out;
}

/** Resolves an import specifier from `fromFile` to a workspace file, or undefined (package/stdlib). */
export function resolveImport(fromFile: string, spec: string, root: string, fs: ImpactFs): string | undefined {
  if (fromFile.endsWith('.py') || fromFile.endsWith('.pyi')) {
    const leading = /^\.*/.exec(spec)?.[0].length ?? 0;
    const rest = spec.slice(leading).split('.').filter(Boolean);
    const bases = leading > 0 ? [path.resolve(path.dirname(fromFile), ...Array(leading - 1).fill('..'))] : [path.dirname(fromFile), root, path.join(root, 'src')];
    for (const base of bases) {
      const p = path.join(base, ...rest);
      for (const cand of [`${p}.py`, path.join(p, '__init__.py')]) if (fs.exists(cand)) return cand;
    }
    return undefined;
  }
  if (!spec.startsWith('.') && !spec.startsWith('/')) return undefined;
  const p = path.resolve(path.dirname(fromFile), spec);
  const stripped = p.replace(/\.(js|jsx|mjs|cjs)$/, '');
  const cands = [p, ...JS_EXT.map((e) => stripped + e), ...JS_EXT.map((e) => path.join(p, 'index' + e))];
  return cands.find((c) => fs.exists(c));
}

/** Normalizes paths for comparison (case-insensitive on Windows). */
function key(p: string): string {
  const n = path.resolve(p);
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

/**
 * Returns the test files that are changed themselves or (transitively) import a changed file.
 * All paths are absolute.
 */
export function affectedTests(testFiles: string[], changed: string[], root: string, fs: ImpactFs): string[] {
  const changedSet = new Set(changed.map(key));
  const depsCache = new Map<string, string[]>();
  const deps = (file: string): string[] => {
    const k = key(file);
    let d = depsCache.get(k);
    if (!d) {
      const text = fs.read(file) ?? '';
      d = importsOf(file, text)
        .map((s) => resolveImport(file, s, root, fs))
        .filter((x): x is string => !!x);
      depsCache.set(k, d);
    }
    return d;
  };
  return testFiles.filter((t) => {
    if (changedSet.has(key(t))) return true;
    const seen = new Set<string>([key(t)]);
    let frontier = [t];
    for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
      const next: string[] = [];
      for (const f of frontier) {
        for (const d of deps(f)) {
          const k = key(d);
          if (changedSet.has(k)) return true;
          if (!seen.has(k)) {
            seen.add(k);
            next.push(d);
          }
        }
      }
      frontier = next;
    }
    return false;
  });
}
