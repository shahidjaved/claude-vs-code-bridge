/**
 * Decides whether a shell command should be redirected to a VS Code bridge tool.
 * Pure function, no I/O, so it is unit-tested directly.
 */

import { classifyPattern, TOOL_PREFIX } from './guidance.ts';

export { TOOL_PREFIX };

export interface Redirect {
  tool: string;
  reason: string;
  /** true: don't block, just add `reason` as context for Claude. */
  hint?: boolean;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const ALLOW_MARKER = '# bridge:allow';
const SOURCE_EXT = /\.(py|pyi|cs|ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/** Splits a command line into segments at pipes, `;`, `&&`, `||` and newlines (outside quotes). */
export function splitSegments(cmd: string): string[] {
  const segments: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    if (c === '\n' || c === ';' || c === '|' || (c === '&' && cmd[i + 1] === '&')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      if ((c === '|' && cmd[i + 1] === '|') || c === '&') i++;
      continue;
    }
    cur += c;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

/** Tokenizes one segment, honouring single and double quotes. */
export function tokenize(segment: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (const c of segment) {
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (has || cur) tokens.push(cur);
      cur = '';
      has = false;
      continue;
    }
    cur += c;
    has = true;
  }
  if (has || cur) tokens.push(cur);
  return tokens;
}

/** Strips runners such as npx/pnpm/yarn/uv/poetry/python -m so the real tool is first. */
function unwrapRunner(tokens: string[]): string[] {
  let t = tokens.filter((x) => !/^[A-Z_][A-Z0-9_]*=/.test(x)); // leading env assignments
  for (let changed = true; changed && t.length; ) {
    changed = false;
    const head = basename(t[0]);
    if (['npx', 'bunx', 'pnpx'].includes(head)) {
      t = t.slice(1).filter((x, i) => !(i === 0 && x.startsWith('-')));
      changed = true;
    } else if ((head === 'pnpm' || head === 'yarn' || head === 'bun') && t[1] === 'exec') {
      t = t.slice(2);
      changed = true;
    } else if ((head === 'pnpm' || head === 'yarn') && t[1] && !t[1].startsWith('-') && !['run', 'install', 'add', 'remove', 'test', 'build'].includes(t[1])) {
      t = t.slice(1);
      changed = true;
    } else if ((head === 'uv' || head === 'poetry' || head === 'pipenv' || head === 'hatch') && t[1] === 'run') {
      t = t.slice(2);
      changed = true;
    } else if (/^python(\d(\.\d+)?)?(\.exe)?$|^py$/.test(head) && t[1] === '-m') {
      t = t.slice(2);
      changed = true;
    }
  }
  return t;
}

function basename(token: string): string {
  return (token.split(/[\\/]/).pop() ?? token).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

function has(tokens: string[], ...flags: string[]): boolean {
  return tokens.some((t) => flags.some((f) => t === f || t.startsWith(f + '=') || t.startsWith(f + ':')));
}

function diag(tool: string, what: string): Redirect {
  return {
    tool: `${TOOL_PREFIX}get_diagnostics`,
    reason: `VS Code bridge is running: use the MCP tool ${TOOL_PREFIX}get_diagnostics instead of ${what}. It returns language-server errors (${tool}) instantly without a build. If you really need this command (e.g. to produce output), append "${ALLOW_MARKER}".`,
  };
}

function checkTypecheck(tokens: string[]): Redirect | undefined {
  const t = unwrapRunner(tokens);
  if (!t.length) return undefined;
  const head = basename(t[0]);
  const args = t.slice(1);
  if ((head === 'tsc' || head === 'vue-tsc') && has(args, '--noEmit')) return diag('TypeScript', `${head} --noEmit`);
  if (head === 'eslint' && !has(args, '--fix', '--fix-dry-run', '--init', '--version', '-v', '--help', '-h')) return diag('ESLint', 'eslint');
  if ((head === 'pyright' || head === 'basedpyright') && !has(args, '--version', '--help', '--createstub', '--verifytypes', '--outputjson')) return diag('Pylance/Pyright', head);
  if (head === 'mypy' && !has(args, '--version', '--help', '--install-types')) return diag('Pylance', 'mypy');
  if (head === 'ruff' && args[0] === 'check' && !has(args, '--fix', '--unsafe-fixes', '--watch', '--statistics', '--output-format')) return diag('Ruff/Pylance', 'ruff check');
  if (head === 'dotnet' && args[0] === 'build') {
    const producesOutput = has(args, '-c', '--configuration', '-o', '--output', '-r', '--runtime', '-p', '/p', '--property', '-t', '/t', '--target', '-f', '--framework', '--self-contained', '--no-restore');
    // Hint only: C# Dev Kit analyses open files by default, so get_diagnostics can miss errors
    // in unopened files, and it never reports MSBuild/restore/generator failures.
    if (!producesOutput) {
      return {
        tool: `${TOOL_PREFIX}get_diagnostics`,
        hint: true,
        reason: `Tip: for a quick error check, ${TOOL_PREFIX}get_diagnostics returns C# language-server errors instantly without a build. It may only cover open files, so keep using dotnet build for a full-solution check.`,
      };
    }
  }
  return undefined;
}

function testRedirect(what: string): Redirect {
  return {
    tool: `${TOOL_PREFIX}run_tests`,
    reason: `VS Code bridge is running: use ${TOOL_PREFIX}run_tests instead of ${what}. It returns pass/fail counts and only the failures (file:line, message, short stack); filter with paths, names or changed_only. Use ${TOOL_PREFIX}list_tests to discover tests. If you need the raw runner (e.g. coverage or watch mode), append "${ALLOW_MARKER}".`,
  };
}

/** Test runner invocations that run_tests covers. Coverage, watch and listing flags are left alone. */
function checkTests(tokens: string[]): Redirect | undefined {
  // Package-manager test scripts.
  if (tokens.length) {
    const pm = basename(tokens[0]);
    if (['npm', 'yarn', 'pnpm', 'bun'].includes(pm)) {
      const rest = tokens.slice(1).filter((t) => !t.startsWith('-'));
      if ((rest[0] === 'test' || rest[0] === 't' || (rest[0] === 'run' && rest[1] === 'test')) && rest.length <= (rest[0] === 'run' ? 2 : 1)) {
        return testRedirect(`${pm} test`);
      }
    }
  }
  const t = unwrapRunner(tokens);
  if (!t.length) return undefined;
  const head = basename(t[0]);
  const args = t.slice(1);
  const skip = (...flags: string[]): boolean => has(args, ...flags);
  if (head === 'pytest' || head === 'py.test') {
    if (skip('--collect-only', '--co', '--cov', '--version', '--help', '-h', '--fixtures', '--markers', '--pdb', '--lf', '--ff')) return undefined;
    return testRedirect('pytest');
  }
  if (head === 'dotnet' && args[0] === 'test') {
    if (has(args, '--list-tests', '--collect', '--blame', '--diag', '-d', '--settings', '-s')) return undefined;
    return testRedirect('dotnet test');
  }
  if (head === 'vitest') {
    const sub = args[0];
    if (sub === 'list' || sub === 'bench' || sub === 'watch' || sub === 'dev' || skip('--coverage', '--watch', '-w', '--ui', '--inspect', '--inspect-brk')) return undefined;
    return testRedirect('vitest');
  }
  if (head === 'jest') {
    if (skip('--coverage', '--watch', '--watchAll', '--listTests', '--showConfig', '--init', '--clearCache')) return undefined;
    return testRedirect('jest');
  }
  if (head === 'node' && args.includes('--test') && !skip('--experimental-test-coverage', '--watch', '--inspect', '--inspect-brk')) {
    return testRedirect('node --test');
  }
  return undefined;
}

/** Options (per tool) that consume the following token as their value. */
const VALUE_FLAGS: Record<string, string[]> = {
  grep: ['-e', '-f', '-m', '-A', '-B', '-C', '--include', '--exclude', '--exclude-dir', '--max-count', '--context', '--regexp', '--file', '--color', '--colour', '-d', '-D', '--label'],
  rg: ['-e', '-f', '-g', '-t', '-T', '-m', '-A', '-B', '-C', '--glob', '--iglob', '--type', '--type-not', '--max-count', '--context', '--regexp', '--file', '-j', '--threads', '--max-depth', '-d', '-M', '--max-columns', '--color', '--colors', '-r', '--replace', '-E', '--encoding', '--sort', '--sortr', '--type-add', '--pre', '--engine'],
  gitgrep: ['-e', '-f', '-m', '-A', '-B', '-C', '--max-depth', '--context', '--threads', '--max-count'],
};

/** Finds the search pattern and path operands for grep-like tools. */
function patternAndPaths(args: string[], valueFlags: string[], explicit: string[]): { pattern?: string; paths: string[] } {
  let pattern: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (explicit.includes(a)) {
      pattern ??= args[i + 1];
      i++;
      continue;
    }
    if (a.startsWith('-')) {
      if (valueFlags.includes(a)) i++;
      continue;
    }
    positional.push(a);
  }
  if (pattern === undefined) pattern = positional.shift();
  return { pattern, paths: positional };
}

function isIdentifierPattern(p: string | undefined): boolean {
  if (!p) return false;
  const stripped = p.replace(/^\\b|\\b$/g, '').replace(/^\\</, '').replace(/\\>$/, '').replace(/^\^/, '').replace(/\\\./g, '.');
  return IDENT.test(stripped) && stripped.length >= 3;
}

/** Text files that are clearly not code: searching them is fine. */
function onlyNonCodeFiles(paths: string[]): boolean {
  return paths.length > 0 && paths.every((p) => /\.[A-Za-z0-9]+$/.test(p) && !SOURCE_EXT.test(p) && !/[*?]/.test(p));
}

function symbolRedirect(pattern: string, cmd: string): Redirect {
  return {
    tool: `${TOOL_PREFIX}find_symbol`,
    reason: `VS Code bridge is running: "${pattern}" looks like a code identifier, so use ${TOOL_PREFIX}find_symbol (definitions) or ${TOOL_PREFIX}find_references (usages) instead of ${cmd}. They are semantic and skip comments/strings. For plain-text searches append "${ALLOW_MARKER}".`,
  };
}

/** Deny for one code symbol, hint for a list of symbols, nothing for plain text. */
function searchRedirect(pattern: string | undefined, cmd: string): Redirect | undefined {
  const c = classifyPattern(pattern);
  if (!c) return undefined;
  if (c.kind === 'symbol') return symbolRedirect(c.names[0], cmd);
  if (c.kind === 'symbols') {
    return {
      tool: `${TOOL_PREFIX}find_symbol`,
      hint: true,
      reason: `Tip: ${c.names.slice(0, 5).map((n) => `"${n}"`).join(', ')} look like code symbols. ${TOOL_PREFIX}find_symbol / ${TOOL_PREFIX}find_references (one call per name) give exact definitions and usages without matches in comments or strings.`,
    };
  }
  return undefined;
}

function checkSearch(tokens: string[], segment: string, fullCommand: string): Redirect | undefined {
  if (!tokens.length) return undefined;
  const head = basename(tokens[0]);
  const args = tokens.slice(1);

  if (head === 'grep' || head === 'egrep' || head === 'fgrep') {
    const recursive = args.some((a) => /^-[A-Za-z]*[rR]/.test(a) && !a.startsWith('--')) || has(args, '--recursive', '--dereference-recursive');
    if (!recursive) return undefined;
    const { pattern, paths } = patternAndPaths(args, VALUE_FLAGS.grep, ['-e', '--regexp']);
    return onlyNonCodeFiles(paths) ? undefined : searchRedirect(pattern, 'grep -r');
  }
  if (head === 'rg' || head === 'ripgrep') {
    if (has(args, '--files', '--type-list', '--version', '--help')) return undefined;
    const { pattern, paths } = patternAndPaths(args, VALUE_FLAGS.rg, ['-e', '--regexp']);
    return onlyNonCodeFiles(paths) ? undefined : searchRedirect(pattern, 'rg');
  }
  if (head === 'git' && args[0] === 'grep') {
    const { pattern, paths } = patternAndPaths(args.slice(1), VALUE_FLAGS.gitgrep, ['-e']);
    return onlyNonCodeFiles(paths) ? undefined : searchRedirect(pattern, 'git grep');
  }
  if (head === 'findstr') {
    if (!args.some((a) => /^\/[a-z]*s/i.test(a))) return undefined;
    const positional = args.filter((a) => !a.startsWith('/'));
    const explicit = args.find((a) => /^\/c:/i.test(a));
    const pattern = explicit ? explicit.slice(3) : positional[0];
    return searchRedirect(pattern, 'findstr /s');
  }
  if (/select-string|^sls$/i.test(head) || /\bselect-string\b/i.test(segment)) {
    const recursive = /-recurse\b|\b(get-childitem|gci|ls|dir)\b[^|]*\s-r(ecurse)?\b/i.test(fullCommand);
    if (!recursive) return undefined;
    const idx = tokens.findIndex((t) => /^-pattern$/i.test(t));
    let pattern = idx >= 0 ? tokens[idx + 1] : undefined;
    if (pattern === undefined) {
      const ssIdx = tokens.findIndex((t) => /select-string|^sls$/i.test(t));
      pattern = tokens.slice(ssIdx + 1).find((t) => !t.startsWith('-'));
    }
    return searchRedirect(pattern, 'Select-String -Recurse');
  }
  return undefined;
}

function renameRedirect(from: string, how: string): Redirect {
  return {
    tool: `${TOOL_PREFIX}rename_symbol`,
    reason: `VS Code bridge is running: to rename "${from}" use ${TOOL_PREFIX}rename_symbol (semantic, updates every reference and saves; use dry_run first) instead of ${how}. For non-code text replacement append "${ALLOW_MARKER}".`,
  };
}

function checkInPlaceRename(tokens: string[], fullCommand: string): Redirect | undefined {
  if (!tokens.length) return undefined;
  const head = basename(tokens[0]);
  if (head === 'sed' || head === 'gsed') {
    const inPlace = tokens.some((t) => /^-[A-Za-z]*i/.test(t) || t.startsWith('--in-place'));
    if (!inPlace) return undefined;
    const script = tokens.find((t) => /^s(.).+\1.*\1[gIi0-9]*$/.test(t));
    if (!script) return undefined;
    const delim = script[1];
    const from = script.slice(2).split(delim)[0];
    if (isIdentifierPattern(from)) return renameRedirect(from.replace(/\\b|\\<|\\>/g, ''), 'sed -i');
    return undefined;
  }
  if (head === 'perl' && tokens.some((t) => /^-[a-z]*p[a-z]*i|^-[a-z]*i[a-z]*p/.test(t))) {
    const script = tokens.find((t) => /^s(.).+\1.*\1[gi]*$/.test(t));
    const from = script ? script.slice(2).split(script[1])[0] : undefined;
    if (isIdentifierPattern(from)) return renameRedirect((from as string).replace(/\\b/g, ''), 'perl -pi');
    return undefined;
  }
  if (/-replace\b/i.test(fullCommand) && /\b(set-content|out-file|sc)\b/i.test(fullCommand)) {
    const m = /-replace\s+(['"])(.*?)\1/i.exec(fullCommand);
    if (m && isIdentifierPattern(m[2])) return renameRedirect(m[2].replace(/\\b/g, ''), 'PowerShell -replace | Set-Content');
  }
  return undefined;
}

/** `xargs [-0 -n 1 …] cmd args` → `cmd args`. */
function stripXargs(tokens: string[]): string[] {
  if (!tokens.length || basename(tokens[0]) !== 'xargs') return tokens;
  let i = 1;
  while (i < tokens.length && tokens[i].startsWith('-')) i += /^-[nIPLsdE]$/.test(tokens[i]) ? 2 : 1;
  return tokens.slice(i);
}

/** Tokens of each command segment (xargs stripped), for callers that inspect commands themselves. */
export function commandTokens(command: string): string[][] {
  return splitSegments(command).map((seg) => stripXargs(tokenize(seg)));
}

/**
 * Returns a redirect if the command should be replaced by a bridge tool, otherwise undefined.
 * A blocking redirect in any segment wins over a hint.
 */
export function matchCommand(command: string): Redirect | undefined {
  if (!command || command.includes(ALLOW_MARKER)) return undefined;
  let hint: Redirect | undefined;
  for (const segment of splitSegments(command)) {
    const tokens = stripXargs(tokenize(segment));
    const r = checkTypecheck(tokens) ?? checkTests(tokens) ?? checkSearch(tokens, segment, command) ?? checkInPlaceRename(tokens, command);
    if (r && !r.hint) return r;
    hint ??= r;
  }
  return hint;
}
