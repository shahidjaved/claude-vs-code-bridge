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

// ---------- exception breakpoints ----------

export type ExceptionMode = 'uncaught' | 'all' | 'none' | 'default';

export interface ExceptionFilter {
  filter: string;
  label?: string;
  default?: boolean;
}

/** Launch-config key that makes each adapter pause at program entry. */
export function entryStopKey(type: string): string | undefined {
  if (/^(debugpy|python)$/.test(type)) return 'stopOnEntry';
  if (/^(pwa-)?(node|chrome|msedge)$|^node-terminal$/.test(type)) return 'stopOnEntry';
  if (/^(coreclr|clr|dotnet)$/.test(type)) return 'stopAtEntry';
  return undefined;
}

/**
 * Maps a mode onto an adapter's own filter ids (from its initialize response).
 * - uncaught: the adapter's "uncaught"/"unhandled" filter (debugpy `uncaught`, js-debug `uncaught`, vsdbg `user-unhandled`).
 *   debugpy's `userUnhandled` is excluded: it also fires when library code later handles the exception.
 * - all: every filter that breaks on thrown exceptions (debugpy `raised`, js-debug/vsdbg `all`) plus the uncaught one.
 */
export function pickExceptionFilters(filters: ExceptionFilter[], mode: ExceptionMode): string[] {
  if (mode === 'none') return [];
  const ids = filters.map((f) => f.filter);
  const exact = ids.filter((id) => /^uncaught$/i.test(id));
  const uncaught = exact.length ? exact : ids.filter((id) => /unhandled|uncaught/i.test(id) && !/^userUnhandled$/.test(id));
  if (mode === 'uncaught') return uncaught;
  const thrown = filters.filter((f) => /^(all|raised|caught)$/i.test(f.filter) || /^(all|raised|caught) exceptions$/i.test(f.label ?? '')).map((f) => f.filter);
  return [...new Set([...thrown, ...uncaught])];
}

/** Stop reasons adapters use for "paused at program entry". */
export function isEntryStop(body: StoppedBody): boolean {
  return /entry/i.test(body.reason ?? '') || /entry/i.test(body.description ?? '');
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
  /^-{40,}$/, // vsdbg licence banner
  /^You may only use the Microsoft Visual Studio \.NET\/C\/C\+\+ Debugger/,
  /^Visual Studio Code, Visual Studio or Visual Studio for Mac software to help you/,
  /^develop and test your applications\.$/,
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
