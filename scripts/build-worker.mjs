#!/usr/bin/env node
/**
 * Bundles sites.worker.js + every api/** handler into one ES module for Sites.
 *
 * Output: freebuff-sites-build/worker.js (uploaded with sites.manifest.json).
 * Node built-ins that Workers supports via nodejs_compat (node:crypto, node:path,
 * node:buffer) stay external. Filesystem and DNS are replaced with worker shims.
 */
import { build } from 'esbuild';
import { readdirSync, statSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const apiDir = path.join(root, 'api');
const outDir = path.join(root, 'freebuff-sites-build');
const outFile = path.join(outDir, 'worker.js');

const SKIP = new Set(['api/db-client.js', 'api/db-wake.js']);

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry.startsWith('.')) continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) files.push(...walk(full));
    else if (entry.endsWith('.js') || entry.endsWith('.mjs')) files.push(full);
  }
  return files;
}

function routeKey(file) {
  let rel = path.relative(apiDir, file).replace(/\\/g, '/').replace(/\.(m?js)$/, '');
  if (rel.endsWith('/index')) rel = rel.slice(0, -'/index'.length);
  return rel;
}

const handlerFiles = walk(apiDir)
  .filter((file) => !SKIP.has(path.relative(root, file).replace(/\\/g, '/')))
  .filter((file) => !file.endsWith('api-router.js'))
  .sort();

const shims = {
  'node:fs': path.join(root, 'worker/shims/fs.js'),
  fs: path.join(root, 'worker/shims/fs.js'),
  'node:dns/promises': path.join(root, 'worker/shims/dns-promises.js'),
  'dns/promises': path.join(root, 'worker/shims/dns-promises.js'),
  'node:net': path.join(root, 'worker/shims/net.js'),
  net: path.join(root, 'worker/shims/net.js'),
  '@livekit/rtc-node': path.join(root, 'worker/shims/rtc-node.js'),
  qrcode: path.join(root, 'worker/shims/qrcode.js'),
};
const externalBare = { crypto: 'node:crypto' };

const virtualHandlers = 'virtual:api-handlers';

const plugin = {
  name: 'zion-worker',
  setup(b) {
    b.onResolve({ filter: /^virtual:api-handlers$/ }, () => ({ path: virtualHandlers, namespace: 'zion' }));
    b.onLoad({ filter: /.*/, namespace: 'zion' }, () => {
      const lines = [];
      const entries = [];
      handlerFiles.forEach((file, index) => {
        const abs = file.replace(/\\/g, '/');
        lines.push(`import h${index} from ${JSON.stringify(abs)};`);
        entries.push(`${JSON.stringify(routeKey(file))}: h${index}`);
      });
      lines.push(`export const handlers = { ${entries.join(', ')} };`);
      return { contents: lines.join('\n'), loader: 'js', resolveDir: root };
    });
    b.onResolve({ filter: /.*/ }, (args) => {
      if (shims[args.path]) return { path: shims[args.path] };
      if (externalBare[args.path]) return { path: externalBare[args.path], external: true };
      return null;
    });
  },
};

mkdirSync(outDir, { recursive: true });

const started = Date.now();
const result = await build({
  entryPoints: [path.join(root, 'sites.worker.js')],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  mainFields: ['browser', 'module', 'main'],
  conditions: ['worker', 'browser', 'import', 'default'],
  external: ['node:crypto', 'node:path', 'node:buffer'],
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [plugin],
  splitting: false,
  minify: false,
  legalComments: 'none',
  logLevel: 'warning',
  metafile: true,
});

const size = statSync(outFile).size;
const inputs = Object.keys(result.metafile.outputs[`${path.relative(root, outFile)}`]?.inputs || {}).length;
console.log(`[build-worker] ${handlerFiles.length} handlers, ${inputs} modules, ${(size / 1024).toFixed(0)} KB → ${path.relative(root, outFile)} (${Date.now() - started}ms)`);
