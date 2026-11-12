import * as net from 'node:net';
import { BRIDGE_NOT_RUNNING, findDiscovery } from './discovery.ts';
import type { DiscoveryInfo, Method, MethodParams, RpcRequest, RpcResponse, ToolResult } from './protocol.ts';

export class BridgeUnavailableError extends Error {}

let nextId = 1;

/** Sends one JSON-RPC request over a fresh connection and resolves with its result. */
export function callBridge<M extends Method>(
  info: DiscoveryInfo,
  method: M,
  params: MethodParams[M],
  timeoutMs: number,
): Promise<ToolResult> {
  return new Promise<ToolResult>((resolve, reject) => {
    const id = nextId++;
    const request: RpcRequest<M> = { jsonrpc: '2.0', id, method, params, token: info.token };
    let buffer = '';
    let settled = false;
    let connected = false;

    const socket = net.createConnection(info.pipe);
    const finish = (err: Error | undefined, result?: ToolResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(result as ToolResult);
    };
    const timer = setTimeout(() => {
      finish(
        connected
          ? new Error(`VS Code bridge timed out after ${timeoutMs} ms on ${method}. The language server may still be loading; retry shortly.`)
          : new BridgeUnavailableError(BRIDGE_NOT_RUNNING),
      );
    }, timeoutMs);

    socket.setEncoding('utf8');
    socket.on('connect', () => {
      connected = true;
      socket.write(JSON.stringify(request) + '\n');
    });
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg: RpcResponse;
        try {
          msg = JSON.parse(line) as RpcResponse;
        } catch {
          finish(new Error('VS Code bridge sent an invalid response.'));
          return;
        }
        if (msg.id !== id) continue;
        if (msg.error) finish(new Error(msg.error.message));
        else if (msg.result) finish(undefined, msg.result);
        else finish(new Error('VS Code bridge sent an empty response.'));
      }
    });
    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (!connected) finish(new BridgeUnavailableError(BRIDGE_NOT_RUNNING));
      else finish(err);
    });
    socket.on('close', () => finish(new Error('VS Code bridge closed the connection.')));
  });
}

/** Finds the bridge for `cwd` (walking up) and sends a request. */
export async function requestFromDir<M extends Method>(
  cwd: string,
  method: M,
  params: MethodParams[M],
  timeoutMs: number,
): Promise<ToolResult> {
  const info = findDiscovery(cwd);
  if (!info) throw new BridgeUnavailableError(BRIDGE_NOT_RUNNING);
  return callBridge(info, method, params, timeoutMs);
}

/** Checks that a bridge is live and answers quickly. Used by hooks to fail open. */
export async function isBridgeResponsive(cwd: string, timeoutMs: number): Promise<boolean> {
  const info = findDiscovery(cwd);
  if (!info) return false;
  try {
    await callBridge(info, 'status', {}, timeoutMs);
    return true;
  } catch {
    return false;
  }
}
