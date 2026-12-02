import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { demoNetworkMembersEnabled, assertDemoOnlyDatabase } from '../src/demo-network-members.js';
import { demoNameAllocator } from '../src/demo-member-names.js';

const local = { LOCAL_DEMO: 'true', DATABASE_URL: 'postgres://postgres@127.0.0.1:5433/lifegen' };
test('network demo tools only allow a local non-production database', () => {
  assert.equal(demoNetworkMembersEnabled(local), true);
  assert.equal(demoNetworkMembersEnabled({ ...local, DATABASE_URL: 'postgres://postgres@localhost/lifegen' }), true);
  assert.equal(demoNetworkMembersEnabled({ ...local, DATABASE_URL: 'postgres://postgres@[::1]/lifegen' }), true);
  for (const env of [
    { ...local, LOCAL_DEMO: 'false' },
    { ...local, NODE_ENV: 'production' },
    { ...local, VERCEL: '1' },
    { ...local, VERCEL_ENV: 'production' },
    { ...local, DATABASE_URL: 'postgres://postgres@example.com/lifegen' },
    { ...local, DATABASE_URL: 'invalid' },
    { ...local, DATABASE_URL: '' },
  ]) assert.equal(demoNetworkMembersEnabled(env), false);
});

test('the local server filler accepts only empty or explicitly demo-owned records', async () => {
  // A nullable column simulates an older or incomplete local schema: unknown
  // ownership must never be treated as permission to fill a database.
  const db = new PGlite();
  try {
    await db.exec('CREATE TABLE people(id serial, is_demo boolean); CREATE TABLE networks(id serial, is_demo boolean); CREATE TABLE lifegroups(id serial, is_demo boolean);');
    await assert.doesNotReject(assertDemoOnlyDatabase(db));
    for (const table of ['people', 'networks', 'lifegroups']) {
      await db.query(`INSERT INTO ${table}(is_demo) VALUES (true)`);
      await assert.doesNotReject(assertDemoOnlyDatabase(db));
      for (const value of [false, null]) {
        await db.query(`INSERT INTO ${table}(is_demo) VALUES ($1)`, [value]);
        const before = (await db.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
        await assert.rejects(assertDemoOnlyDatabase(db), error => error.status === 409 && /non-demo/.test(error.message));
        assert.deepEqual((await db.query(`SELECT * FROM ${table} ORDER BY id`)).rows, before);
        await db.query(`DELETE FROM ${table} WHERE is_demo IS NOT TRUE`);
      }
    }
    await assert.doesNotReject(assertDemoOnlyDatabase(db));
  } finally { await db.close(); }
});

test('demo members receive distinct realistic first and last names', () => {
  const allocate = demoNameAllocator([{first_name: 'miguel', last_name: 'REYES'}, {first_name: 'angela', last_name: 'reyes'}]);
  const seen = new Set(['miguel reyes', 'angela reyes']);
  for (let i = 0; i < 800; i++) {
    const { first, last } = allocate(i % 2 ? 'girls' : 'boys');
    assert.match(first, /^[A-Za-z ]+$/);
    assert.match(last, /^[A-Za-z ]+$/);
    const full = `${first} ${last}`.toLowerCase();
    assert.ok(!seen.has(full), `Duplicate name: ${full}`);
    seen.add(full);
  }
});

test('full demo hierarchy has two pastors, twelve Networks each, six Cells per Network and six members per Cell', async () => {
  const { DEMO_HIERARCHY } = await import('../src/demo-hierarchy.js');
  assert.deepEqual(DEMO_HIERARCHY, {networksPerPastor:12,cellsPerNetwork:6,membersPerCell:6});
  assert.equal(2 * DEMO_HIERARCHY.networksPerPastor * DEMO_HIERARCHY.cellsPerNetwork, 144);
  assert.equal(2 * DEMO_HIERARCHY.networksPerPastor * DEMO_HIERARCHY.cellsPerNetwork * DEMO_HIERARCHY.membersPerCell, 864);
});
