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

console.log(`
Installed ${vsix}. Reload VS Code windows (Developer: Reload Window) to activate it.

Now install the Claude Code plugin. In Claude Code, run:
  /plugin marketplace add ${root.replace(/\\/g, '/')}
  /plugin install vscode-bridge@claude-vscode-bridge-local
Then restart Claude Code and run /mcp to confirm the "vscode" server's tools are listed.
`);
