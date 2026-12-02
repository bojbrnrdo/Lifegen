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
