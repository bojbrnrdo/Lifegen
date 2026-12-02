import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { assertIsolatedBrowserInputs, browserDemoPlugin } from '../scripts/build-browser-demo.mjs';

test('the public worker bundle cannot include the production DB adapter or network driver', async () => {
 const result = await build({ entryPoints: ['frontend/demo/worker.js'], bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  minify: true, write: false, metafile: true, plugins: [browserDemoPlugin()],
  define: { 'process.env': JSON.stringify({ NODE_ENV: 'production', APP_TIMEZONE: 'Asia/Manila' }) }, logLevel: 'silent' });
 const inputs = Object.keys(result.metafile.inputs);
 assert.ok(inputs.some(file => file.endsWith('frontend/demo/db.js')));
 assert.doesNotThrow(() => assertIsolatedBrowserInputs(inputs));
 assert.throws(() => assertIsolatedBrowserInputs(['src/db.js']), /Production-only modules/);
 assert.throws(() => assertIsolatedBrowserInputs(['C:\\repo\\src\\db.js']), /Production-only modules/);
 assert.throws(() => assertIsolatedBrowserInputs(['node_modules/pg/lib/index.js']), /Production-only modules/);
 assert.doesNotMatch(result.outputFiles[0].text, /DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY|postgres(?:ql)?:\/\//);
});
