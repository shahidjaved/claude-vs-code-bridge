/**
 * Text and pure decision logic for the "soft" hooks: context injected at session/subagent start,
 * per-prompt hints, and non-blocking hints on Grep/Read/Edit/Bash. No I/O, so it is unit-tested.
 */
export const TOOL_PREFIX = 'mcp__plugin_vscode-bridge_vscode__';

const T = (name: string): string => `${TOOL_PREFIX}${name}`;

export const SOURCE_EXT = /\.(py|pyi|cs|ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/** Injected at SessionStart / SubagentStart while the bridge is running. Keep well under 10k chars. */
export const ROUTING_GUIDE = `# VS Code bridge is running for this workspace

The user's VS Code is connected. Its language servers, tasks and editor are available as MCP tools named ${TOOL_PREFIX}<tool>. Use them first for code work in Python, C#, TypeScript and JavaScript; they are semantic, faster and far more compact than shell output. If a tool's schema isn't loaded yet, load it with ToolSearch "select:${T('<tool>')}".

| Need | Use | Instead of |
|---|---|---|
| Errors after a change | get_diagnostics { paths } | dotnet build, tsc --noEmit, eslint, pyright, mypy |
| Where is X defined | find_symbol { query } / go_to_definition | grep, rg, Grep tool |
| Who uses / calls X | find_references / get_call_hierarchy | grep -rn X |
| Understand a file | get_outline, then Read with offset/limit | cat / reading whole files |
| Rename | rename_symbol (dry_run first) | sed -i, find-and-replace |
| Fix an error | get_code_actions -> apply_code_action | hand-editing first |
| Run tests | run_tests { paths | names | changed_only } | dotnet test, pytest, vitest, jest, npm test |
| What is the user looking at ("this", "here", selection) | understand_current_context (or get_editor_context) | asking them to paste code |
| Show the user a place or a change | show_in_editor { path, line } / show_diff | describing where to look |
| What changed in the working tree | git_changes | git status + git diff --stat |
| Before changing a widely used symbol | analyze_change_impact | several grep/find_references calls |
| Check a change before finishing | validate_changes (new problems vs before + affected tests) | running build and tests by hand |
| Run a VS Code task / a command the user should see | run_task / run_in_terminal (may need approval in VS Code) | asking the user to run it |


## Subagents
When you delegate code work to a subagent, tell it these tools exist (the ${TOOL_PREFIX}* names above) and that it should use them instead of grep and builds.

Use the shell for building artifacts, running the app, git and package installs. Plain-text searches (strings, config keys, docs) are fine with Grep. If a bridge tool says the bridge is not running, fall back to the shell.`;

/** Shorter version for subagents (they don't get the main system prompt, so this is all they see). */
export const SUBAGENT_GUIDE = ROUTING_GUIDE.replace(/\n## Subagents\n[^\n]*\n/, '\n');

/** Subagent types that have no use for code tools. */
export const SKIP_SUBAGENTS = new Set(['claude-code-guide', 'statusline-setup', 'web-fetch']);

// ---------- symbol-likeness ----------

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const DECL_PREFIX = /^(class|interface|struct|record|enum|def|function|func|fn|type|async def|public|private|protected|internal|static|void|const|let|var)\s+/;

/**
 * A pattern "looks like a code symbol" when it is an identifier written the way code symbols are:
 * PascalCase, camelCase, snake_case, or dotted (Class.method). ALL_CAPS (env vars, constants) and
 * single lower-case words are usually plain text, so they get a hint rather than a block.
 */
export type SymbolKind = 'strong' | 'weak' | undefined;

export function symbolKind(raw: string | undefined): SymbolKind {
  if (!raw) return undefined;
  let p = raw.trim().replace(/\\b/g, '').replace(/^\\</, '').replace(/\\>$/, '').replace(/^\^/, '').replace(/\$$/, '').replace(/\\\./g, '.');
  p = p.replace(/\\?\(\s*$/, '').replace(/\\s[+*]?/g, ' ').replace(/<.*>$/, '');
  let decl = false;
  if (DECL_PREFIX.test(p)) {
    decl = true;
    while (DECL_PREFIX.test(p)) p = p.replace(DECL_PREFIX, '');
  }
  p = p.trim();
  if (!IDENT.test(p) || p.length < 3) return undefined;
  if (decl) return 'strong';
  if (p.includes('.')) return 'strong';
  if (/[a-z][A-Z]/.test(p)) return 'strong'; // camelCase / PascalCase with a hump
  if (/^[A-Z][a-z0-9]+$/.test(p) && p.length >= 4) return 'strong'; // PascalCase single word: Guard, Program
  if (/^_?[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(p)) return 'strong'; // snake_case: get_user
  return 'weak'; // ALL_CAPS, lower-case words
}

/** Splits a regex on top-level `|` (also grep's `\|`), ignoring groups and character classes. */
export function splitAlternatives(pattern: string): string[] {
  let p = pattern;
  if (/^\(.*\)$/.test(p) && !/\)\s*\(|\)\|\(/.test(p.slice(1, -1))) p = p.slice(1, -1);
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  let cls = false;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\' && p[i + 1] === '|') {
      if (depth === 0 && !cls) {
        out.push(cur);
        cur = '';
      } else cur += '\\|';
      i++;
      continue;
    }
    if (c === '\\') {
      cur += c + (p[i + 1] ?? '');
      i++;
      continue;
    }
    if (cls) {
      if (c === ']') cls = false;
      cur += c;
      continue;
    }
    if (c === '[') cls = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '|' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Classifies a whole search pattern: single strong symbol, a list of symbols, or text. */
export function classifyPattern(pattern: string | undefined): { kind: 'symbol' | 'symbols' | 'weak'; names: string[] } | undefined {
  if (!pattern) return undefined;
  const alts = splitAlternatives(pattern);
  if (!alts.length) return undefined;
  const kinds = alts.map(symbolKind);
  if (kinds.some((k) => k === undefined)) return undefined;
  if (alts.length === 1) return { kind: kinds[0] === 'strong' ? 'symbol' : 'weak', names: alts };
  return kinds.some((k) => k === 'strong') ? { kind: 'symbols', names: alts } : { kind: 'weak', names: alts };
}

// ---------- built-in Grep tool ----------

export interface GrepInput {
  pattern?: unknown;
  path?: unknown;
  glob?: unknown;
  type?: unknown;
}

const NON_CODE_TYPES = new Set(['md', 'markdown', 'json', 'yaml', 'yml', 'toml', 'xml', 'html', 'css', 'txt', 'sh', 'ps1', 'sql', 'csv', 'log']);

function targetsNonCode(input: GrepInput): boolean {
  const path = typeof input.path === 'string' ? input.path : '';
  const glob = typeof input.glob === 'string' ? input.glob : '';
  const type = typeof input.type === 'string' ? input.type.toLowerCase() : '';
  if (type) return NON_CODE_TYPES.has(type);
  if (glob) return !/\.(\{[^}]*)?(py|pyi|cs|ts|tsx|mts|cts|js|jsx|mjs|cjs)\b|\*\*?$|\*\.\*/i.test(glob);
  if (/\.[A-Za-z0-9]+$/.test(path) && !SOURCE_EXT.test(path)) return true; // a single non-code file
  if (/[\\/]\.claude[\\/]|[\\/](docs?|memory)([\\/]|$)/i.test(path)) return true;
  return false;
}

export type Advice = { action: 'deny' | 'hint'; text: string; key: string };

export function grepAdvice(input: GrepInput): Advice | undefined {
  const pattern = typeof input.pattern === 'string' ? input.pattern : undefined;
  const c = classifyPattern(pattern);
  if (!c || targetsNonCode(input)) return undefined;
  if (c.kind === 'symbol') {
    return {
      action: 'deny',
      key: 'grep-deny',
      text: `VS Code bridge is running: "${c.names[0]}" looks like a code symbol, so use ${T('find_symbol')} (where it is defined) or ${T('find_references')} (where it is used) instead of a text search. They are semantic and skip comments and strings. If you really need a plain-text search (string literals, config keys), run exactly the same Grep again: a repeat is allowed.`,
    };
  }
  if (c.kind === 'symbols') {
    return {
      action: 'hint',
      key: 'grep-symbols',
      text: `Tip: ${c.names.slice(0, 5).map((n) => `"${n}"`).join(', ')} look like code symbols. ${T('find_symbol')} / ${T('find_references')} (one call per name) give exact definitions and usages without matches in comments or strings.`,
    };
  }
  return undefined;
}

// ---------- built-in Read tool ----------

export interface ReadInput {
  file_path?: unknown;
  offset?: unknown;
  limit?: unknown;
}

export function readAdvice(input: ReadInput): Advice | undefined {
  const file = typeof input.file_path === 'string' ? input.file_path : '';
  if (!SOURCE_EXT.test(file) || input.offset !== undefined || input.limit !== undefined) return undefined;
  return {
    action: 'hint',
    key: 'read-whole',
    text: `Tip: for large source files, ${T('get_outline')} lists classes and methods with line ranges; then Read only the range you need (offset/limit). ${T('find_symbol')} jumps straight to a definition.`,
  };
}

// ---------- shell reads of whole source files ----------

/** `cat a.cs`, `type a.cs`, `Get-Content a.cs` without a line range. */
export function shellReadAdvice(tokensPerSegment: string[][]): Advice | undefined {
  for (const tokens of tokensPerSegment) {
    if (!tokens.length || tokens.some((t) => t.startsWith('>') || t === '<<' || t.startsWith('<<'))) continue;
    const head = (tokens[0].split(/[\\/]/).pop() ?? '').toLowerCase();
    if (!['cat', 'type', 'get-content', 'gc', 'bat'].includes(head)) continue;
    if (tokens.some((t) => /^-(totalcount|tail|head|first|last)$/i.test(t))) continue;
    const files = tokens.slice(1).filter((t) => !t.startsWith('-') && SOURCE_EXT.test(t));
    if (files.length) {
      return {
        action: 'hint',
        key: 'read-whole',
        text: `Tip: instead of dumping whole source files, ${T('get_outline')} lists classes and methods with line ranges; then Read only the range you need. ${T('find_symbol')} / ${T('find_references')} answer "where is X" directly.`,
      };
    }
  }
  return undefined;
}

// ---------- runtime failures in shell output ----------

const FAILURE_PATTERNS: [RegExp, string][] = [
  [/Traceback \(most recent call last\)/, 'a Python traceback'],
  [/Unhandled exception\.|^\s+at [\w.<>`+]+\(.*\) in .+:line \d+/m, 'a .NET exception'],
  [/^\s+at .+\(.+:\d+:\d+\)\s*$/m, 'a JavaScript stack trace'],
  [/^(Failed!\s+-\s+Failed:\s+[1-9]|FAILED |\s*[✗×✕] )|AssertionError|Assert\.\w+\(\) Failure|Expected:.*\n\s*(Actual|Received):/m, 'test failures'],
];

/** Collects all string leaves of a tool response (stdout, stderr, error, nested content blocks). */
export function flattenStrings(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6) return out;
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) flattenStrings(x, out, depth + 1);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) flattenStrings(x, out, depth + 1);
  return out;
}

export function failureAdvice(output: string): Advice | undefined {
  const hit = FAILURE_PATTERNS.find(([re]) => re.test(output));
  if (!hit) return undefined;
  return {
    action: 'hint',
    key: 'runtime-failure',
    text: `The output shows ${hit[1]}. Rerun just the failing tests with ${T('run_tests')} (names: [...]) to get only the failures with file:line, and check compile errors with ${T('get_diagnostics')}.`,
  };
}
