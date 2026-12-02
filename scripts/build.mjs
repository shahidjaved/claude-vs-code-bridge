// Bundles the extension, the MCP server and the hook scripts with esbuild.
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const r = (...p) => join(root, ...p);
const common = { bundle: true, platform: 'node', target: 'node18', sourcemap: false, logLevel: 'warning', legalComments: 'none' };

// Hook scripts import ./bridge-client.ts; keep it as a separate shared module at runtime.
const bridgeClientExternal = {
  name: 'bridge-client-external',
  setup(b) {
    b.onResolve({ filter: /^\.\/bridge-client\.ts$/ }, () => ({ path: './bridge-client.cjs', external: true }));
  },
};

await Promise.all([
  build({ ...common, entryPoints: [r('extension/src/extension.ts')], outfile: r('extension/dist/extension.js'), format: 'cjs', external: ['vscode'], minify: true }),
  build({
    ...common,
    entryPoints: [r('mcp-server/src/index.ts')],
    outfile: r('plugin/server/index.mjs'),
    format: 'esm',
    minify: true,
    // Some bundled CJS deps call require(); provide it in the ESM bundle.
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  }),
  build({ ...common, entryPoints: [r('hooks-src/bridge-client.ts')], outfile: r('plugin/scripts/bridge-client.cjs'), format: 'cjs' }),
  build({ ...common, entryPoints: [r('hooks-src/pre-tool-use.ts')], outfile: r('plugin/scripts/pre-tool-use.cjs'), format: 'cjs', plugins: [bridgeClientExternal] }),
  build({ ...common, entryPoints: [r('hooks-src/post-tool-use.ts')], outfile: r('plugin/scripts/post-tool-use.cjs'), format: 'cjs', plugins: [bridgeClientExternal] }),
  build({ ...common, entryPoints: [r('hooks-src/session-start.ts')], outfile: r('plugin/scripts/session-start.cjs'), format: 'cjs', plugins: [bridgeClientExternal] }),
  build({ ...common, entryPoints: [r('extension/src/test/runTest.ts')], outfile: r('extension/out-test/runTest.js'), format: 'cjs', external: ['@vscode/test-electron'] }),
  build({ ...common, entryPoints: [r('extension/src/test/suite.ts')], outfile: r('extension/out-test/suite.js'), format: 'cjs', external: ['vscode'] }),
]);

console.log('Built extension/dist, plugin/server, plugin/scripts, extension/out-test');
