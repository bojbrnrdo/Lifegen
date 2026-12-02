// Run only against a disposable, migrated, loopback database:
// DEMO_INTEGRATION_DATABASE_URL=... node tests/demo-data-integration.mjs
import assert from 'node:assert/strict';
const url = process.env.DEMO_INTEGRATION_DATABASE_URL;
if (!url || !['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname)) throw Error('A disposable loopback DEMO_INTEGRATION_DATABASE_URL is required.');
if (process.env.NODE_ENV === 'production' || process.env.VERCEL) throw Error('Never run demo integration in production.');
process.env.DATABASE_URL = url;
process.env.DATABASE_DIRECT_URL = url;
process.env.LOCAL_DEMO = 'true';
const { runDomain, query, closePool } = await import('../src/db.js');
try {
 assert.equal((await query('SELECT count(*)::int AS n FROM people WHERE NOT is_demo')).rows[0].n, 0, 'Disposable database must contain no real people');
 await runDomain('demoRemove', [], null, true);
 let result = await runDomain('demoLoad', [], null, true);
 assert.equal(result.people, 24);
 const counts = async () => (await query(`SELECT (SELECT count(*)::int FROM people) AS people,
  (SELECT count(*)::int FROM vip_registrations) AS registrations,
  (SELECT count(*)::int FROM vip_checkins) AS checkins`)).rows[0];
 const initial = await counts();
 assert.equal(initial.registrations, 24);
 assert.ok(initial.checkins > 24);
 assert.equal((await query(`SELECT count(*)::int AS n FROM vip_checkins WHERE status<>'valid' OR extract(dow FROM date_key)<>0`)).rows[0].n, 0);
 await closePool(); // Reconnect: data must be in PostgreSQL, not domain memory.
 assert.deepEqual(await counts(), initial);
 await runDomain('demoLoad', [], null, true);
 assert.deepEqual(await counts(), initial, 'Load is idempotent');
 await query(`INSERT INTO people(id,person_code,first_name,date_registered,is_demo)
  VALUES(999999,'INTEGRATION-REAL-GUARD','Guard sentinel',CURRENT_DATE,false)`);
 try {
  await runDomain('demoRemove', [], null, true);
  assert.deepEqual(await counts(), { people: 1, registrations: 0, checkins: 0 });
  await assert.rejects(runDomain('demoLoad', [], null, true), /mix demo data/);
 } finally {
  await query("DELETE FROM people WHERE id=999999 AND person_code='INTEGRATION-REAL-GUARD'");
 }
 const original = process.env.LOCAL_DEMO;
 process.env.LOCAL_DEMO = 'false';
 try {
  assert.equal((await runDomain('demoStatus')).enabled, false);
  await assert.rejects(runDomain('demoLoad', [], null, true), /isolated local database/);
  await assert.rejects(runDomain('demoRemove', [], null, true), /isolated local database/);
 } finally { process.env.LOCAL_DEMO = original; }
 console.log('PASS: persisted people, registrations, check-ins; reload; idempotency; safe removal; real-data and environment guards.');
} finally { await closePool(); }
