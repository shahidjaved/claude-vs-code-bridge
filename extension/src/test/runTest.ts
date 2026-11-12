// Launches a downloaded VS Code with the extension under development and the TypeScript fixture.
import { runTests } from '@vscode/test-electron';
import * as path from 'node:path';

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, '..');
  const extensionTestsPath = path.resolve(__dirname, 'suite.js');
  const fixture = path.resolve(__dirname, '../../fixtures/typescript');
  // When launched from a terminal inside VS Code (or Claude Code's VS Code extension), this is
  // inherited and makes the test instance start as plain Node instead of VS Code.
  delete process.env.ELECTRON_RUN_AS_NODE;
  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      // Only built-in extensions (TypeScript) are needed; keep the user's extensions out.
      launchArgs: [fixture, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'],
    });
  } catch {
    console.error('Integration tests failed.');
    process.exit(1);
  }
}

void main();
