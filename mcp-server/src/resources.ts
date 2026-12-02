// Read-only MCP resources: the same context as some tools, for clients that attach resources.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Forward } from './tools/workspace.ts';

export function registerResources(server: McpServer, forward: Forward): void {
  const add = (name: string, uri: string, description: string, read: () => ReturnType<Forward>): void => {
    server.registerResource(name, uri, { description, mimeType: 'text/plain' }, async () => {
      const r = await read();
      return { contents: [{ uri, mimeType: 'text/plain', text: r.content.map((c) => c.text).join('\n') }] };
    });
  };
  add('editor-context', 'vscode://editor/context', 'Active file, cursor, selection and open tabs in VS Code.', () => forward('getEditorContext', {}));
  add('diagnostics-summary', 'vscode://diagnostics/summary', 'Current errors and warnings in the workspace.', () => forward('getDiagnostics', { min_severity: 'warning', wait_ms: 0 }));
  add('git-changes', 'vscode://git/changes', 'Branch and uncommitted changes in this folder.', () => forward('gitChanges', {}));
  add('debug-state', 'vscode://debug/state', 'Debug sessions, stop location and breakpoints.', () => forward('debugStatus', {}));
  add('recent-events', 'vscode://events/recent', 'The latest 50 IDE events (no file contents).', () => forward('getRecentEvents', { limit: 50 }));
}
