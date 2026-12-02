import { PROTOCOL_VERSION } from '../../shared/protocol.ts';

/** Text shown to Claude for a failed bridge request. */
export function explainBridgeError(message: string, extensionProtocol: number | undefined): string {
  if (/^Unknown method /.test(message) && (extensionProtocol ?? 0) < PROTOCOL_VERSION) {
    return `CAPABILITY_UNAVAILABLE: the VS Code extension is older (protocol ${extensionProtocol ?? 0}) than this plugin (protocol ${PROTOCOL_VERSION}) and lacks this tool. Update the Claude Bridge extension and reload the VS Code window; the other tools still work.`;
  }
  return `Error: ${message}`;
}
