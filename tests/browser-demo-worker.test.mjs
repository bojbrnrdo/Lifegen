import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';

// Exercise the real worker message handler with isolated substitutes for the
// database and business logic. A real dedicated worker normally receives an
// empty origin; a nonempty foreign origin must never reach the dispatch queue.
test('dedicated demo worker accepts its owner and rejects foreign message origins', async () => {
 const plugin = {
  name: 'mock-worker-dependencies',
  setup(builder) {
   builder.onResolve({ filter: /^@electric-sql\/pglite$/ }, () => ({ path: 'database', namespace: 'worker-test' }));
   builder.onResolve({ filter: /^\.\/runtime\.js$/ }, () => ({ path: 'runtime', namespace: 'worker-test' }));
   builder.onLoad({ filter: /.*/, namespace: 'worker-test' }, ({ path }) => ({
    contents: path === 'database'
     ? 'export class PGlite { constructor(options) { self.databases.push(options.dataDir); } }'
     : 'export async function initializeDemo() {}\nexport async function dispatchDemo(method, args) { return { method, args }; }',
    loader: 'js',
   }));
  },
 };
 const bundle = await build({ entryPoints: ['frontend/demo/worker.js'], bundle: true, write: false, format: 'iife', platform: 'browser', plugins: [plugin], logLevel: 'silent' });
 const messages = [];
 const scope = { location: { origin: 'https://example.test' }, databases: [], postMessage: message => messages.push(message) };
 vm.runInNewContext(bundle.outputFiles[0].text, { self: scope });
 const send = async (origin, data) => {
  scope.onmessage({ origin, data });
  await new Promise(resolve => setImmediate(resolve));
 };
 await send('https://attacker.test', { id: 1, kind: 'init', userId: 99 });
 assert.deepEqual(scope.databases, []);
 assert.equal(messages.length, 0);
 await send('', { id: 2, kind: 'init', userId: 12 });
 assert.deepEqual(scope.databases, ['idb://lifegen-browser-demo-v1-12']);
 assert.equal(messages.at(-1).id, 2);
 assert.equal(messages.at(-1).result.ready, true);
 await send('https://attacker.test', { id: 3, kind: 'call', method: 'demoLoad', args: [] });
 assert.equal(messages.length, 1);
 await send('https://example.test', { id: 4, kind: 'call', method: 'demoStatus', args: [] });
 assert.equal(messages.at(-1).id, 4);
 assert.equal(messages.at(-1).result.method, 'demoStatus');
 await send('', { id: 5, kind: 'call', method: 'demoStatus', args: [] });
 assert.equal(messages.at(-1).id, 5);
 assert.equal(messages.at(-1).result.method, 'demoStatus');
});
