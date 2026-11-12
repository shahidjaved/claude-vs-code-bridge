// Pure helpers for the debugger tools: launch-config generation, DAP shapes and formatting.
// No vscode imports, so everything here is unit-tested directly.
import * as path from 'node:path';

export const VALUE_MAX = 200;
export const FRAMES_SHOWN = 10;

// ---------- minimal Debug Adapter Protocol shapes ----------

export interface DapMessage {
  type?: string;
  event?: string;
  command?: string;
  success?: boolean;
  message?: string;
  body?: unknown;
}

export interface StoppedBody {
  reason?: string;
  description?: string;
  threadId?: number;
  text?: string;
  allThreadsStopped?: boolean;
}

export interface DapSource {
  path?: string;
  name?: string;
}

export interface DapStackFrame {
  id: number;
  name: string;
  source?: DapSource;
  line: number;
  column: number;
}

export interface DapScope {
  name: string;
  variablesReference: number;
  expensive?: boolean;
}

export interface DapVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
}

export interface DapBreakpoint {
  verified?: boolean;
  line?: number;
  message?: string;
}

// ---------- launch configurations ----------

export type LaunchKind = 'python' | 'node' | 'csharp';

/** A launch configuration as passed to vscode.debug.startDebugging. */
export interface LaunchConfig {
  type: string;
  request: 'launch';
  name: string;
  [key: string]: unknown;
}

export function launchKindFor(file: string): LaunchKind | undefined {
  if (/\.py$/i.test(file)) return 'python';
  if (/\.(js|mjs|cjs|ts|mts|cts)$/i.test(file)) return 'node';
  if (/\.(cs|csproj|dll)$/i.test(file)) return 'csharp';
  return undefined;
}

export interface LaunchOptions {
  /** Absolute path of the script, or of the built .dll for C#. */
  program: string;
  args: string[];
  cwd: string;
  stopOnEntry: boolean;
  /** Extra Node runtime args, e.g. ['--import', 'tsx'] for TypeScript. */
  nodeRuntimeArgs?: string[];
}

/** Marker so the bridge can recognise sessions it started (and their child sessions). */
export const BRIDGE_MARKER = '__claudeBridge';

export function buildLaunchConfig(kind: LaunchKind, o: LaunchOptions): LaunchConfig {
  const name = `Claude: ${path.basename(o.program)}`;
  switch (kind) {
    case 'python':
      return {
        type: 'debugpy',
        request: 'launch',
        name,
        program: o.program,
        args: o.args,
        cwd: o.cwd,
        console: 'internalConsole',
        justMyCode: true,
        stopOnEntry: o.stopOnEntry,
        [BRIDGE_MARKER]: true,
      };
    case 'node':
      return {
        type: 'node',
        request: 'launch',
        name,
        program: o.program,
        args: o.args,
        cwd: o.cwd,
        console: 'internalConsole',
        outputCapture: 'std',
        skipFiles: ['<node_internals>/**'],
        stopOnEntry: o.stopOnEntry,
        ...(o.nodeRuntimeArgs?.length ? { runtimeArgs: o.nodeRuntimeArgs } : {}),
        // Node's built-in type stripping runs .ts directly without source maps; js-debug must
        // then bind breakpoints to the file itself instead of waiting for a map.
        ...(/\.(ts|mts|cts)$/i.test(o.program) && !o.nodeRuntimeArgs?.length ? { sourceMaps: false } : {}),
        [BRIDGE_MARKER]: true,
      };
    case 'csharp':
      return {
        type: 'coreclr',
        request: 'launch',
        name,
        program: o.program,
        args: o.args,
        cwd: o.cwd,
        console: 'internalConsole',
        stopAtEntry: o.stopOnEntry,
        justMyCode: true,
        [BRIDGE_MARKER]: true,
      };
  }
}

/** Finds the output assembly in `dotnet build` output (`Project -> D:\…\bin\Debug\net10.0\App.dll`). */
export function dllFromBuildOutput(output: string): string | undefined {
  const lines = output.split(/\r?\n/).filter((l) => /\s->\s.+\.dll\s*$/i.test(l));
  const last = lines[lines.length - 1];
  return last ? last.slice(last.lastIndexOf('->') + 2).trim() : undefined;
}

// ---------- formatting ----------

export function truncate(s: string, max = VALUE_MAX): string {
  const one = s.replace(/\s*\r?\n\s*/g, ' ');
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

export function formatVariable(v: DapVariable, indent: string): string {
  const type = v.type ? `: ${v.type}` : '';
  // vsdbg (C#) appends the type to the name: "total [int]".
  const name = v.type && v.name.endsWith(` [${v.type}]`) ? v.name.slice(0, -(v.type.length + 3)) : v.name;
  return `${indent}${name}${type} = ${truncate(v.value)}`;
}

/** Shortens adapter-specific frame names, e.g. vsdbg's "App.dll!Ns.Type.Method(int a) Line 6". */
export function cleanFrameName(name: string): string {
  return name
    .replace(/^[\w.-]+\.(dll|exe)!/i, '')
    .replace(/\s+Line \d+$/, '')
    .replace(/<Main>\$\.__(\w+)\|\d+_\d+/, '$1');
}

/** Frames from the runtime itself (node internals, async continuation markers). */
export function isInternalFrame(f: DapStackFrame): boolean {
  const p = f.source?.path ?? f.source?.name ?? '';
  if (p.startsWith('<node_internals>') || p.startsWith('node:')) return true;
  return !p && f.line === 0;
}

/** Debugger chatter that is not program output. */
const OUTPUT_NOISE = [
  /^\S+\.(dll|exe) \(\d+\): Loaded '.*'\./, // vsdbg module loads
  /^Debugger (attached|listening on)/,
  /^Waiting for the debugger to disconnect/,
  /^For help, see: https:\/\/nodejs\.org\/en\/docs\/inspector/,
  /^\S*node(\.exe)? .*--experimental-network-inspection/, // js-debug's echoed launch command
];

export function isOutputNoise(line: string): boolean {
  return OUTPUT_NOISE.some((re) => re.test(line.trim()));
}

/** Scopes worth showing by default: locals/arguments/closures, not globals or module-level noise. */
export function isInterestingScope(s: DapScope): boolean {
  if (s.expensive) return false;
  return !/^(globals?|script|module|special variables|registers)$/i.test(s.name.trim());
}

/** Human-readable stop reason. */
export function describeStop(body: StoppedBody): string {
  const reason = body.reason ?? 'unknown';
  const extra = body.text || body.description;
  return extra && extra.toLowerCase() !== reason.toLowerCase() ? `${reason} (${truncate(extra, 300)})` : reason;
}
