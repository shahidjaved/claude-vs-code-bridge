// Debugger tools. Sessions are observed through a DebugAdapterTracker (the public API for DAP
// traffic), and inspected/driven with DebugSession.customRequest.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type {
  DebugBreakpointsParams,
  DebugClearBreakpointsParams,
  DebugEvaluateParams,
  DebugStartParams,
  DebugStepParams,
  DebugVariablesParams,
  DebugWaitParams,
  ToolResult,
} from '../../../shared/protocol.ts';
import {
  BRIDGE_MARKER,
  FRAMES_SHOWN,
  buildLaunchConfig,
  cleanFrameName,
  describeStop,
  dllFromBuildOutput,
  entryStopKey,
  isEntryStop,
  pickExceptionFilters,
  type ExceptionFilter,
  type ExceptionMode,
  formatVariable,
  isInterestingScope,
  isInternalFrame,
  isOutputNoise,
  launchKindFor,
  truncate,
  type DapBreakpoint,
  type DapMessage,
  type DapScope,
  type DapStackFrame,
  type DapVariable,
  type LaunchConfig,
  type StoppedBody,
} from '../debug/model.ts';
import { runProcess } from '../tests/proc.ts';
import { locateInStack } from '../tests/results.ts';
import { isInside, toAbsolute } from '../util/paths.ts';
import { snippet } from '../util/positions.ts';
import { UserError, rel, type HandlerContext } from '../util/vsc.ts';

const OUTPUT_KEEP = 400;
const OUTPUT_SHOWN = 20;
const MAX_VARS = 50;

interface SessionState {
  session: vscode.DebugSession;
  stopped?: StoppedBody;
  terminated: boolean;
  exitCode?: number;
  output: string[];
  /** Output lines not yet shown to Claude. */
  unseen: string[];
  /** Whether this session ever paused for a reason other than program entry. */
  everStopped?: boolean;
  /** setBreakpoints request seq → source path, to match responses. */
  bpRequests: Map<number, string>;
  /** Exception filters the adapter offers (from its initialize response). */
  exceptionFilters?: ExceptionFilter[];
  /** Latest verification state per source path. */
  breakpoints: Map<string, DapBreakpoint[]>;
  startedAt: number;
}

function rootOf(session: vscode.DebugSession): vscode.DebugSession {
  let s = session;
  while (s.parentSession) s = s.parentSession;
  return s;
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
}

export class DebugManager implements vscode.Disposable {
  private readonly states = new Map<string, SessionState>();
  private readonly ownBreakpoints = new Set<vscode.SourceBreakpoint>();
  private readonly listeners = new Set<() => void>();
  private readonly disposables: vscode.Disposable[] = [];
  /** Root session most recently started by debug_start. */
  private bridgeRoot: vscode.DebugSession | undefined;
  /** break_on_exception of the current bridge session. */
  private exceptionMode: ExceptionMode = 'uncaught';

  constructor() {
    this.disposables.push(
      vscode.debug.registerDebugAdapterTrackerFactory('*', {
        createDebugAdapterTracker: (session) => {
          const st = this.state(session);
          return {
            onWillReceiveMessage: (m: unknown) => {
              const msg = m as DapMessage & { seq?: number; arguments?: { source?: { path?: string } } };
              if (msg.type === 'request' && msg.command === 'setBreakpoints' && typeof msg.seq === 'number' && msg.arguments?.source?.path) {
                st.bpRequests.set(msg.seq, msg.arguments.source.path);
              }
            },
            onDidSendMessage: (m: unknown) => this.onMessage(st, m as DapMessage & { request_seq?: number }),
            onExit: (code: number | undefined) => {
              if (code !== undefined && st.exitCode === undefined) st.exitCode = code;
            },
          };
        },
      }),
      vscode.debug.onDidTerminateDebugSession((s) => {
        const st = this.states.get(s.id);
        if (st) st.terminated = true;
        if (this.bridgeRoot && s.id === this.bridgeRoot.id) this.removeOwnBreakpoints();
        this.notify();
      }),
    );
  }

  private state(session: vscode.DebugSession): SessionState {
    let st = this.states.get(session.id);
    if (!st) {
      st = { session, terminated: false, output: [], unseen: [], bpRequests: new Map(), breakpoints: new Map(), startedAt: Date.now() };
      this.states.set(session.id, st);
    }
    return st;
  }

  private onMessage(st: SessionState, msg: DapMessage & { request_seq?: number }): void {
    if (msg.type === 'event') {
      switch (msg.event) {
        case 'stopped': {
          const body = (msg.body ?? {}) as StoppedBody;
          const ours = this.bridgeRoot !== undefined && rootOf(st.session).id === this.bridgeRoot.id;
          // break_on_exception "none": some adapters (vsdbg) always break on unhandled
          // exceptions regardless of filters; honour "none" by continuing straight away.
          if (ours && this.exceptionMode === 'none' && body.reason === 'exception' && body.threadId !== undefined) {
            void Promise.resolve(st.session.customRequest('continue', { threadId: body.threadId })).catch(() => undefined);
            return;
          }
          st.stopped = body;
          if (!isEntryStop(body)) st.everStopped = true;
          break;
        }
        case 'continued':
          st.stopped = undefined;
          break;
        case 'exited':
          st.exitCode = (msg.body as { exitCode?: number } | undefined)?.exitCode;
          break;
        case 'terminated':
          st.terminated = true;
          // VS Code's onDidTerminateDebugSession can lag well behind the adapter (coreclr), so
          // clean up as soon as the bridge's whole session tree has reported termination.
          if (this.bridgeRoot && rootOf(st.session).id === this.bridgeRoot.id && this.isTerminatedTree(this.bridgeRoot)) this.removeOwnBreakpoints();
          break;
        case 'output': {
          const body = msg.body as { category?: string; output?: string } | undefined;
          if (!body?.output || body.category === 'telemetry') break;
          const lines = body.output
            .replace(/\r?\n$/, '')
            .split(/\r?\n/)
            .filter((l) => !isOutputNoise(l));
          st.output.push(...lines);
          st.unseen.push(...lines);
          if (st.output.length > OUTPUT_KEEP) st.output.splice(0, st.output.length - OUTPUT_KEEP);
          if (st.unseen.length > OUTPUT_KEEP) st.unseen.splice(0, st.unseen.length - OUTPUT_KEEP);
          break;
        }
        default:
          return;
      }
      this.notify();
    } else if (msg.type === 'response' && msg.command === 'initialize') {
      const filters = (msg.body as { exceptionBreakpointFilters?: ExceptionFilter[] } | undefined)?.exceptionBreakpointFilters;
      if (Array.isArray(filters)) st.exceptionFilters = filters;
    } else if (msg.type === 'response' && msg.command === 'setBreakpoints' && typeof msg.request_seq === 'number') {
      const file = st.bpRequests.get(msg.request_seq);
      st.bpRequests.delete(msg.request_seq);
      const bps = (msg.body as { breakpoints?: DapBreakpoint[] } | undefined)?.breakpoints;
      if (file && bps) st.breakpoints.set(file, bps);
    }
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }

  private waitForChange(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.listeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.listeners.add(done);
    });
  }

  // ---------- session selection ----------

  /** Sessions belonging to the current target: the bridge's root and its children, else the active session tree. */
  private targetStates(): SessionState[] {
    const root = this.bridgeRoot && !this.isTerminatedTree(this.bridgeRoot) ? this.bridgeRoot : vscode.debug.activeDebugSession ? rootOf(vscode.debug.activeDebugSession) : this.bridgeRoot;
    if (!root) return [];
    return [...this.states.values()].filter((st) => rootOf(st.session).id === root.id);
  }

  private isTerminatedTree(root: vscode.DebugSession): boolean {
    const tree = [...this.states.values()].filter((st) => rootOf(st.session).id === root.id);
    return tree.length > 0 && tree.every((st) => st.terminated);
  }

  private stoppedState(): SessionState | undefined {
    return this.targetStates()
      .filter((st) => st.stopped && !st.terminated)
      .sort((a, b) => b.startedAt - a.startedAt)[0];
  }

  private requireStopped(): SessionState {
    const st = this.stoppedState();
    if (st) return st;
    const states = this.targetStates();
    if (!states.length) throw new UserError('No debug session. Start one with debug_start.');
    if (states.every((s) => s.terminated)) throw new UserError('The debug session has ended. Start a new one with debug_start.');
    throw new UserError('The program is running, not stopped. Use debug_wait_for_stop (or set a breakpoint first).');
  }

  // ---------- breakpoints ----------

  private removeOwnBreakpoints(filter?: (bp: vscode.SourceBreakpoint) => boolean): number {
    const toRemove = [...this.ownBreakpoints].filter((bp) => !filter || filter(bp));
    if (toRemove.length) vscode.debug.removeBreakpoints(toRemove);
    toRemove.forEach((bp) => this.ownBreakpoints.delete(bp));
    return toRemove.length;
  }

  async setBreakpoints(ctx: HandlerContext, params: DebugBreakpointsParams): Promise<ToolResult> {
    if (!params.path || !Array.isArray(params.lines) || params.lines.length === 0) throw new UserError('path and lines[] are required.');
    const abs = toAbsolute(ctx.root, params.path);
    if (!existsSync(abs)) throw new UserError(`File not found: ${params.path}`);
    const uri = vscode.Uri.file(abs);
    const doc = await vscode.workspace.openTextDocument(uri);
    for (const l of params.lines) if (!Number.isInteger(l) || l < 1 || l > doc.lineCount) throw new UserError(`Line ${l} is outside ${params.path} (${doc.lineCount} lines).`);
    // "set" semantics for this file: replace the bridge's own breakpoints, never the user's.
    this.removeOwnBreakpoints((bp) => samePath(bp.location.uri.fsPath, abs));
    const userLines = new Set(
      vscode.debug.breakpoints
        .filter((b): b is vscode.SourceBreakpoint => b instanceof vscode.SourceBreakpoint && samePath(b.location.uri.fsPath, abs))
        .map((b) => b.location.range.start.line + 1),
    );
    const added: vscode.SourceBreakpoint[] = [];
    const skipped: number[] = [];
    for (const line of [...new Set(params.lines)].sort((a, b) => a - b)) {
      if (userLines.has(line)) {
        skipped.push(line);
        continue;
      }
      added.push(new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line - 1, 0)), true, params.condition || undefined));
    }
    if (added.length) vscode.debug.addBreakpoints(added);
    added.forEach((bp) => this.ownBreakpoints.add(bp));
    const out = [`Breakpoints in ${rel(ctx, uri)}:`];
    for (const bp of added) {
      const line = bp.location.range.start.line;
      out.push(`  ${line + 1} | ${snippet(doc.lineAt(line).text, 100)}${params.condition ? `   (if ${params.condition})` : ''}`);
    }
    if (skipped.length) out.push(`  (lines ${skipped.join(', ')} already have your own breakpoints; left as they are)`);
    // With a live session, report what the adapter could not bind.
    if (this.targetStates().some((s) => !s.terminated)) {
      await this.waitForChange(500);
      out.push(...this.unverifiedNotes(ctx));
    }
    return { text: out.join('\n') };
  }

  clearBreakpoints(ctx: HandlerContext, params: DebugClearBreakpointsParams): ToolResult {
    const abs = params.path ? toAbsolute(ctx.root, params.path) : undefined;
    const n = this.removeOwnBreakpoints((bp) => !abs || samePath(bp.location.uri.fsPath, abs));
    return { text: `Removed ${n} breakpoint${n === 1 ? '' : 's'} set by the bridge${abs ? ` in ${params.path}` : ''}. Your own breakpoints are untouched.` };
  }

  private unverifiedNotes(ctx: HandlerContext): string[] {
    const notes: string[] = [];
    for (const st of this.targetStates()) {
      for (const [file, bps] of st.breakpoints) {
        for (const bp of bps) {
          if (bp.verified === false) notes.push(`  ⚠ ${rel(ctx, vscode.Uri.file(file))}:${bp.line ?? '?'} not bound${bp.message ? `: ${bp.message}` : ''}`);
        }
      }
    }
    return [...new Set(notes)];
  }

  // ---------- start / stop ----------

  private async resolveConfig(ctx: HandlerContext, params: DebugStartParams): Promise<LaunchConfig> {
    if (params.config) {
      const configs = vscode.workspace.getConfiguration('launch', ctx.folder.uri).get<LaunchConfig[]>('configurations') ?? [];
      const found = configs.find((c) => c.name === params.config);
      if (!found) {
        const names = configs.map((c) => `"${c.name}"`).join(', ');
        throw new UserError(`No launch configuration named "${params.config}" in .vscode/launch.json.${names ? ` Available: ${names}.` : ' The file has no configurations.'}`);
      }
      return { ...found, [BRIDGE_MARKER]: true };
    }
    let program = params.program ? toAbsolute(ctx.root, params.program) : vscode.window.activeTextEditor?.document.uri.fsPath;
    if (!program) throw new UserError('Pass program (a file to run) or config (a launch.json configuration name).');
    if (!existsSync(program)) throw new UserError(`File not found: ${params.program}`);
    program = realpathSync.native(program);
    const kind = launchKindFor(program);
    if (!kind) throw new UserError(`Don't know how to debug ${path.basename(program)}. Supported: .py, .js/.mjs/.cjs/.ts, .cs/.csproj/.dll, or a launch.json config.`);
    const args = params.args ?? [];
    const cwd = realpathSync.native(ctx.root);
    if (kind === 'python') return buildLaunchConfig('python', { program, args, cwd, stopOnEntry: !!params.stop_on_entry });
    if (kind === 'node') {
      // TypeScript: prefer tsx when the project has it; otherwise Node's built-in type stripping.
      const tsx = /\.(ts|mts|cts)$/i.test(program) && existsSync(path.join(ctx.root, 'node_modules', 'tsx', 'package.json'));
      return buildLaunchConfig('node', { program, args, cwd, stopOnEntry: !!params.stop_on_entry, nodeRuntimeArgs: tsx ? ['--import', 'tsx'] : undefined });
    }
    // C#: build the project, then launch the produced assembly with coreclr.
    let dll = /\.dll$/i.test(program) ? program : undefined;
    if (!dll) {
      const project = /\.csproj$/i.test(program) ? program : this.findProject(ctx, program);
      if (!project) throw new UserError(`No .csproj found for ${rel(ctx, vscode.Uri.file(program))}.`);
      ctx.log.info(`[debug] dotnet build ${project}`);
      const r = await runProcess('dotnet', ['build', project, '-c', 'Debug', '--nologo', '-v', 'minimal'], {
        cwd: path.dirname(project),
        timeoutMs: 180000,
        env: { DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
        onLine: (l) => l.trim() && ctx.log.info(`[debug build] ${l}`),
      });
      if (r.code !== 0) {
        const errors = [...new Set((r.stdout + r.stderr).split(/\r?\n/).filter((l) => / error [A-Z]+\d+:/.test(l)).map((l) => l.trim().replace(/\s+\[[^\]]+\]$/, '')))];
        throw new UserError(`Build failed:\n${errors.slice(0, 15).join('\n') || (r.stdout + r.stderr).split(/\r?\n/).slice(-15).join('\n')}`);
      }
      dll = dllFromBuildOutput(r.stdout);
      if (!dll) throw new UserError('Build succeeded but the output assembly could not be found in the build log.');
    }
    return buildLaunchConfig('csharp', { program: dll, args, cwd: path.dirname(this.findProject(ctx, program) ?? dll), stopOnEntry: !!params.stop_on_entry });
  }

  private findProject(ctx: HandlerContext, file: string): string | undefined {
    if (/\.csproj$/i.test(file)) return file;
    let dir = path.dirname(file);
    for (;;) {
      try {
        const proj = readdirSync(dir).find((f) => /\.csproj$/i.test(f));
        if (proj) return path.join(dir, proj);
      } catch {
        // unreadable
      }
      if (!isInside(ctx.root, dir) || path.dirname(dir) === dir) return undefined;
      dir = path.dirname(dir);
    }
  }

  async start(ctx: HandlerContext, params: DebugStartParams): Promise<ToolResult> {
    // One bridge session at a time: stop the previous one (keeping its breakpoints).
    if (this.bridgeRoot && !this.isTerminatedTree(this.bridgeRoot)) {
      const prev = this.bridgeRoot;
      this.bridgeRoot = undefined;
      await vscode.debug.stopDebugging(prev);
    }
    const config = await this.resolveConfig(ctx, params);
    // Exception breakpoints: VS Code's defaults differ per debugger (js-debug does not break on
    // uncaught exceptions by default). To set them before any user code runs, pause at entry,
    // send setExceptionBreakpoints, then continue, unless the caller asked to stop at entry.
    const mode: ExceptionMode = params.break_on_exception ?? 'uncaught';
    this.exceptionMode = mode;
    const entryKey = entryStopKey(config.type);
    const callerWantsEntry = !!params.stop_on_entry || (entryKey !== undefined && config[entryKey] === true);
    let injectedEntry = false;
    if (mode !== 'default' && entryKey) {
      injectedEntry = !callerWantsEntry;
      config[entryKey] = true;
    }
    let started: vscode.DebugSession | undefined;
    const sub = vscode.debug.onDidStartDebugSession((s) => {
      if (!started && !s.parentSession && (s.configuration as Record<string, unknown>)[BRIDGE_MARKER]) started = s;
    });
    let ok: boolean;
    try {
      ok = await vscode.debug.startDebugging(ctx.folder, config, { suppressDebugView: true, suppressSaveBeforeStart: true });
    } finally {
      sub.dispose();
    }
    if (!ok) throw new UserError(`VS Code could not start "${config.name}" (type ${config.type}). Check that the debugger extension for this language is installed, and see the Debug Console.`);
    this.bridgeRoot = started ?? (vscode.debug.activeDebugSession ? rootOf(vscode.debug.activeDebugSession) : undefined);
    if (this.bridgeRoot) this.state(this.bridgeRoot);
    const bpCount = vscode.debug.breakpoints.filter((b) => b.enabled).length;
    let header = `Started "${config.name}" (${config.type}). Enabled breakpoints: ${bpCount}.`;
    if (mode !== 'default') header += ` ${await this.applyExceptionMode(mode, injectedEntry, !!entryKey)}`;
    const waitMs = params.wait_ms ?? 5000;
    if (waitMs <= 0) return { text: `${header}\nUse debug_wait_for_stop to wait for a breakpoint.` };
    return { text: `${header}\n${await this.waitAndDescribe(ctx, waitMs, true)}` };
  }

  /**
   * Sends setExceptionBreakpoints for `mode` to the debuggee session(s). With an injected entry
   * stop, waits for it first and then continues so the caller never sees it.
   */
  private async applyExceptionMode(mode: ExceptionMode, injectedEntry: boolean, hasEntryStop: boolean): Promise<string> {
    const ENTRY_WAIT_MS = 60000;
    let target: SessionState | undefined;
    if (hasEntryStop) {
      const deadline = Date.now() + ENTRY_WAIT_MS;
      for (;;) {
        target = this.stoppedState();
        const states = this.targetStates();
        if (target || (states.length && states.every((s) => s.terminated)) || Date.now() >= deadline) break;
        await this.waitForChange(deadline - Date.now());
      }
      if (!target) return 'Exception breakpoints: not applied (the program ended or never paused at entry).';
    } else {
      // Unknown adapter type (e.g. an attach config): best effort on the live sessions.
      target = this.targetStates().find((s) => !s.terminated && s.exceptionFilters);
      if (!target) return 'Exception breakpoints: left as configured in VS Code (unknown debugger type).';
    }
    const filters = target.exceptionFilters ?? (target.session.parentSession ? this.states.get(target.session.parentSession.id)?.exceptionFilters : undefined) ?? [];
    const ids = pickExceptionFilters(filters, mode);
    let note: string;
    if (mode !== 'none' && ids.length === 0) {
      note = `Exception breakpoints: this debugger offers no matching filter for "${mode}" (available: ${filters.map((f) => f.filter).join(', ') || 'none'}).`;
    } else {
      try {
        await target.session.customRequest('setExceptionBreakpoints', { filters: ids });
        note = mode === 'none' ? 'Exception breakpoints: off.' : `Breaks on ${mode} exceptions (${ids.join(', ')}).`;
      } catch (err) {
        note = `Exception breakpoints: could not be set (${(err as Error).message}).`;
      }
    }
    if (injectedEntry && target.stopped && isEntryStop(target.stopped)) {
      const threadId = await this.threadId(target);
      for (const s of this.targetStates()) s.stopped = undefined;
      await target.session.customRequest('continue', { threadId });
    }
    return note;
  }

  async stop(): Promise<ToolResult> {
    const states = this.targetStates();
    const root = this.bridgeRoot ?? (vscode.debug.activeDebugSession ? rootOf(vscode.debug.activeDebugSession) : undefined);
    if (!root || !states.length) {
      const n = this.removeOwnBreakpoints();
      return { text: `No debug session running.${n ? ` Removed ${n} bridge breakpoint(s).` : ''}` };
    }
    // Counted up front: termination itself also removes them (see the 'terminated' handler).
    const owned = this.ownBreakpoints.size;
    // Already finished (e.g. after "continue" ran to the end): nothing to stop.
    if (!this.isTerminatedTree(root)) {
      try {
        await vscode.debug.stopDebugging(root);
      } catch {
        // The session ended while stopping.
      }
    }
    const deadline = Date.now() + 5000;
    while (!this.isTerminatedTree(root) && Date.now() < deadline) await this.waitForChange(250);
    this.removeOwnBreakpoints();
    const removed = owned;
    const exit = states.map((s) => s.exitCode).find((c) => c !== undefined);
    const out = [`Debug session stopped${exit !== undefined ? ` (exit code ${exit})` : ''}. Removed ${removed} bridge breakpoint(s).`];
    out.push(...this.outputTail(states, true));
    this.bridgeRoot = undefined;
    return { text: out.join('\n') };
  }

  // ---------- waiting / describing ----------

  async waitForStop(ctx: HandlerContext, params: DebugWaitParams): Promise<ToolResult> {
    if (!this.targetStates().length) throw new UserError('No debug session. Start one with debug_start.');
    return { text: await this.waitAndDescribe(ctx, params.timeout_ms ?? 30000, false) };
  }

  private outputTail(states: SessionState[], all: boolean): string[] {
    const lines = states.flatMap((s) => (all ? s.output : s.unseen));
    states.forEach((s) => (s.unseen = []));
    const meaningful = lines.filter((l) => l.trim());
    if (!meaningful.length) return [];
    const shown = meaningful.slice(-OUTPUT_SHOWN).map((l) => `  ${truncate(l, 300)}`);
    return [`Program output${meaningful.length > OUTPUT_SHOWN ? ` (last ${OUTPUT_SHOWN} of ${meaningful.length} lines)` : ''}:`, ...shown];
  }

  /**
   * Node (js-debug) does not pause on exceptions thrown while an ES module is being evaluated
   * (top-level code and anything it calls synchronously): Node's loader awaits the evaluation,
   * so V8 treats the throw as caught. When a Node session crashed without ever pausing,
   * say so and point at the throw site from the error's stack.
   */
  private crashHint(ctx: HandlerContext, states: SessionState[]): string[] {
    if (this.exceptionMode !== 'uncaught') return [];
    if (!states.some((s) => /^(pwa-)?node$/.test(s.session.type))) return [];
    if (states.some((s) => s.everStopped)) return [];
    const text = states.flatMap((s) => s.output).join('\n');
    const err = /^(?:Uncaught )?(?:\w+ )?(\w*Error\b.*)$/m.exec(text);
    if (!err) return [];
    const loc = locateInStack(text, ctx.root);
    return [
      `Crashed with an uncaught exception without pausing: ${truncate(err[1], 300)}${loc ? ` (thrown at ${loc.file}:${loc.line})` : ''}.`,
      'Node treats exceptions thrown during ES-module evaluation as caught, so "uncaught" mode cannot stop there.',
      'To inspect it, rerun debug_start with break_on_exception: "all" (it also stops on caught exceptions; continue past those), or set a breakpoint just before the throw.',
    ];
  }

  private async waitAndDescribe(ctx: HandlerContext, timeoutMs: number, quietIfRunning: boolean): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const st = this.stoppedState();
      if (st) return this.describeStopped(ctx, st);
      const states = this.targetStates();
      if (states.length && states.every((s) => s.terminated)) {
        const exit = states.map((s) => s.exitCode).find((c) => c !== undefined);
        // vsdbg reports exit code 0 after an unhandled .NET exception; don't repeat that as fact.
        const dotnetCrash = states.some((s) => s.output.some((l) => /^Unhandled exception\. /.test(l.trim())));
        const status = dotnetCrash ? ' after an unhandled exception' : exit !== undefined ? ` with exit code ${exit}` : '';
        const out = [`Program terminated${status}.`];
        out.push(...this.crashHint(ctx, states));
        out.push(...this.unverifiedNotes(ctx), ...this.outputTail(states, false));
        return out.join('\n');
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        const tail = this.outputTail(states, false);
        return [quietIfRunning ? 'Running (no breakpoint hit yet). Use debug_wait_for_stop to keep waiting.' : `Still running after ${timeoutMs} ms; no breakpoint hit.`, ...this.unverifiedNotes(ctx), ...tail].join('\n');
      }
      await this.waitForChange(left);
    }
  }

  private async threadId(st: SessionState): Promise<number> {
    if (st.stopped?.threadId !== undefined) return st.stopped.threadId;
    const r = (await st.session.customRequest('threads')) as { threads?: { id: number }[] };
    const id = r.threads?.[0]?.id;
    if (id === undefined) throw new UserError('The debugger reported no threads.');
    return id;
  }

  private async frames(st: SessionState, levels: number): Promise<DapStackFrame[]> {
    const r = (await st.session.customRequest('stackTrace', { threadId: await this.threadId(st), startFrame: 0, levels })) as { stackFrames?: DapStackFrame[] };
    return r.stackFrames ?? [];
  }

  private frameLocation(ctx: HandlerContext, f: DapStackFrame): string {
    const p = f.source?.path;
    const file = p ? (path.isAbsolute(p) ? rel(ctx, vscode.Uri.file(p)) : p) : (f.source?.name ?? '<unknown>');
    return `${file}:${f.line}`;
  }

  private sourceLine(f: DapStackFrame): string | undefined {
    const p = f.source?.path;
    if (!p || !path.isAbsolute(p)) return undefined;
    try {
      const open = vscode.workspace.textDocuments.find((d) => samePath(d.uri.fsPath, p));
      const text = open ? open.getText() : readFileSync(p, 'utf8');
      return text.split(/\r?\n/)[f.line - 1];
    } catch {
      return undefined;
    }
  }

  /** Sessions, the stop location when stopped, and every breakpoint (bridge-set or not). */
  async statusLines(ctx: HandlerContext): Promise<string[]> {
    const out: string[] = [];
    const live = [...this.states.values()].filter((st) => !st.terminated);
    if (!live.length) out.push('No debug session.');
    else {
      const active = vscode.debug.activeDebugSession;
      out.push(`sessions (${live.length}): ${live.map((st) => `${st.session.name} (${st.session.type})${active && st.session.id === active.id ? ' [active]' : ''}`).join(', ')}`);
      const st = this.stoppedState();
      if (st) out.push(await this.describeStopped(ctx, st));
      else out.push('state: running (not stopped)');
    }
    const bps = vscode.debug.breakpoints;
    out.push(`breakpoints (${bps.length}):`);
    for (const bp of bps.slice(0, ctx.maxResults)) {
      const cond = bp.condition ? ` [${bp.condition}]` : '';
      const off = bp.enabled ? '' : ' (disabled)';
      if (bp instanceof vscode.SourceBreakpoint) out.push(`  ${rel(ctx, bp.location.uri)}:${bp.location.range.start.line + 1}${cond}${off}`);
      else if (bp instanceof vscode.FunctionBreakpoint) out.push(`  function ${bp.functionName}${cond}${off}`);
      else out.push(`  (other breakpoint)${cond}${off}`);
    }
    if (bps.length > ctx.maxResults) out.push(`  … ${bps.length - ctx.maxResults} more`);
    return out;
  }

  private async describeStopped(ctx: HandlerContext, st: SessionState): Promise<string> {
    const body = st.stopped ?? {};
    const out = [`Stopped: ${describeStop(body)}${body.threadId !== undefined ? ` (thread ${body.threadId})` : ''}`];
    try {
      const frames = await this.frames(st, FRAMES_SHOWN);
      // Report the first frame with source (e.g. an exception thrown inside int.Parse is shown
      // at the user's call site, not "<unknown>:0").
      const here = frames.find((f) => !isInternalFrame(f)) ?? frames[0];
      if (here) {
        const src = this.sourceLine(here);
        out[0] += ` at ${this.frameLocation(ctx, here)}`;
        if (src !== undefined) out.push(`  ${here.line} | ${snippet(src, 140)}`);
      }
      if (body.reason === 'exception') {
        try {
          const info = (await st.session.customRequest('exceptionInfo', { threadId: await this.threadId(st) })) as { exceptionId?: string; description?: string };
          out.push(`Exception: ${truncate([info.exceptionId, info.description].filter(Boolean).join(': '), 400)}`);
        } catch {
          // adapter does not support exceptionInfo
        }
      }
      // Runtime-internal frames (node internals, async markers) are hidden; indices stay real
      // so they can be passed to debug_get_variables / debug_evaluate.
      const shown = frames.map((f, i) => ({ f, i })).filter(({ f }) => !isInternalFrame(f));
      out.push(`Stack (top ${shown.length}${frames.length > shown.length ? `, ${frames.length - shown.length} internal hidden` : ''}):`);
      shown.forEach(({ f, i }) => out.push(`  #${i} ${cleanFrameName(f.name)}  ${this.frameLocation(ctx, f)}`));
    } catch (err) {
      out.push(`(stack unavailable: ${(err as Error).message})`);
    }
    out.push(...this.outputTail(this.targetStates(), false));
    return out.join('\n');
  }

  // ---------- inspection ----------

  private async frameAt(st: SessionState, index: number): Promise<DapStackFrame> {
    const frames = await this.frames(st, index + 1);
    const f = frames[index];
    if (!f) throw new UserError(`No frame #${index}; the stack has ${frames.length} frame(s).`);
    return f;
  }

  private async variables(st: SessionState, ref: number): Promise<DapVariable[]> {
    const r = (await st.session.customRequest('variables', { variablesReference: ref })) as { variables?: DapVariable[] };
    return r.variables ?? [];
  }

  private async renderVariables(st: SessionState, ref: number, depth: number, indent: string, out: string[]): Promise<void> {
    const vars = await this.variables(st, ref);
    // debugpy groups dunders etc. under synthetic entries; they are noise.
    const shown = vars.filter((v) => !/^(special variables|function variables|class variables|protected variables)$/i.test(v.name));
    for (const v of shown.slice(0, MAX_VARS)) {
      out.push(formatVariable(v, indent));
      if (depth > 1 && v.variablesReference > 0) await this.renderVariables(st, v.variablesReference, depth - 1, indent + '  ', out);
    }
    if (shown.length > MAX_VARS) out.push(`${indent}… ${shown.length - MAX_VARS} more`);
  }

  async getVariables(ctx: HandlerContext, params: DebugVariablesParams): Promise<ToolResult> {
    const st = this.requireStopped();
    const index = params.frame ?? 0;
    const depth = Math.min(Math.max(params.depth ?? 1, 1), 4);
    const frame = await this.frameAt(st, index);
    const r = (await st.session.customRequest('scopes', { frameId: frame.id })) as { scopes?: DapScope[] };
    const scopes = r.scopes ?? [];
    const chosen = scopes.filter(isInterestingScope);
    const out = [`Frame #${index} ${cleanFrameName(frame.name)} (${this.frameLocation(ctx, frame)})`];
    for (const s of chosen.length ? chosen : scopes.slice(0, 1)) {
      out.push(`${s.name}:`);
      const before = out.length;
      await this.renderVariables(st, s.variablesReference, depth, '  ', out);
      if (out.length === before) out.push('  (none)');
    }
    const skipped = scopes.filter((s) => !(chosen.length ? chosen : scopes.slice(0, 1)).includes(s)).map((s) => s.name);
    if (skipped.length) out.push(`(not shown: ${skipped.join(', ')}; use debug_evaluate for specific values)`);
    return { text: out.join('\n') };
  }

  async evaluate(params: DebugEvaluateParams): Promise<ToolResult> {
    if (!params.expression?.trim()) throw new UserError('expression is required.');
    const st = this.requireStopped();
    const frame = await this.frameAt(st, params.frame ?? 0);
    let r: { result?: string; type?: string; variablesReference?: number };
    try {
      r = (await st.session.customRequest('evaluate', { expression: params.expression, frameId: frame.id, context: 'repl' })) as typeof r;
    } catch (err) {
      return { text: `Evaluation failed: ${truncate((err as Error).message, 400)}`, isError: true };
    }
    const out = [`${params.expression}${r.type ? `: ${r.type}` : ''} = ${truncate(r.result ?? '')}`];
    if (r.variablesReference && r.variablesReference > 0) await this.renderVariables(st, r.variablesReference, 1, '  ', out);
    return { text: out.join('\n') };
  }

  // ---------- stepping ----------

  async step(ctx: HandlerContext, params: DebugStepParams): Promise<ToolResult> {
    const commands = { over: 'next', into: 'stepIn', out: 'stepOut', continue: 'continue' } as const;
    const command = commands[params.kind];
    if (!command) throw new UserError('kind must be one of over, into, out, continue.');
    const st = this.requireStopped();
    const threadId = await this.threadId(st);
    // Clear the stop first so the wait below sees the *next* stop.
    for (const s of this.targetStates()) s.stopped = undefined;
    try {
      await st.session.customRequest(command, { threadId });
    } catch (err) {
      throw new UserError(`${params.kind} failed: ${(err as Error).message}`);
    }
    const timeout = params.timeout_ms ?? (params.kind === 'continue' ? 30000 : 10000);
    return { text: await this.waitAndDescribe(ctx, timeout, false) };
  }

  dispose(): void {
    this.removeOwnBreakpoints();
    this.disposables.forEach((d) => d.dispose());
    this.listeners.clear();
  }
}
