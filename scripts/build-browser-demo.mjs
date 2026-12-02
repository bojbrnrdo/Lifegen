import { build } from 'esbuild';
import { readdir, readFile, mkdir, copyFile, cp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_ASSET_VERSION } from '../src/admin-assets.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public/admin/demo-runtime');
export function browserDemoPlugin({ browser = true } = {}) {
 return {
  name: 'isolated-browser-demo',
  setup(b) {
   b.onResolve({ filter: /^virtual:demo-migrations$/ }, () => ({ path: 'migrations', namespace: 'demo' }));
   b.onLoad({ filter: /.*/, namespace: 'demo' }, async () => {
    const directory = path.join(root, 'database');
    const names = (await readdir(directory)).filter(f => f.endsWith('.sql')).sort();
    const files = await Promise.all(names.map(async name => [name, await readFile(path.join(directory, name), 'utf8')]));
    return { contents: `export default ${JSON.stringify(files)};`, loader: 'js' };
   });
   // Every existing business module resolves its database imports to the worker
   // adapter instead of src/db.js, which owns the production PostgreSQL pool.
   b.onResolve({ filter: /^\.\/db\.js$/ }, args => args.importer.startsWith(path.join(root, 'src') + path.sep)
    ? { path: path.join(root, 'frontend/demo/db.js') } : null);
   if (browser) b.onResolve({ filter: /^node:async_hooks$/ }, () => ({ path: path.join(root, 'frontend/demo/async-local.js') }));
  }
 };
}

// Refuse to ship if a future import accidentally pulls the production database
// adapter, server routes, or PostgreSQL driver into the public worker bundle.
export function assertIsolatedBrowserInputs(inputs) {
 const forbidden = inputs.filter(input => {
  const name = input.replaceAll('\\', '/');
  return /(?:^|\/)src\/(?:db|app|auth|public-api|deployment|migration|events|vip-designs|youth-welfare)\.js$/.test(name) ||
   /(?:^|\/)node_modules\/(?:pg|pg-pool|pg-protocol|@supabase\/[^/]+)\//.test(name);
 });
 if (forbidden.length) throw new Error(`Production-only modules in browser demo: ${forbidden.join(', ')}`);
}

export async function buildBrowserDemo() {
 await mkdir(outDir, { recursive: true });
 const result = await build({
  entryPoints: [path.join(root, 'frontend/demo/worker.js')],
  outfile: path.join(outDir, 'worker.js'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  minify: true, sourcemap: false, metafile: true, plugins: [browserDemoPlugin()],
  define: { 'process.env': JSON.stringify({ NODE_ENV: 'production', APP_TIMEZONE: 'Asia/Manila' }) },
  logLevel: 'warning',
 });
 assertIsolatedBrowserInputs(Object.keys(result.metafile.inputs));
 const pglite = path.join(root, 'node_modules/@electric-sql/pglite/dist');
 await Promise.all(['postgres.wasm', 'postgres.data'].map(file => copyFile(path.join(pglite, file), path.join(outDir, file))));

 // Vercel serves public/ directly from its CDN, before Express, and its
 // Express integration does not run express.static(). Materialize the
 // versioned module tree the server's Admin HTML references instead of relying
 // on Express's local-only URL rewrite. These folders are generated, not source.
 const admin = path.join(root, 'public/admin');
 for (const name of await readdir(admin)) {
  if (/^_assets-\d+\.\d+\.\d+$/.test(name)) await rm(path.join(admin, name), { recursive: true, force: true });
 }
 const versioned = path.join(admin, `_assets-${ADMIN_ASSET_VERSION}`);
 await mkdir(versioned, { recursive: true });
 await cp(path.join(admin, 'js'), path.join(versioned, 'js'), {
  recursive: true,
  // These retired developer tools are intentionally inaccessible at their old
  // unversioned URLs; a copied module tree must not re-expose them.
  filter: source => !['devWorkspace.js', 'developer.js'].includes(path.basename(source)),
 });
 await copyFile(path.join(admin, 'styles.css'), path.join(versioned, 'styles.css'));
 console.log('Built browser-only demo runtime and versioned Admin CDN assets.');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildBrowserDemo();
