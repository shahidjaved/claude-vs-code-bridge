// Builds everything, packages the .vsix, installs it into VS Code, and prints the plugin install commands.
import { execSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: 'inherit', shell: true });

run('npm run build');
run('npm --workspace extension run package');
const vsix = readdirSync(join(root, 'extension'))
  .filter((f) => f.endsWith('.vsix'))
  .sort()
  .pop();
if (!vsix) throw new Error('No .vsix produced.');
run(`code --install-extension "${join(root, 'extension', vsix)}" --force`);

const repo = root.replace(/\\/g, '/');
console.log(`
Installed ${vsix}. Reload any open VS Code windows (Developer: Reload Window) to activate it.

Next, install the Claude Code plugin (one time). From a terminal:
  claude plugin marketplace add "${repo}"
  claude plugin install vscode-bridge@claude-vscode-bridge-local

or inside the Claude Code CLI (not available in the VS Code extension):
  /plugin marketplace add ${repo}
  /plugin install vscode-bridge@claude-vscode-bridge-local

Then start a new Claude Code session and ask it to run the bridge_status tool.
`);
