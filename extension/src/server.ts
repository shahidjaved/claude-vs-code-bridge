import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import * as net from 'node:net';
import * as vscode from 'vscode';
import { discoveryDir, discoveryFileFor, pipePathFor, workspaceHash } from '../../shared/discovery.ts';
import { METHODS, PROTOCOL_VERSION, RPC_ERRORS, type DiscoveryInfo, type Method, type MethodParams, type RpcResponse, type ToolResult } from '../../shared/protocol.ts';
import { getDiagnostics } from './handlers/diagnostics.ts';
import { findReferences, findSymbol, getCallHierarchy, getOutline, getTypeInfo, goToDefinition, status } from './handlers/navigation.ts';
import { CodeActionCache, applyCodeAction, formatDocument, getCodeActions, organizeImports, renameSymbol } from './handlers/refactor.ts';
import { getCompletions, getEditorContext, getSignatureHelp, showDiff, showInEditor } from './handlers/editor.ts';
import { debugStatus, executeCommand, listCommands, listExtensions } from './handlers/environment.ts';
import { analyzeImpact, sessionReport, understandContext, validateChanges, validateTimeoutMs } from './handlers/composite.ts';
import { getRecentEvents } from './handlers/events.ts';
import { listTasks, runTask, runTaskTimeoutMs, terminateTask } from './handlers/tasks.ts';
import { runInTerminal, runInTerminalTimeoutMs } from './handlers/terminal.ts';
import { gitChanges } from './util/git.ts';
import { listTests, runTests, testTimeoutMs } from './handlers/tests.ts';
import { UserError, type HandlerContext } from './util/vsc.ts';
import { categoryFor, describePolicy } from '../../shared/policy.ts';
import { approvalDetail, filesFromEditText, summarizeParams } from './activity/summarize.ts';
import type { ApprovalOutcome } from './activity/log.ts';
import { approvalTimeoutMs, currentPolicy } from './security/policyService.ts';
import type { WindowServices } from './services.ts';

const MAX_MESSAGE_BYTES = 1024 * 1024;

type Handlers = { [M in Method]: (params: MethodParams[M]) => Promise<ToolResult> };

/** One JSON-RPC server per workspace folder. */
export class BridgeServer implements vscode.Disposable {
  readonly hash: string;
  readonly pipe: string;
  private readonly token = randomBytes(32).toString('hex');
  private server: net.Server | undefined;
  private readonly sockets = new Set<net.Socket>();
  private readonly cache = new CodeActionCache();
  private readonly handlers: Handlers;
  private discoveryWritten = false;
  readonly folder: vscode.WorkspaceFolder;
  private readonly version: string;
  private readonly log: vscode.LogOutputChannel;
  private readonly services: WindowServices;
  /** Requests answered since start, and when the last one arrived (for the panel). */
  requestsServed = 0;
  private readonly closed = new WeakMap<net.Socket, AbortSignal>();
  private configWatch: vscode.Disposable | undefined;
  lastRequestAt = 0;

  constructor(folder: vscode.WorkspaceFolder, version: string, log: vscode.LogOutputChannel, services: WindowServices) {
    const { tracker, debug } = services;
    this.services = services;
    this.folder = folder;
    this.version = version;
    this.log = log;
    this.hash = workspaceHash(folder.uri.fsPath);
    this.pipe = pipePathFor(this.hash);
    const ctx = (): HandlerContext => ({
      folder,
      root: folder.uri.fsPath,
      maxResults: vscode.workspace.getConfiguration('claudeBridge').get<number>('maxResults', 50),
      log,
    });
    this.handlers = {
      status: () => status(ctx(), version, tracker.csharp.describe(), describePolicy(currentPolicy(), services.policy.sessionAllowed)),
      getDiagnostics: (p) => getDiagnostics(ctx(), tracker, p),
      findSymbol: (p) => findSymbol(ctx(), p),
      getOutline: (p) => getOutline(ctx(), p),
      goToDefinition: (p) => goToDefinition(ctx(), p),
      findReferences: (p) => findReferences(ctx(), p),
      getTypeInfo: (p) => getTypeInfo(ctx(), p),
      getCallHierarchy: (p) => getCallHierarchy(ctx(), p),
      renameSymbol: (p) => renameSymbol(ctx(), p),
      getCodeActions: (p) => getCodeActions(ctx(), tracker, this.cache, p),
      applyCodeAction: (p) => applyCodeAction(ctx(), this.cache, p),
      organizeImports: (p) => organizeImports(ctx(), tracker, p),
      formatDocument: (p) => formatDocument(ctx(), p),
      listTests: (p) => listTests(ctx(), p),
      runTests: (p) => runTests(ctx(), p),
      debugStart: (p) => debug.start(ctx(), p),
      debugSetBreakpoints: (p) => debug.setBreakpoints(ctx(), p),
      debugClearBreakpoints: async (p) => debug.clearBreakpoints(ctx(), p),
      debugWaitForStop: (p) => debug.waitForStop(ctx(), p),
      debugGetVariables: (p) => debug.getVariables(ctx(), p),
      debugEvaluate: (p) => debug.evaluate(p),
      debugStep: (p) => debug.step(ctx(), p),
      debugStop: () => debug.stop(),
      getRecentEvents: async (p) => getRecentEvents(ctx(), services.events, p),
      getEditorContext: async (p) => getEditorContext(ctx(), p),
      getCompletions: (p) => getCompletions(ctx(), p),
      getSignatureHelp: (p) => getSignatureHelp(ctx(), p),
      showInEditor: (p) => showInEditor(ctx(), p),
      showDiff: (p) => showDiff(ctx(), p),
      gitChanges: () => gitChanges(ctx()),
      listTasks: (p) => listTasks(ctx(), p),
      runTask: (p) => runTask(ctx(), tracker, p),
      terminateTask: (p) => terminateTask(ctx(), p),
      runInTerminal: (p) => runInTerminal(ctx(), p),
      debugStatus: () => debugStatus(ctx(), debug),
      listExtensions: async (p) => listExtensions(ctx(), p),
      listCommands: (p) => listCommands(ctx(), p),
      executeCommand: (p) => executeCommand(ctx(), p),
      understandContext: (p) => understandContext(ctx(), p),
      analyzeImpact: (p) => analyzeImpact(ctx(), p),
      validateChanges: (p) => validateChanges(ctx(), tracker, services.baselines, p),
      sessionReport: async (p) => sessionReport(ctx(), services.activity, p),
    };
  }

  async start(): Promise<void> {
    if (process.platform !== 'win32' && existsSync(this.pipe)) {
      if (await isSocketLive(this.pipe)) {
        this.log.warn(`Another VS Code window already serves ${this.folder.uri.fsPath}; not starting a second bridge.`);
        return;
      }
      try {
        unlinkSync(this.pipe);
      } catch (err) {
        this.log.warn(`Could not remove stale socket ${this.pipe}: ${(err as Error).message}`);
      }
    }
    const server = net.createServer((socket) => this.onConnection(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.pipe, () => {
        server.off('error', reject);
        resolve();
      });
    }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        this.log.warn(`Pipe ${this.pipe} is in use (another VS Code window has this folder open); not starting a second bridge.`);
        return;
      }
      throw err;
    });
    if (!server.listening) return;
    this.server = server;
    this.writeDiscovery();
    // The MCP server reads the approval timeout from the discovery file; keep it current.
    this.configWatch = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('claudeBridge.approvalTimeoutMs') && this.server) this.writeDiscovery();
    });
    this.log.info(`Bridge listening for ${this.folder.uri.fsPath} on ${this.pipe}`);
  }

  private writeDiscovery(): void {
    const info: DiscoveryInfo = {
      pipe: this.pipe,
      token: this.token,
      workspace: this.folder.uri.fsPath,
      pid: process.pid,
      version: this.version,
      protocol: PROTOCOL_VERSION,
      approvalTimeoutMs: approvalTimeoutMs(),
    };
    mkdirSync(discoveryDir(), { recursive: true, mode: 0o700 });
    writeFileSync(discoveryFileFor(this.hash), JSON.stringify(info, null, 2), { mode: 0o600 });
    this.discoveryWritten = true;
  }

  private removeDiscovery(): void {
    if (!this.discoveryWritten) return;
    const file = discoveryFileFor(this.hash);
    try {
      // Only delete the file if it is still ours (another window may have taken over).
      const current = JSON.parse(readFileSync(file, 'utf8')) as Partial<DiscoveryInfo>;
      if (current.token === this.token) unlinkSync(file);
    } catch {
      // Already gone.
    }
    this.discoveryWritten = false;
  }

  private onConnection(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_MESSAGE_BYTES) {
        this.send(socket, { jsonrpc: '2.0', id: null, error: { code: RPC_ERRORS.invalidRequest, message: 'Message too large.' } });
        socket.destroy();
        return;
      }
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) void this.handleLine(socket, line);
      }
    });
    socket.on('error', () => socket.destroy());
    // A closed connection means the caller gave up (cancel or its own timeout): withdraw its
    // pending approvals so a later click can't run something Claude was told had failed.
    const gone = new AbortController();
    this.closed.set(socket, gone.signal);
    socket.on('close', () => {
      this.sockets.delete(socket);
      gone.abort();
    });
  }

  private send(socket: net.Socket, msg: RpcResponse): void {
    if (!socket.destroyed) socket.write(JSON.stringify(msg) + '\n');
  }

  private checkToken(candidate: unknown): boolean {
    if (typeof candidate !== 'string') return false;
    const a = Buffer.from(candidate);
    const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async handleLine(socket: net.Socket, line: string): Promise<void> {
    let req: { id?: unknown; method?: unknown; params?: unknown; token?: unknown; jsonrpc?: unknown };
    try {
      req = JSON.parse(line) as typeof req;
    } catch {
      this.send(socket, { jsonrpc: '2.0', id: null, error: { code: RPC_ERRORS.parse, message: 'Parse error.' } });
      return;
    }
    const id = typeof req.id === 'number' ? req.id : null;
    if (!this.checkToken(req.token)) {
      this.log.warn('Rejected a request with a missing or invalid token.');
      this.send(socket, { jsonrpc: '2.0', id, error: { code: RPC_ERRORS.unauthorized, message: 'Unauthorized.' } });
      socket.destroy();
      return;
    }
    if (req.jsonrpc !== '2.0' || id === null || typeof req.method !== 'string') {
      this.send(socket, { jsonrpc: '2.0', id, error: { code: RPC_ERRORS.invalidRequest, message: 'Invalid request.' } });
      return;
    }
    const method = req.method as Method;
    if (!METHODS.includes(method)) {
      this.send(socket, { jsonrpc: '2.0', id, error: { code: RPC_ERRORS.methodNotFound, message: `Unknown method ${req.method}.` } });
      return;
    }
    const params = (req.params && typeof req.params === 'object' ? req.params : {}) as MethodParams[typeof method];
    this.requestsServed++;
    this.lastRequestAt = Date.now();
    const category = categoryFor(method, params);
    const summary = summarizeParams(method, params);
    const record = (approval: ApprovalOutcome, durationMs: number, ok: boolean, error?: string, files?: string[]): void => {
      this.services.activity.add({ time: Date.now(), folder: this.folder.name, method, category, summary, approval, durationMs, ok, ...(error ? { error } : {}), ...(files?.length ? { files } : {}) });
    };
    // Approval comes first; the request timeout starts only once the call may run.
    const gate = await this.services.policy.check(this.folder.name, method, category, approvalDetail(method, params), this.closed.get(socket));
    if (gate.allowed && socket.destroyed) {
      // Approved after the caller disconnected: Claude already saw a failure, so don't run it.
      record(gate.approval, 0, false, 'caller disconnected before the call could run');
      return;
    }
    if (!gate.allowed) {
      const text = gate.message ?? 'APPROVAL_DENIED.';
      this.send(socket, { jsonrpc: '2.0', id, result: { text, isError: true } });
      record(gate.approval, 0, false, text);
      return;
    }
    let timeoutMs = vscode.workspace.getConfiguration('claudeBridge').get<number>('requestTimeoutMs', 15000);
    if (method === 'getDiagnostics') timeoutMs += Number((params as MethodParams['getDiagnostics']).wait_ms ?? 3000);
    // Test runs enforce their own (longer) timeout and kill the runner; leave headroom for that.
    if (method === 'listTests' || method === 'runTests') timeoutMs = testTimeoutMs(params as MethodParams['runTests']) + 15000;
    // debug_start may build a C# project first; waits and steps carry their own timeouts.
    if (method === 'debugStart') timeoutMs = 240000 + Number((params as MethodParams['debugStart']).wait_ms ?? 5000);
    if (method === 'debugWaitForStop' || method === 'debugStep') timeoutMs = Number((params as MethodParams['debugWaitForStop']).timeout_ms ?? 30000) + 15000;
    if (method === 'runTask') timeoutMs = runTaskTimeoutMs(params as MethodParams['runTask']);
    if (method === 'validateChanges') {
      const v = params as MethodParams['validateChanges'];
      timeoutMs = validateTimeoutMs(v, testTimeoutMs({}), runTaskTimeoutMs({ name: v.task ?? '' }));
    }
    if (method === 'runInTerminal') timeoutMs = runInTerminalTimeoutMs(params as MethodParams['runInTerminal']);
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      const handler = this.handlers[method] as (p: MethodParams[typeof method]) => Promise<ToolResult>;
      const result = await Promise.race([
        handler(params),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new UserError(`Timed out after ${timeoutMs} ms. The language server may still be loading; retry shortly.`)), timeoutMs);
        }),
      ]);
      this.send(socket, { jsonrpc: '2.0', id, result });
      record(gate.approval, Date.now() - started, !result.isError, result.isError ? result.text : undefined, category === 'edit' ? filesFromEditText(result.text) : undefined);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof UserError) {
        this.send(socket, { jsonrpc: '2.0', id, result: { text: message, isError: true } });
        record(gate.approval, Date.now() - started, false, message);
      } else {
        this.log.error(`${method} failed: ${err instanceof Error ? (err.stack ?? message) : message}`);
        this.send(socket, { jsonrpc: '2.0', id, error: { code: RPC_ERRORS.internal, message: `${method} failed: ${message}` } });
        record(gate.approval, Date.now() - started, false, message);
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  dispose(): void {
    this.configWatch?.dispose();
    this.removeDiscovery();
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    this.server?.close();
    this.server = undefined;
    if (process.platform !== 'win32') {
      try {
        unlinkSync(this.pipe);
      } catch {
        // Already removed by close().
      }
    }
  }
}

function isSocketLive(pipe: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createConnection(pipe);
    const done = (live: boolean): void => {
      s.destroy();
      resolve(live);
    };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    setTimeout(() => done(false), 300);
  });
}
