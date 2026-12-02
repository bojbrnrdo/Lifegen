import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { ADMIN_ASSET_VERSION } from '../src/admin-assets.js';

const output = process.env.VERCEL_DEMO_OUTPUT && path.resolve(process.env.VERCEL_DEMO_OUTPUT);
const source = path.resolve(import.meta.dirname, '..');
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

// These checks run even without a Vercel CLI installation.
test('the release configuration builds static output and never migrates a database', () => {
 const config = readJson(path.join(source, 'vercel.json'));
 const pkg = readJson(path.join(source, 'package.json'));
 assert.equal(config.framework, null);
 assert.equal(config.outputDirectory, 'public');
 assert.equal(config.buildCommand, 'npm run build');
 assert.equal(pkg.engines.node, '22.x');
 assert.doesNotMatch(pkg.scripts.build, /migrat|db:|supabase/i);
 assert.ok(!pkg.scripts.prebuild && !pkg.scripts.postbuild, 'implicit npm build hooks must not alter the database');
 assert.ok(config.functions['api/index.js']);
 assert.ok(config.routes.some(route => route.handle === 'filesystem'));
});

function filesUnder(dir, prefix = '') {
 if (!existsSync(dir)) return [];
 return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const name = path.join(prefix, entry.name), full = path.join(dir, entry.name);
  return entry.isDirectory() ? filesUnder(full, name) : entry.isFile() ? [name] : [];
 });
}
function matchingHeaders(routes, requestPath) {
 const headers = {};
 for (const route of routes) if (route.continue && route.headers && new RegExp(route.src).test(requestPath)) {
  for (const [key, value] of Object.entries(route.headers)) headers[key.toLowerCase()] = value;
 }
 return headers;
}

test('a clean local Vercel build contains the protected routes, CDN assets and bounded function', { skip: !output && 'Set VERCEL_DEMO_OUTPUT after building the disposable fixture' }, () => {
 const config = readJson(path.join(output, 'config.json'));
 const staticDir = path.join(output, 'static');
 const fn = path.join(output, 'functions/api/index.func');
 const vc = readJson(path.join(fn, '.vc-config.json'));
 const fixture = path.resolve(output, '../..');
 assert.equal(vc.handler, 'api/index.js');
 assert.equal(vc.runtime, 'nodejs22.x');
 assert.equal(vc.maxDuration, 60);
 assert.ok(existsSync(path.join(fn, 'src/app.js')));
 for (const page of ['admin', 'lifegen', 'youth-welfare', 'vip-announce', 'checkin']) {
  const file = `public/${page}/index.html`;
  const mapped = vc.filePathMap?.[file];
  assert.ok(existsSync(path.join(fn, file)) || (mapped && existsSync(path.join(fixture, mapped))), `Missing function template ${file}`);
 }

 const versioned = `admin/_assets-${ADMIN_ASSET_VERSION}`;
 for (const file of filesUnder(path.join(source, 'public/admin/js'))) {
  if (['devWorkspace.js', 'developer.js'].includes(path.basename(file))) continue;
  assert.deepEqual(readFileSync(path.join(staticDir, versioned, 'js', file)), readFileSync(path.join(source, 'public/admin/js', file)), file);
 }
 assert.deepEqual(readFileSync(path.join(staticDir, versioned, 'styles.css')), readFileSync(path.join(source, 'public/admin/styles.css')));
 for (const file of ['devWorkspace.js', 'developer.js']) assert.ok(!existsSync(path.join(staticDir, versioned, 'js/views', file)));
 for (const file of ['worker.js', 'postgres.wasm', 'postgres.data']) {
  assert.ok(statSync(path.join(staticDir, 'admin/demo-runtime', file)).size > 100_000, `Missing demo runtime ${file}`);
 }
 assert.ok(existsSync(path.join(staticDir, 'brand/videos/carlo-yarte-testimony.mp4')), 'existing video must remain on the CDN');
 assert.ok(!existsSync(path.join(staticDir, 'admin/demo/index.html')), 'static demo page could bypass server authorization');
 assert.ok(!existsSync(path.join(staticDir, 'admin/demo.html')), 'static demo page could bypass server authorization');

 // Public media and browser runtime files are CDN-only; otherwise these large
 // files unnecessarily approach the function's uncompressed deployment limit.
 const functionFiles = [...filesUnder(fn), ...Object.keys(vc.filePathMap || {})].map(file => file.replaceAll('\\', '/'));
 for (const prefix of ['public/brand/videos/', 'public/admin/demo-runtime/', 'public/admin/_assets-']) {
  assert.ok(!functionFiles.some(file => file.startsWith(prefix)), `CDN-only files leaked into function: ${prefix}`);
 }
 let bytes = filesUnder(fn).reduce((sum, file) => sum + statSync(path.join(fn, file)).size, 0);
 for (const file of Object.values(vc.filePathMap || {})) {
  const absolute = path.resolve(fixture, file);
  assert.ok(absolute.startsWith(fixture + path.sep) && existsSync(absolute), `Invalid function file mapping: ${file}`);
  bytes += statSync(absolute).size;
 }
 assert.ok(bytes < 100 * 1024 * 1024, `Function is unexpectedly large: ${(bytes / 1024 / 1024).toFixed(1)} MiB`);

 const filesystem = config.routes.findIndex(route => route.handle === 'filesystem');
 assert.ok(filesystem > 0);
 const firstTerminal = requestPath => config.routes.slice(0, filesystem).find(r => r.src && !r.continue && new RegExp(r.src).test(requestPath));
 for (const requestPath of ['/', '/admin', '/admin/', '/admin/demo', '/admin/demo/', '/api', '/api/auth/status', '/api/browser-demo/session', '/api/browser-demo/authorize', '/api/public/registrations', '/youth-welfare', '/vip-announce/index.html', '/checkin', '/lifegen/index.html', '/tracker/index.html']) {
  const route = firstTerminal(requestPath);
  assert.equal(route?.dest, '/api/index', `${requestPath} must reach Express before static files`);
  assert.deepEqual(route.transforms, [{ type: 'request.path', op: 'set', args: '/$1' }]);
  assert.equal('/' + requestPath.match(new RegExp(route.src))[1], requestPath, 'the transform must restore the complete original path');
 }
 for (const [requestPath, location] of [['/admin/index.html', '/admin'], ['/youth-welfare/index.html', '/youth-welfare'], ['/checkin/index.html', '/checkin']]) {
  const route = firstTerminal(requestPath);
  assert.equal(route?.status, 308, `${requestPath} must redirect before static files`);
  assert.equal(route.headers.Location, location);
 }
 const fallback = config.routes.slice(filesystem + 1).find(route => route.dest === '/api/index');
 assert.deepEqual(fallback?.transforms, [{ type: 'request.path', op: 'set', args: '/$1' }]);
 assert.equal('/' + '/unknown/path'.match(new RegExp(fallback.src))[1], '/unknown/path');
 for (const requestPath of [`/${versioned}/js/app.js`, `/${versioned}/js/api.js`, '/admin/reference-layout.css', '/admin/demo-runtime/worker.js', '/admin/demo-runtime/postgres.wasm', '/admin/demo-runtime/postgres.data']) {
  assert.ok(!firstTerminal(requestPath), `${requestPath} should be served by the CDN`);
  const headers = matchingHeaders(config.routes, requestPath);
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(headers['x-content-type-options'], 'nosniff');
 }
 const worker = matchingHeaders(config.routes, '/admin/demo-runtime/worker.js');
 assert.match(worker['content-type'], /^application\/javascript/);
 assert.match(worker['content-security-policy'], /'wasm-unsafe-eval'/);
 assert.match(worker['content-security-policy'], /connect-src 'self'/);
 assert.equal(matchingHeaders(config.routes, '/admin/demo-runtime/postgres.wasm')['content-type'], 'application/wasm');
 assert.equal(matchingHeaders(config.routes, '/admin/demo-runtime/postgres.data')['content-type'], 'application/octet-stream');
});
