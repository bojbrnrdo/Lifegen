import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { demoStatus } from '../src/demo-data.js';
const source = path => fs.readFileSync(new URL('../'+path, import.meta.url), 'utf8');

test('every migration records its full filename in the ledger', () => {
 for (const file of fs.readdirSync(new URL('../database/', import.meta.url)).filter(f => f.endsWith('.sql'))) {
  assert.ok(source('database/'+file).includes("'"+file.replace(/\.sql$/, '')+"'"), file);
 }
});

test('attendance retirement preserves legacy rows and drains deferred triggers before DDL', () => {
 const sql = source('database/017_vip_only_attendance.sql').replace(/--[^\n]*/g, '');
 for (const table of ['records','audit','services']) {
  assert.match(sql, new RegExp(`ALTER TABLE ${table} RENAME TO legacy_${table}`));
  assert.doesNotMatch(sql, new RegExp(`DROP TABLE(?: IF EXISTS)? ${table}`));
 }
 assert.ok(sql.indexOf('SET CONSTRAINTS ALL IMMEDIATE') < sql.indexOf('ALTER TABLE records'));
 assert.ok(sql.indexOf('SET CONSTRAINTS ALL IMMEDIATE') < sql.indexOf('CREATE INDEX'));
});

test('demo status reports counts without advertising writes in an unconfigured environment', async () => {
 const saved = process.env.LOCAL_DEMO;
 process.env.LOCAL_DEMO = 'false';
 try {
  const result = await demoStatus({ query: async () => ({ rows: [{people:24,real_people:1}] }) });
  assert.equal(result.loaded, true);
  assert.equal(result.enabled, false);
  assert.equal(result.can_load, false);
  assert.match(result.reason, /isolated local database/);
 } finally { if(saved===undefined)delete process.env.LOCAL_DEMO;else process.env.LOCAL_DEMO=saved; }
});

test('demo mutations use SQL transactions rather than the people-only state synchronizer', () => {
 const sql = source('src/demo-data.js');
 assert.match(sql, /return transaction\(async client/);
 assert.match(sql, /INSERT INTO vip_registrations/);
 assert.match(sql, /INSERT INTO vip_checkins/);
 assert.match(sql, /DELETE FROM people WHERE is_demo=true/);
 assert.match(sql, /if \(status.real_people\) throw httpError\(409/);
 assert.match(source('public/admin/js/views/settings.js'), /id="loadDemo"/);
 assert.match(source('public/admin/js/views/settings.js'), /id="removeDemo"/);
});

test('standard Settings omits the duplicate Demo data card since Browser demo mode is present', () => {
 const settings = source('public/admin/js/views/settings.js');
 const mainSettings = settings.slice(0, settings.indexOf('async function renderBrowserDemoSettings'));
 assert.match(mainSettings, /id="enterBrowserDemo"/);
 assert.doesNotMatch(mainSettings, /<h2>Demo data<\/h2>/);
 assert.doesNotMatch(mainSettings, /id="loadDemo"/);
 assert.doesNotMatch(mainSettings, /id="removeDemo"/);
});

test('preview sessions set staff cookie for /admin/demo navigation and preserve fragment handoff', async () => {
 const { setStaffCookie, cookieOptions } = await import('../src/auth.js');
 const saved = { LOCAL_DEMO: process.env.LOCAL_DEMO, HOSTED_PREVIEW: process.env.HOSTED_PREVIEW, NODE_ENV: process.env.NODE_ENV, VERCEL: process.env.VERCEL };
 try {
  process.env.LOCAL_DEMO = 'true'; delete process.env.HOSTED_PREVIEW; process.env.NODE_ENV = 'development'; delete process.env.VERCEL;
  const cookies = [];
  const fakeRes = { cookie: (name, value, opts) => cookies.push({ name, value, opts }) };
  const httpsPreviewReq = { secure: false, get: h => ({ 'x-forwarded-host': '3000-demo.e2b.app', 'x-forwarded-proto': 'https' })[h.toLowerCase()] || '' };
  setStaffCookie(httpsPreviewReq, fakeRes, 'tok-preview-123');
  assert.equal(cookies.length, 1);
  assert.equal(cookies[0].name, 'lg_staff');
  assert.equal(cookies[0].opts.sameSite, 'none');
  assert.equal(cookies[0].opts.secure, true);
  assert.equal(cookies[0].opts.partitioned, true);

  const httpLocalReq = { secure: false, get: h => ({ host: '127.0.0.1:3000' })[h.toLowerCase()] || '' };
  assert.equal(cookieOptions(httpLocalReq).sameSite, 'lax');
  assert.equal(cookieOptions(httpLocalReq).secure, false);

  process.env.LOCAL_DEMO = 'false'; process.env.NODE_ENV = 'production'; process.env.VERCEL = '1';
  const prodReq = { secure: true, get: h => ({ host: 'lifegen.example.com' })[h.toLowerCase()] || '' };
  assert.equal(cookieOptions(prodReq).sameSite, 'lax');
  assert.equal(cookieOptions(prodReq).secure, true);
  assert.equal(cookieOptions(prodReq).partitioned, undefined);
 } finally {
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v;
 }
 assert.match(source('public/admin/js/api.js'), /#preview-session=/);
 assert.match(source('public/admin/js/views/settings.js'), /previewHandoffUrl\('\/admin\/demo','\/lifegroups'\)/);
 assert.match(source('public/admin/js/app.js'), /previewHandoffUrl\('\/admin','\/settings'\)/);
});
