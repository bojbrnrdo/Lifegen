// Real-browser acceptance test. It creates a disposable local PGlite gateway,
// randomized test accounts and a sentinel; it never accepts a database URL.
// Run: CHROME_PATH=/path/to/chrome npm run test:browser-demo
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { access, copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { chromium } from 'playwright-core';
import { ADMIN_ASSET_VERSION } from '../src/admin-assets.js';

const root = process.cwd();
const temp = await mkdtemp(path.join(os.tmpdir(), 'lifegen-demo-browser-'));
const dataDir = path.join(temp, 'postgres');
const vercelOutput = process.env.VERCEL_DEMO_OUTPUT ? path.resolve(process.env.VERCEL_DEMO_OUTPUT) : null;
const password = 'Test-only-' + crypto.randomBytes(16).toString('hex');
let gateway, server, browser, context, closePool, gatewayLog = '';

async function unusedPort() {
 const probe = net.createServer();
 await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
 const port = probe.address().port;
 await new Promise(resolve => probe.close(resolve));
 return port;
}
async function chromePath() {
 const paths = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
 for (const file of paths) { try { await access(file); return file; } catch {} }
 throw new Error('Set CHROME_PATH to a Chrome or Chromium executable.');
}
async function startGateway(port) {
 // The repository gateway is loopback-only and uses a fresh temporary data dir.
 gateway = spawn(process.execPath, ['preview-db/server.mjs'], {
  cwd: root, env: { PATH: process.env.PATH, HOME: temp, PGW_DATA: dataDir, PGW_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
 });
 gateway.stderr.on('data', chunk => { gatewayLog = (gatewayLog + chunk).slice(-4000); });
 await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Local database gateway did not start: ' + gatewayLog)), 30_000);
  gateway.once('error', e => { clearTimeout(timer); reject(e); });
  gateway.once('exit', code => { clearTimeout(timer); reject(new Error('Local gateway exited ' + code + ': ' + gatewayLog)); });
  gateway.stdout.on('data', chunk => { gatewayLog = (gatewayLog + chunk).slice(-4000); if (gatewayLog.includes('wire gateway listening')) { clearTimeout(timer); resolve(); } });
 });
}

async function siteHandler() {
 if (!vercelOutput) {
  const app = (await import('../src/app.js')).default;
  ({ closePool } = await import('../src/db.js'));
  return app;
 }
 // The Vercel output contains filesystem-mapped templates beside the function.
 // Materialize those mappings into a disposable function copy, then import the
 // actual built handler (not the source tree). This is a local simulation, not
 // a substitute for an authenticated deployment/CDN test.
 const config = JSON.parse(await readFile(path.join(vercelOutput, 'config.json'), 'utf8'));
 const functionOutput = path.join(vercelOutput, 'functions/api/index.func');
 const vc = JSON.parse(await readFile(path.join(functionOutput, '.vc-config.json'), 'utf8'));
 const fixture = path.resolve(vercelOutput, '../..'), staged = path.join(temp, 'vercel-function');
 await cp(functionOutput, staged, { recursive: true });
 for (const [destination, source] of Object.entries(vc.filePathMap || {})) {
  const from = path.resolve(fixture, source), to = path.resolve(staged, destination);
  assert.ok(from.startsWith(fixture + path.sep) && to.startsWith(staged + path.sep), 'unsafe Vercel file mapping');
  await mkdir(path.dirname(to), { recursive: true }); await copyFile(from, to);
 }
 const app = (await import(pathToFileURL(path.join(staged, vc.handler)).href)).default;
 ({ closePool } = await import(pathToFileURL(path.join(staged, 'src/db.js')).href));
 const edge = express();
 const filesystem = config.routes.findIndex(route => route.handle === 'filesystem');
 assert.ok(filesystem > 0, 'Vercel static filesystem route is required');
 edge.use((req, res, next) => {
  const pathname = new URL(req.originalUrl, 'https://local.invalid').pathname;
  for (const route of config.routes.slice(0, filesystem)) {
   if (!route.src || !new RegExp(route.src).test(pathname)) continue;
   for (const [key, value] of Object.entries(route.headers || {})) res.setHeader(key, value);
   if (route.continue) continue;
   if (route.status) return res.status(route.status).end();
   if (route.dest === '/api/index') {
    assert.deepEqual(route.transforms, [{ type: 'request.path', op: 'set', args: '/$1' }]);
    return app(req, res, next); // transform preserves this original request path
   }
  }
  next();
 });
 // Pretend files matching these protected paths exist on the CDN. A correct
 // route table reaches Express first even if such a file shadows the URL.
 edge.use((req, res, next) => /^\/(?:api(?:\/.*)?|admin(?:\/demo)?\/?)$/.test(req.path)
  ? res.status(500).send('Protected path reached the simulated static filesystem.') : next());
 edge.use(express.static(path.join(vercelOutput, 'static'), {
  redirect: false, setHeaders: res => res.setHeader('X-Local-CDN-Simulation', '1'),
 }));
 // Do not allow a missing generated asset to succeed by falling back to the
 // ordinary local Express static middleware: Vercel's CDN must contain it.
 edge.use((req, res, next) => /^\/admin\/(?:_assets-|demo-runtime\/)/.test(req.path) ? res.status(404).end() : next());
 edge.use((req, res, next) => {
  const pathname = new URL(req.originalUrl, 'https://local.invalid').pathname;
  const fallback = config.routes.slice(filesystem + 1).find(route => route.dest === '/api/index' && new RegExp(route.src).test(pathname));
  if (!fallback) return res.status(404).end();
  assert.deepEqual(fallback.transforms, [{ type: 'request.path', op: 'set', args: '/$1' }]);
  return app(req, res, next);
 });
 return edge;
}

try {
 // Explicitly override any caller configuration and avoid loading a repository
 // .env file. There is no path from this test to an external database.
 Object.assign(process.env, { NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'production', LOCAL_DEMO: 'false', HOSTED_PREVIEW: 'false', DOTENV_CONFIG_PATH: path.join(temp, 'no-env-file'), DOTENV_CONFIG_QUIET: 'true' });
 const db = new PGlite(dataDir);
 try {
  await db.waitReady;
  for (const file of (await readdir(path.join(root, 'database'))).filter(f => f.endsWith('.sql')).sort()) await db.exec(await readFile(path.join(root, 'database', file), 'utf8'));
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  const hash = `scrypt$32768$${salt}$${digest}`;
  await db.query("INSERT INTO staff_users(id,username,display_name,password_hash,role_id) VALUES (1,'browser-test-admin','Browser Test Admin',$1,'admin'),(2,'browser-test-viewer','Browser Test Viewer',$1,'viewer'),(3,'browser-test-admin-two','Browser Test Admin Two',$1,'admin')", [hash]);
  await db.query("INSERT INTO people(id,person_code,first_name,last_name,full_name,status,date_registered,is_demo) VALUES (900001,'REAL-SENTINEL','Actual','Sentinel','Actual Sentinel','member',CURRENT_DATE,false)");
 } finally { await db.close(); }
 const dbPort = await unusedPort();
 await startGateway(dbPort);
 process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${dbPort}/lifegen`;
 process.env.DATABASE_DIRECT_URL = process.env.DATABASE_URL;
 const app = await siteHandler();
 server = https.createServer({ key: await readFile('tests/fixtures/loopback-test.key'), cert: await readFile('tests/fixtures/loopback-test.crt') }, app).listen(0, '127.0.0.1');
 await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
 const base = `https://127.0.0.1:${server.address().port}`;
 browser = await chromium.launch({ executablePath: await chromePath(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
 context = await browser.newContext({ acceptDownloads: true, ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } });
 const page = await context.newPage();
 const pageErrors = [], demoRequests = [];
 page.on('pageerror', error => pageErrors.push(error.stack));
 page.on('request', req => { if (/^\/admin\/demo\/?$/.test(new URL(page.url()).pathname) && new URL(req.url()).pathname.startsWith('/api/')) demoRequests.push({ path: new URL(req.url()).pathname, referer: req.headers().referer || '' }); });

 if (vercelOutput) {
  // Exercise CDN-first behavior with the generated Vercel route headers and
  // assets. The marker exists only in this local test proxy.
  const assets = [
   [`/admin/_assets-${ADMIN_ASSET_VERSION}/styles.css`, /^text\/css/],
   [`/admin/_assets-${ADMIN_ASSET_VERSION}/js/app.js`, /^(?:text|application)\/javascript/],
   [`/admin/_assets-${ADMIN_ASSET_VERSION}/js/views/settings.js`, /^(?:text|application)\/javascript/],
   ['/admin/demo-runtime/worker.js', /^application\/javascript/],
   ['/admin/demo-runtime/postgres.wasm', /^application\/wasm/],
   ['/admin/demo-runtime/postgres.data', /^application\/octet-stream/],
  ];
  for (const [asset, mime] of assets) {
   const response = await context.request.head(base + asset);
   assert.equal(response.status(), 200, asset);
   assert.equal(response.headers()['x-local-cdn-simulation'], '1', `${asset} did not come from static output`);
   assert.equal(response.headers()['cache-control'], 'no-store', asset);
   assert.equal(response.headers()['x-content-type-options'], 'nosniff', asset);
   assert.match(response.headers()['content-type'], mime, asset);
   if (asset.endsWith('worker.js')) assert.match(response.headers()['content-security-policy'], /'wasm-unsafe-eval'/);
  }
  for (const file of ['devWorkspace.js', 'developer.js']) assert.equal((await context.request.get(base + `/admin/_assets-${ADMIN_ASSET_VERSION}/js/views/${file}`)).status(), 404);
  const admin = await context.request.get(base + '/admin');
  assert.equal(admin.status(), 200); assert.ok(!admin.headers()['x-local-cdn-simulation']);
  assert.match(await admin.text(), new RegExp(`/admin/_assets-${ADMIN_ASSET_VERSION}/js/app\\.js`));
  assert.match(admin.headers()['content-security-policy'], /frame-ancestors 'self'/);
  const tracker = await context.request.get(base + '/?view=tracker', { maxRedirects: 0 });
  assert.equal(tracker.status(), 302); assert.match(tracker.headers().location, /^\/admin#/);
  for (const [file, location] of [['/admin/index.html', '/admin'], ['/youth-welfare/index.html', '/youth-welfare'], ['/checkin/index.html', '/checkin'], ['/lifegen/index.html', '/'], ['/tracker/index.html', '/admin']]) {
   const response = await context.request.get(base + file, { maxRedirects: 0 });
   assert.equal(response.status(), 308, file); assert.equal(response.headers().location, location, file);
  }
  assert.equal((await context.request.get(base + '/lifeide/app.js', { maxRedirects: 0 })).status(), 307);
  const announcement = await context.request.get(base + '/vip-announce/index.html');
  assert.equal(announcement.status(), 200); assert.ok(!announcement.headers()['x-local-cdn-simulation']);
  assert.match(announcement.headers()['content-security-policy'], /nonce-/);
 }

 const login = await context.request.post(base + '/api/auth/login', { headers: { Origin: base }, data: { username: 'browser-test-admin', password } });
 assert.equal(login.status(), 200);
 let { csrf_token: csrf } = await login.json();
 const livePeople = async () => {
  const res = await context.request.post(base + '/api/tracker/people', { headers: { Origin: base, 'X-CSRF-Token': csrf }, data: { args: [{ status: 'all', limit: 2000 }] } });
  assert.equal(res.status(), 200); return res.json();
 };
 assert.equal((await livePeople())[0].person_code, 'REAL-SENTINEL');
 assert.equal((await context.request.post(base + '/api/browser-demo/authorize', { headers: { Origin: base }, data: {} })).status(), 403, 'CSRF is required');
 assert.equal((await context.request.post(base + '/api/browser-demo/authorize', { headers: { Origin: 'https://elsewhere.invalid', 'X-CSRF-Token': csrf }, data: {} })).status(), 403, 'same origin is required');
 const anonymous = await browser.newContext({ ignoreHTTPSErrors: true });
 assert.equal((await anonymous.request.get(base + '/admin/demo')).status(), 401);
 await anonymous.close();
 const viewer = await browser.newContext({ ignoreHTTPSErrors: true });
 const viewerLogin = await viewer.request.post(base + '/api/auth/login', { headers: { Origin: base }, data: { username: 'browser-test-viewer', password } });
 const viewerCsrf = (await viewerLogin.json()).csrf_token;
 assert.equal((await viewer.request.get(base + '/admin/demo')).status(), 403);
 assert.equal((await viewer.request.get(base + '/api/browser-demo/session')).status(), 403);
 assert.equal((await viewer.request.post(base + '/api/browser-demo/authorize', { headers: { Origin: base, 'X-CSRF-Token': viewerCsrf }, data: {} })).status(), 403);
 await viewer.close();

 // A missing worker/asset must surface a recoverable error instead of hanging
 // or falling back to the live API. Retrying after restoring the asset works.
 await page.route('**/admin/demo-runtime/worker.js', route => route.abort());
 const demoPage = await page.goto(base + '/admin/demo#/settings');
 assert.match(demoPage.headers()['content-security-policy'], /'wasm-unsafe-eval'/);
 assert.match(demoPage.headers()['content-security-policy'], /frame-ancestors 'self'/);
 assert.equal(demoPage.headers()['referrer-policy'], 'same-origin');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('could not start'), null, { timeout: 30_000 });
 assert.ok(await page.locator('#loadDemo').isDisabled());
 assert.ok(await page.locator('.demo-mode-banner').isVisible());
 await page.unroute('**/admin/demo-runtime/worker.js');
 await page.click('#clearDemoStorage'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('0 fictional'), null, { timeout: 120_000 });
 // Leaving mid-fill terminates the worker. A reopen sees either the complete
 // transaction or no fill, never a partially committed hierarchy.
 await page.evaluate(() => {
  const listener = e => {
   if (e.detail.phase === 'hierarchy' && e.detail.completed === 1) {
    window.removeEventListener('browser-demo:progress', listener); location.assign('/admin#/settings');
   }
  };
  window.addEventListener('browser-demo:progress', listener);
 });
 await page.click('#loadDemo'); await page.click('[data-ok]');
 await page.waitForURL(url => url.pathname === '/admin', { timeout: 120_000 });
 await page.waitForSelector('#enterBrowserDemo'); await page.click('#enterBrowserDemo');
 await page.goto(base + '/admin/demo#/settings');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts') && !document.querySelector('#loadDemo').disabled, null, { timeout: 120_000 });
 assert.match(await page.locator('#browserDemoCounts').innerText(), /^(0|1,034) fictional/);
 await page.click('#removeDemo'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('0 fictional'), null, { timeout: 120_000 });

 // Manual structure tools in the demo must create fictional records which Fill
 // can reuse. VIP registration is intentionally not offered in this workspace.
 await page.goto(base + '/admin/demo#/lifegroups');
 await page.waitForSelector('#addNew', { timeout: 120_000 });
 await page.click('#addNew');
 assert.equal(await page.locator('#tab-vip').count(), 0);
 await page.click('#tab-pastor');
 const pastorForm = page.locator('[data-form="pastor"]');
 await pastorForm.locator('[name=first_name]').fill('ManualBishop');
 await pastorForm.locator('[name=last_name]').fill('Example');
 await pastorForm.locator('[name=network_gender][value=boys]').check();
 await pastorForm.locator('[data-consent]').check();
 await pastorForm.locator('[type=submit]').click();
 await page.waitForFunction(() => document.querySelector('#tab-network')?.getAttribute('aria-selected') === 'true' || !document.querySelector('[data-form="pastor"] [data-error]')?.hidden, null, { timeout: 120_000 });
 assert.equal(await page.locator('#tab-network').getAttribute('aria-selected'), 'true', await pastorForm.locator('[data-error]').textContent());
 const manualRoot = await page.evaluate(async () => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  const { data } = await api.demoExport();
  const bishop = data.people.find(person => person.first_name === 'ManualBishop');
  const network = data.networks.find(item => item.leader_person_id === bishop?.id);
  const group = data.lifegroups.find(item => item.network_id === network?.id);
  return { bishop, network, group };
 });
 assert.ok(manualRoot.bishop?.is_demo && manualRoot.network?.is_demo && manualRoot.group?.is_demo);
 // The first subordinate Network must be selectable even when the pastor has
 // no existing children. Exercise the real forms all the way to a member.
 const networkForm = page.locator('[data-form="network"]');
 await networkForm.locator('[name=first_name]').fill('ManualNetwork');
 await networkForm.locator('[name=last_name]').fill('Example');
 await networkForm.locator('[name=network_gender][value=boys]').check();
 await networkForm.locator('[data-field=parent]').selectOption(String(manualRoot.network.id));
 // A parent of the other gender cannot remain selected or be submitted.
 await networkForm.locator('[name=network_gender][value=girls]').check();
 assert.equal(await networkForm.locator('[data-field=parent]').inputValue(), '');
 assert.ok(await networkForm.locator(`[data-field=parent] option[value="${manualRoot.network.id}"]`).isDisabled());
 await networkForm.locator('[name=network_gender][value=boys]').check();
 await networkForm.locator('[data-field=parent]').selectOption(String(manualRoot.network.id));
 await networkForm.locator('[data-consent]').check();
 await networkForm.locator('[type=submit]').click();
 await page.waitForFunction(() => document.querySelector('#tab-cell')?.getAttribute('aria-selected') === 'true' || !document.querySelector('[data-form="network"] [data-error]')?.hidden, null, { timeout: 120_000 });
 assert.equal(await page.locator('#tab-cell').getAttribute('aria-selected'), 'true', await networkForm.locator('[data-error]').textContent());
 const manualNetwork = await page.evaluate(async () => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  const { data } = await api.demoExport();
  const person = data.people.find(p => p.first_name === 'ManualNetwork');
  return { person, network: data.networks.find(n => n.leader_person_id === person?.id) };
 });
 assert.ok(manualNetwork.person?.is_demo && manualNetwork.network?.is_demo);
 assert.equal(manualNetwork.network.parent_network_id, manualRoot.network.id);
 await page.click('#tab-network');
 assert.equal(await networkForm.locator(`[data-field=parent] option[value="${manualNetwork.network.id}"]`).count(), 0, 'a subordinate Network cannot become a pastor');
 await page.click('#tab-cell');
 const cellForm = page.locator('[data-form="cell"]');
 assert.equal(await cellForm.locator('[data-field=network]').inputValue(), String(manualNetwork.network.id));
 await cellForm.locator('[name=first_name]').fill('ManualCell');
 await cellForm.locator('[name=last_name]').fill('Example');
 await cellForm.locator('[data-consent]').check(); await cellForm.locator('[type=submit]').click();
 await page.waitForFunction(() => document.querySelector('#tab-member')?.getAttribute('aria-selected') === 'true' || !document.querySelector('[data-form="cell"] [data-error]')?.hidden, null, { timeout: 120_000 });
 assert.equal(await page.locator('#tab-member').getAttribute('aria-selected'), 'true', await cellForm.locator('[data-error]').textContent());
 const memberForm = page.locator('[data-form="member"]');
 assert.equal(await memberForm.locator('[data-field=network]').inputValue(), String(manualNetwork.network.id));
 assert.notEqual(await memberForm.locator('[data-field=cell]').inputValue(), '');
 await memberForm.locator('[name=first_name]').fill('ManualMember');
 await memberForm.locator('[name=last_name]').fill('Example');
 await memberForm.locator('[data-consent]').check(); await memberForm.locator('[type=submit]').click();
 await page.waitForFunction(() => document.body.textContent.includes('Person added to the Cell.') || !document.querySelector('[data-form="member"] [data-error]')?.hidden, null, { timeout: 120_000 });
 assert.ok(await memberForm.locator('[data-error]').isHidden(), await memberForm.locator('[data-error]').textContent());
 const manualHierarchy = await page.evaluate(async () => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  const { data } = await api.demoExport();
  const person = first => data.people.find(p => p.first_name === first);
  const member = person('ManualMember'), cellLeader = person('ManualCell');
  const cell = data.lifegroups.find(g => g.leader_person_id === cellLeader?.id);
  const network = data.networks.find(n => n.leader_person_id === person('ManualNetwork')?.id);
  const team = data.lifegroups.find(g => g.network_id === network?.id && g.leader_person_id === network.leader_person_id);
  const membership = p => data.lifegroup_memberships.find(m => m.person_id === p?.id && !m.left_at);
  return { member, cellLeader, cell, team, networkMembership: membership(person('ManualNetwork')), cellMembership: membership(cellLeader), memberMembership: membership(member) };
 });
 assert.ok(manualHierarchy.member?.is_demo && manualHierarchy.cellLeader?.is_demo && manualHierarchy.cell?.is_demo && manualHierarchy.team?.is_demo);
 assert.equal(manualHierarchy.networkMembership.lifegroup_id, manualRoot.group.id);
 assert.equal(manualHierarchy.cellMembership.lifegroup_id, manualHierarchy.team.id);
 assert.equal(manualHierarchy.memberMembership.lifegroup_id, manualHierarchy.cell.id);
 // Reusing an existing Cell Leader in the same team must retain their
 // membership ID and tier. A conflicting assistant role must not be silently
 // demoted even if existing business rules require that inconsistency be fixed.
 await page.evaluate(async ({ team, person }) => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  await api.assignLifegroup(team, person, { tier: 'solid' });
 }, { team: manualHierarchy.team.id, person: manualHierarchy.cellLeader.id });
 await page.click('#tab-cell');
 await cellForm.locator('[data-existing-wrap] > summary').click();
 await cellForm.locator('[name=existing_person_id]').fill(String(manualHierarchy.cellLeader.id));
 await cellForm.locator('[data-consent]').check();
 await cellForm.locator('[type=submit]').click();
 await page.waitForFunction(() => document.querySelector('#tab-member')?.getAttribute('aria-selected') === 'true' || !document.querySelector('[data-form="cell"] [data-error]')?.hidden, null, { timeout: 120_000 });
 assert.equal(await page.locator('#tab-member').getAttribute('aria-selected'), 'true', await cellForm.locator('[data-error]').textContent());
 const exportMembership = id => page.evaluate(async personId => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  return (await api.demoExport()).data.lifegroup_memberships.find(m => m.person_id === personId && !m.left_at);
 }, id);
 const normalReuse = await exportMembership(manualHierarchy.cellLeader.id);
 assert.equal(normalReuse.id, manualHierarchy.cellMembership.id);
 assert.equal(normalReuse.role, 'member'); assert.equal(normalReuse.tier, 'solid');
 await page.evaluate(async ({ team, person }) => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  await api.assignLifegroup(team, person, { role: 'assistant' });
 }, { team: manualHierarchy.team.id, person: manualHierarchy.cellLeader.id });
 await page.click('#tab-cell');
 await cellForm.locator('[data-existing-wrap]').evaluate(details => { details.open = true; });
 await cellForm.locator('[name=existing_person_id]').fill(String(manualHierarchy.cellLeader.id));
 await cellForm.locator('[data-consent]').check(); await cellForm.locator('[type=submit]').click();
 await page.waitForFunction(() => !document.querySelector('[data-form="cell"] [data-error]')?.hidden, null, { timeout: 120_000 });
 assert.match(await cellForm.locator('[data-error]').innerText(), /may lead only Cells/);
 const roleAfterReuse = await exportMembership(manualHierarchy.cellLeader.id);
 assert.equal(roleAfterReuse.id, normalReuse.id);
 assert.equal(roleAfterReuse.role, 'assistant'); assert.equal(roleAfterReuse.tier, 'solid');
 const livePage = await page.goto(base + '/admin#/settings');
 assert.doesNotMatch(livePage.headers()['content-security-policy'], /wasm-unsafe-eval/);
 assert.equal(livePage.headers()['referrer-policy'], 'no-referrer');
 await page.waitForSelector('#enterBrowserDemo', { timeout: 30_000 });
 await page.click('#enterBrowserDemo');
 await page.waitForSelector('#fillDemoNetworkMembers', { timeout: 120_000 });
 assert.match(await page.locator('.demo-mode-banner').innerText(), /DEMO MODE — fictional data/);
 await page.click('#nav [data-demo-live-public]');
 assert.match(await page.locator('#modalRoot').innerText(), /Registrations there are real/);
 await page.click('#modalRoot [data-cancel]');
 assert.ok(page.url().includes('/admin/demo'));
 // Normal direct fetches lack our custom header. The same-origin Referer guard
 // still blocks them, including direct downloads and public mutations.
 const blocked = await page.evaluate(async () => ({ backup: (await fetch('/api/backup')).status, public: (await fetch('/api/public/config')).status }));
 assert.deepEqual(blocked, { backup: 409, public: 409 });
 assert.ok(demoRequests.some(r => r.path === '/api/backup' && r.referer.includes('/admin/demo')));
 await page.evaluate(() => { window.__demoPhases = []; window.addEventListener('browser-demo:progress', e => window.__demoPhases.push(e.detail.phase)); });
 await page.click('#fillDemoNetworkMembers'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#fillDemoResult')?.textContent.includes('Added 863'), null, { timeout: 120_000 });
 assert.ok((await page.evaluate(() => window.__demoPhases)).includes('hierarchy'));
 assert.ok((await page.evaluate(() => window.__demoPhases)).includes('members'));
 const reused = await page.evaluate(async id => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  const { data } = await api.demoExport();
  return { roots: data.networks.filter(n => !n.parent_network_id).length, network: data.networks.find(n => n.id === id), data };
 }, manualRoot.network.id);
 assert.equal(reused.roots, 2); assert.equal(reused.network.leader_person_id, manualRoot.bishop.id);
 assert.ok(reused.data.networks.some(n => n.id === manualNetwork.network.id && n.parent_network_id === manualRoot.network.id));
 assert.ok(reused.data.lifegroups.some(g => g.id === manualHierarchy.cell.id && g.leader_person_id === manualHierarchy.cellLeader.id));
 assert.equal(reused.data.lifegroup_memberships.find(m => m.person_id === manualHierarchy.member.id && !m.left_at).lifegroup_id, manualHierarchy.cell.id);
 const retainedLeaderMembership = reused.data.lifegroup_memberships.find(m => m.person_id === manualHierarchy.cellLeader.id && !m.left_at);
 assert.equal(retainedLeaderMembership.id, roleAfterReuse.id);
 assert.equal(retainedLeaderMembership.role, 'assistant'); assert.equal(retainedLeaderMembership.tier, 'solid');

 // Ordinary tracker screens and a meeting report use the same local records.
 await page.goto(base + '/admin/demo#/networks/' + manualNetwork.network.id);
 await page.waitForSelector('.network-detail__structure', { timeout: 120_000 });
 assert.match(await page.locator('#main').innerText(), /ManualCell/);
 await page.goto(base + '/admin/demo#/lifegroups/' + manualHierarchy.cell.id);
 await page.waitForSelector('#membersCard', { timeout: 120_000 });
 assert.match(await page.locator('#membersCard').innerText(), /ManualMember/);
 await page.locator('#progressDisclosure > summary').click();
 await page.waitForSelector('#pgReport', { timeout: 120_000 });
 await page.click('#pgReport');
 await page.locator('#mtForm [name=topic]').fill('Fictional test meeting');
 await page.locator(`#mtForm [name=present][value="${manualHierarchy.member.id}"]`).check();
 await page.locator(`#mtForm [name=devotion][value="${manualHierarchy.member.id}"]`).check();
 await page.click('#mtSave');
 await page.waitForFunction(() => document.querySelector('#progressCard')?.textContent.includes('Fictional test meeting'), null, { timeout: 120_000 });
 const meetingSaved = await page.evaluate(async memberId => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  const { data } = await api.demoExport();
  return { meeting: data.lifegroup_meetings.find(m => m.topic === 'Fictional test meeting'), attendance: data.lifegroup_meeting_attendance.find(a => a.person_id === memberId) };
 }, manualHierarchy.member.id);
 assert.equal(meetingSaved.meeting.lifegroup_id, manualHierarchy.cell.id);
 assert.ok(meetingSaved.attendance?.present && meetingSaved.attendance?.devotion);
 await page.click('#nav [data-nav="dashboard"]');
 await page.waitForFunction(() => [...document.querySelectorAll('.dashboard-panel .kpi b')].some(el => el.textContent === '1,034'));
 await page.setViewportSize({ width: 390, height: 844 });
 await page.waitForTimeout(400); // allow the normal responsive sidebar transition to finish
 assert.ok(await page.locator('.demo-mode-banner').isVisible());
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
 assert.ok((await page.locator('#sidebar').boundingBox()).x < -250);
 await page.setViewportSize({ width: 1440, height: 900 });
 await page.click('#nav [data-nav="people"]');
 await page.waitForFunction(() => document.querySelector('#peopleResultCount')?.textContent === '1,034');
 await page.fill('#q', 'Actual Sentinel');
 await page.waitForFunction(() => document.querySelector('#peopleResultCount')?.textContent === '0');
 await page.click('a[href="#/people/new"]');
 await page.fill('#f_first_name', 'Sandbox'); await page.fill('#f_last_name', 'Example');
 await page.click('#personForm button[type=submit]');
 await page.waitForURL(/#\/people\/\d+$/, { timeout: 30_000 });
 await page.waitForSelector('#personDetails');
 await page.click('a[href$="/edit"]');
 await page.fill('#f_first_name', 'Sandbox Edited'); await page.click('#personForm button[type=submit]');
 await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('Sandbox Edited'));
 await page.click('#archiveBtn'); await page.click('[data-ok]');
 await page.waitForSelector('#restoreBtn'); await page.click('#restoreBtn'); await page.waitForSelector('#archiveBtn');
 await page.click('#nav [data-nav="people"]');
 await page.waitForFunction(() => document.querySelector('#peopleResultCount')?.textContent === '1,035');
 const [csv] = await Promise.all([page.waitForEvent('download'), page.click('#exportPeople')]);
 const csvText = await readFile(await csv.path(), 'utf8');
 assert.match(csvText, /Sandbox Edited/); assert.doesNotMatch(csvText, /Actual Sentinel/);

 await page.goto(base + '/admin/demo#/registrations');
 await page.waitForFunction(() => document.querySelector('#main')?.textContent.includes('Not available in the browser demo'));
 assert.ok(await page.locator('.demo-mode-banner').isVisible());
 await page.goto(base + '/admin/demo#/settings');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('1,035'), null, { timeout: 120_000 });
 await page.click('#loadDemo'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#browserDemoResult')?.textContent.includes('already filled'), null, { timeout: 120_000 });
 const second = await context.newPage();
 await second.goto(base + '/admin/demo#/settings');
 await second.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('another tab'), null, { timeout: 30_000 });
 await second.close();

 // Move a demo leader and member through the same worker API used by the UI.
 // Fill must preserve both moves, report the conflicting leadership link, and
 // top up the vacated ordinary Cell rather than rebuilding the existing data.
 const moved = await page.evaluate(async () => {
  const script = document.querySelector('script[type="module"]').src;
  const { api } = await import(new URL('./api.js', script).href);
  const { data } = await api.demoExport();
  const children = data.networks.filter(n => n.gender === 'boys' && n.parent_network_id);
  const [a, b] = children;
  const leaderCell = n => data.lifegroups.find(g => g.network_id === n.id && g.leader_person_id === n.leader_person_id);
  const ordinaryCell = n => data.lifegroups.find(g => g.network_id === n.id && g.leader_person_id !== n.leader_person_id);
  const first = ordinaryCell(a), second = ordinaryCell(b);
  const member = data.lifegroup_memberships.find(m => m.lifegroup_id === first.id && !m.left_at).person_id;
  await api.assignLifegroup(leaderCell(b).id, first.leader_person_id, { confirm_move: true, tier: 'new' });
  await api.assignLifegroup(second.id, member, { confirm_move: true, tier: 'new' });
  return { leader: first.leader_person_id, expected: leaderCell(a).id, destination: leaderCell(b).id, member, memberDestination: second.id };
 });
 await page.click('#loadDemo'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#browserDemoResult')?.textContent.includes('need review'), null, { timeout: 120_000 });
 assert.match(await page.locator('#browserDemoResult').innerText(), new RegExp(`Person #${moved.leader}`));
 const [jsonFile] = await Promise.all([page.waitForEvent('download'), page.click('#exportDemo')]);
 const json = JSON.parse(await readFile(await jsonFile.path(), 'utf8'));
 assert.equal(json.fictional, true); assert.equal(json.data.people.length, 1036);
 assert.equal(json.data.lifegroup_memberships.find(m => m.person_id === moved.leader && !m.left_at).lifegroup_id, moved.destination);
 assert.equal(json.data.lifegroup_memberships.find(m => m.person_id === moved.member && !m.left_at).lifegroup_id, moved.memberDestination);
 assert.ok(!JSON.stringify(json).includes('Actual Sentinel'));

 // Changing accounts in another tab must not expose the previous admin's local
 // records. The stale CSRF token fails, and after reload each account gets its
 // own IndexedDB namespace.
 const switchLogin = await context.request.post(base + '/api/auth/login', { headers: { Origin: base }, data: { username: 'browser-test-admin-two', password } });
 assert.equal(switchLogin.status(), 200);
 const staleStatus = await page.evaluate(async () => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  try { await api.demoStatus(); return 200; } catch (error) { return error.status; }
 });
 assert.equal(staleStatus, 403);
 await page.reload();
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('0 fictional'), null, { timeout: 120_000 });
 const back = await context.request.post(base + '/api/auth/login', { headers: { Origin: base }, data: { username: 'browser-test-admin', password } });
 assert.equal(back.status(), 200); csrf = (await back.json()).csrf_token;
 await page.reload();
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('1,036'), null, { timeout: 120_000 });

 // A separate visitor's public interactions continue to use the live (here,
 // disposable) database, not the admin's local browser demo. Create one test
 // prayer only in this temporary database, then exercise the actual UI action.
 const postResponse = await context.request.post(base + '/api/public/posts', {
  headers: { Origin: base }, data: { type: 'prayer', content: 'Disposable browser prayer', is_anonymous: true },
 });
 assert.equal(postResponse.status(), 201);
 const postId = (await postResponse.json()).id;
 const prayerPath = `/api/public/posts/${postId}/pray`;
 const publicPage = await context.newPage();
 const publicErrors = []; publicPage.on('pageerror', error => publicErrors.push(error.stack));
 await publicPage.goto(base + '/#vip');
 await publicPage.waitForSelector(`.amen-btn[data-amen="${postId}"]`, { timeout: 30_000 });
 assert.equal((await context.request.post(base + prayerPath, { headers: { Origin: base }, data: {} })).status(), 403, 'prayer requires a session and CSRF token');
 const prayerSession = await context.request.get(base + '/api/public/prayer-session');
 assert.equal(prayerSession.status(), 200);
 assert.match(prayerSession.headers()['cache-control'], /no-store/);
 const prayerToken = (await prayerSession.json()).csrf_token;
 const reactor = (await context.cookies(base)).find(cookie => cookie.name === 'lg_reactor');
 assert.ok(reactor?.httpOnly && reactor.secure);
 assert.match(prayerToken, /^[a-f0-9]{64}$/); assert.notEqual(prayerToken, reactor.value);
 assert.equal((await context.request.post(base + prayerPath, { headers: { Origin: base, 'X-Prayer-CSRF-Token': 'wrong' }, data: {} })).status(), 403);
 assert.equal((await context.request.post(base + prayerPath, { headers: { Origin: 'https://elsewhere.invalid', 'X-Prayer-CSRF-Token': prayerToken }, data: {} })).status(), 403);
 const [prayed] = await Promise.all([
  publicPage.waitForResponse(response => new URL(response.url()).pathname === prayerPath && response.request().method() === 'POST', { timeout: 30_000 }),
  publicPage.click(`.amen-btn[data-amen="${postId}"]`),
 ]);
 assert.equal(prayed.status(), 200, await prayed.text());
 assert.equal(prayed.request().headers()['x-prayer-csrf-token'], prayerToken);
 assert.equal((await prayed.json()).prayer_count, 1);
 const repeatedPrayer = await context.request.post(base + prayerPath, { headers: { Origin: base, 'X-Prayer-CSRF-Token': prayerToken }, data: {} });
 assert.equal((await repeatedPrayer.json()).prayer_count, 1, 'repeated reactions remain idempotent');

 // The real public registration form remains live and separate.
 await publicPage.click('#startRegistration');
 await publicPage.fill('#rg-name', 'Public Test Canary');
 await publicPage.selectOption('#rg-gender', 'male');
 await publicPage.fill('#rg-birthdate', '2006-01-01');
 await publicPage.fill('#rg-school', 'Test School');
 await publicPage.check('input[name="rg-attendee-type"][value="vip"]');
 await publicPage.click('#rgNext1');
 await publicPage.fill('#rg-vip-inviter', 'Test Inviter');
 await publicPage.click('#rgNextWelfare');
 await publicPage.check('#rg-consent');
 const [publicResult] = await Promise.all([
  publicPage.waitForResponse(response => new URL(response.url()).pathname === '/api/public/registrations' && response.request().method() === 'POST', { timeout: 30_000 }),
  publicPage.click('#rgSubmit'),
 ]);
 assert.equal(publicResult.status(), 201, await publicResult.text());
 await publicPage.waitForSelector('#reg-success:not([hidden])', { timeout: 30_000 });
 const vip = await (await context.request.get(base + '/api/public/vip')).json();
 assert.ok(vip.registered && vip.csrf_token);
 assert.equal((await context.request.post(base + '/api/public/checkins', { headers: { Origin: base }, data: {} })).status(), 403, 'VIP check-in requires CSRF');
 assert.equal((await context.request.post(base + '/api/public/checkins', { headers: { Origin: base, 'X-CSRF-Token': 'wrong' }, data: {} })).status(), 403);
 assert.equal((await context.request.post(base + '/api/public/checkins', { headers: { Origin: 'https://elsewhere.invalid', 'X-CSRF-Token': vip.csrf_token }, data: {} })).status(), 403);
 const vipCheckin = await context.request.post(base + '/api/public/checkins', { headers: { Origin: base, 'X-CSRF-Token': vip.csrf_token }, data: {} });
 assert.ok([200, 400].includes(vipCheckin.status()), 'valid VIP CSRF reaches the Sunday check-in rule');
 assert.deepEqual(publicErrors, []);
 await publicPage.close();
 const live = await livePeople();
 assert.equal(live.length, 2); assert.ok(live.some(p => p.person_code === 'REAL-SENTINEL'));
 assert.ok(live.some(p => p.full_name === 'Public Test Canary')); assert.ok(!live.some(p => p.first_name === 'Sandbox Edited'));

 await page.locator('.demo-mode-banner a').click();
 await page.waitForSelector('#enterBrowserDemo'); assert.equal(await page.locator('.demo-mode-banner').count(), 0);
 await page.click('#enterBrowserDemo');
 await page.goto(base + '/admin/demo#/settings');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('1,036'), null, { timeout: 120_000 });
 await page.click('#removeDemo'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('0 fictional'), null, { timeout: 120_000 });
 assert.ok(await page.locator('#removeDemo').isEnabled()); assert.ok(await page.locator('#exportDemo').isEnabled());
 // Recovery must delete an existing non-empty demo database, not merely reopen
 // the same data after an initialization failure.
 await page.click('#loadDemo'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('1,034'), null, { timeout: 120_000 });
 // A manually added 13th child must be reported as unassigned, not pushed
 // beyond the pastor Cell's capacity or rendered as a broken Cell #null link.
 const fullCellPerson = await page.evaluate(async () => {
  const { api } = await import(new URL('./api.js', document.querySelector('script[type="module"]').src).href);
  const { data } = await api.demoExport();
  const root = data.networks.find(n => n.gender === 'boys' && !n.parent_network_id);
  const person = await api.createPerson({ first_name: 'FullCell', last_name: 'Example', sex: 'male', status: 'leader' });
  await api.createNetwork({ name: 'Extra child Network', gender: 'boys', leader_person_id: person.id, parent_network_id: root.id });
  return person.id;
 });
 await page.click('#loadDemo'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#browserDemoResult')?.textContent.includes('is full'), null, { timeout: 120_000 });
 assert.match(await page.locator('#browserDemoResult').innerText(), new RegExp(`Person #${fullCellPerson}.*is full`));
 assert.doesNotMatch(await page.locator('#browserDemoResult').innerText(), /Cell #null/);
 await page.route('**/admin/demo-runtime/worker.js', route => route.abort());
 await page.reload();
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('could not start'), null, { timeout: 30_000 });
 await page.unroute('**/admin/demo-runtime/worker.js');
 await page.click('#clearDemoStorage'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('#browserDemoCounts')?.textContent.includes('0 fictional'), null, { timeout: 120_000 });
 assert.deepEqual((await livePeople()).map(p => p.person_code).sort(), live.map(p => p.person_code).sort());
 const logout = await context.request.post(base + '/api/auth/logout', { headers: { Origin: base, 'X-CSRF-Token': csrf }, data: {} });
 assert.equal(logout.status(), 200);
 await page.click('#loadDemo'); await page.click('[data-ok]');
 await page.waitForFunction(() => document.querySelector('.demo-mode-banner') && document.body.textContent.includes('sign in'), null, { timeout: 30_000 });
 assert.deepEqual(demoRequests.filter(r => !['/api/browser-demo/session', '/api/browser-demo/authorize', '/api/backup', '/api/public/config'].includes(r.path)), []);
 assert.deepEqual(pageErrors, []);
 console.log(`PASS: ${vercelOutput ? 'local Vercel-output simulation' : 'local app'}, admin/VIP/prayer CSRF and origin checks, manual hierarchy and attendance, full fill/repeat, CRUD, export, assignment preservation, public registration, multi-tab locking, reset, mobile and session expiry.`);
} finally {
 await context?.close(); await browser?.close();
 if (server) await new Promise(resolve => server.close(resolve));
 if (closePool) await closePool();
 if (gateway && gateway.exitCode === null) {
  await new Promise(resolve => { gateway.once('exit', resolve); gateway.kill('SIGTERM'); });
 }
 await rm(temp, { recursive: true, force: true });
}
