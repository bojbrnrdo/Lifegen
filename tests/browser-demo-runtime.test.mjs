import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { PGlite } from '@electric-sql/pglite';
import { browserDemoPlugin } from '../scripts/build-browser-demo.mjs';

// Run the same migration, domain and tracker code as the worker, with its
// production DB imports substituted, against a brand-new in-memory database.
test('isolated demo hierarchy, assignments, CRUD, export and reset', { timeout: 120_000 }, async t => {
 const dir = await mkdtemp(path.join(os.tmpdir(), 'lifegen-browser-demo-test-'));
 let db;
 try {
  const bundle = path.join(dir, 'runtime.mjs');
  await build({ stdin: { contents: `
   export { initializeDemo, dispatchDemo } from './frontend/demo/runtime.js';
   export { runDomain } from './frontend/demo/db.js';
   export { demoOperation } from './src/demo-data.js';
   export { fillDemoNetworkMembers } from './src/demo-network-members.js';
  `, resolveDir: process.cwd(), sourcefile: 'browser-demo-test-entry.js' }, outfile: bundle, bundle: true,
   platform: 'node', format: 'esm', plugins: [browserDemoPlugin({ browser: false })], logLevel: 'silent' });
  const { initializeDemo, dispatchDemo, runDomain, demoOperation, fillDemoNetworkMembers } = await import(pathToFileURL(bundle).href);
  const call = (method, ...args) => dispatchDemo(method, args);
  db = new PGlite({ parsers: { 20: value => Number(value), 1082: value => value, 1184: value => new Date(value).toISOString() } });
  const setupProgress = [];
  await initializeDemo(db, progress => setupProgress.push(progress));
  assert.ok(setupProgress.length > 1 && setupProgress.at(-1).completed === setupProgress.at(-1).total);
  assert.deepEqual(await call('demoStatus'), { people: 0, networks: 0, cells: 0, loaded: false, enabled: true, can_load: true, reason: null });

  await t.test('domain dispatch rejects inherited or unsupported operations', async () => {
   for (const method of ['constructor', '__proto__', 'toString', 'snapshot', 'deletePerson']) {
    await assert.rejects(runDomain(method), error => error.status === 404, method);
    await assert.rejects(call(method), /not available/, method);
   }
   assert.equal((await call('demoStatus')).people, 0);
  });

  let snapshot, maleCell, maleLeaderCell, anotherLeaderCell, leaderId, memberId;
  await t.test('generates the required complete hierarchy and reports progress', async () => {
   const progress = [];
   const result = await dispatchDemo('demoLoad', [], item => progress.push(item));
   assert.equal(result.created, 864);
   assert.equal(result.conflicts.length, 0);
   assert.ok(progress.some(item => item.phase === 'hierarchy' && item.completed === 24 && item.total === 24));
   assert.ok(progress.some(item => item.phase === 'members' && item.completed === 864 && item.total === 864));
   snapshot = await call('demoExport');
   assert.equal(snapshot.fictional, true);
   const { people, networks, lifegroups: groups, lifegroup_memberships: memberships } = snapshot.data;
   assert.equal(people.length, 1034);
   assert.equal(networks.length, 26);
   assert.equal(groups.length, 170);
   assert.equal(memberships.length, 1032);
   assert.ok(people.every(person => person.is_demo));
   const personById = new Map(people.map(person => [person.id, person]));
   const memberOf = id => memberships.find(m => m.person_id === id && !m.left_at)?.lifegroup_id;
   const roots = networks.filter(n => !n.parent_network_id);
   assert.deepEqual(roots.map(n => personById.get(n.leader_person_id).extras.discipleship_classification).sort(), ['bishop', 'pastora']);
   for (const root of roots) {
    const pastorCell = groups.find(g => g.network_id === root.id && g.leader_person_id === root.leader_person_id);
    assert.ok(pastorCell, 'pastor leadership Cell');
    const children = networks.filter(n => n.parent_network_id === root.id);
    assert.equal(children.length, 12);
    for (const child of children) {
     assert.equal(memberOf(child.leader_person_id), pastorCell.id, 'Network Leader belongs to their pastor Cell');
     const leaderCell = groups.find(g => g.network_id === child.id && g.leader_person_id === child.leader_person_id);
     const cells = groups.filter(g => g.network_id === child.id && g.id !== leaderCell.id);
     assert.equal(cells.length, 6);
     for (const cell of cells) {
      assert.equal(memberOf(cell.leader_person_id), leaderCell.id, 'Cell Leader belongs to their Network Leader Cell');
      assert.equal(memberships.filter(m => m.lifegroup_id === cell.id && !m.left_at).length, 6);
     }
     if (child.gender === 'boys' && !maleCell) {
      maleCell = cells[0]; maleLeaderCell = leaderCell; leaderId = cells[0].leader_person_id;
      memberId = memberships.find(m => m.lifegroup_id === maleCell.id).person_id;
     } else if (child.gender === 'boys' && !anotherLeaderCell) anotherLeaderCell = leaderCell;
    }
   }
  });

  await t.test('repeating fill is idempotent and preserves existing membership', async () => {
   const before = await call('demoExport');
   const result = await call('fillDemoNetworkMembers');
   assert.equal(result.created, 0);
   assert.equal(result.structure_created, false);
   const after = await call('demoExport');
   assert.deepEqual(after.data.lifegroup_memberships, before.data.lifegroup_memberships);
   assert.deepEqual(after.data.people, before.data.people);
  });

  await t.test('local CRUD, search and meeting attendance work and export fictional changes', async () => {
   const created = await call('createPerson', { first_name: 'Sandbox', last_name: 'Example', sex: 'male', status: 'member' });
   assert.ok(created.id);
   const edited = await call('updatePerson', created.id, { first_name: 'Sandbox Edited' });
   assert.equal(edited.first_name, 'Sandbox Edited');
   assert.equal((await call('person', created.id)).is_demo, 1);
   const found = await call('people', { q: 'Sandbox Edited', status: 'all' });
   assert.equal(found.length, 1);
   assert.equal(found[0].id, created.id);
   await call('assignLifegroup', maleCell.id, created.id, { tier: 'new' });
   const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
   const meeting = await call('saveMeeting', maleCell.id, { meeting_date: yesterday, held: true, topic: 'Example', present_ids: [created.id], devotion_ids: [created.id] });
   assert.ok(meeting.id);
   const exported = await call('demoExport');
   assert.equal(exported.data.lifegroup_meetings.length, 1);
   assert.ok(exported.data.lifegroup_meeting_attendance.some(a => a.person_id === created.id && a.present));
   assert.ok(exported.data.people.some(p => p.id === created.id && p.is_demo));
   await call('archivePerson', created.id);
   assert.ok((await call('person', created.id)).archived_at);
   await call('restorePerson', created.id);
   assert.equal((await call('person', created.id)).archived_at, null);
   assert.equal((await call('demoStatus')).people, 1035);
  });

  await t.test('a conflicting leadership assignment is reported and never moved by fill', async () => {
   await call('assignLifegroup', anotherLeaderCell.id, leaderId, { confirm_move: true, tier: 'new' });
   const before = await call('demoExport');
   const beforeActive = before.data.lifegroup_memberships.find(m => m.person_id === leaderId && !m.left_at);
   assert.equal(beforeActive.lifegroup_id, anotherLeaderCell.id);
   const result = await call('demoLoad');
   assert.ok(result.conflicts.some(c => c.person_id === leaderId && c.current_cell_id === anotherLeaderCell.id && c.expected_cell_id === maleLeaderCell.id));
   assert.match(result.message, /need review/);
   const after = await call('demoExport');
   const afterActive = after.data.lifegroup_memberships.find(m => m.person_id === leaderId && !m.left_at);
   assert.equal(afterActive.id, beforeActive.id);
   assert.equal(afterActive.lifegroup_id, anotherLeaderCell.id);
   assert.equal(after.data.lifegroup_memberships.find(m => m.person_id === memberId && !m.left_at).lifegroup_id, maleCell.id);
  });

  await t.test('fill preserves standalone Networks and respects leadership Cell capacity', async () => {
   const before = (await call('demoExport')).data;
   const root = before.networks.find(n => n.gender === 'boys' && !n.parent_network_id);
   const pastorCell = before.lifegroups.find(g => g.network_id === root.id && g.leader_person_id === root.leader_person_id);
   const activeInPastorCell = data => data.lifegroup_memberships.filter(m => m.lifegroup_id === pastorCell.id && !m.left_at);
   const existing = activeInPastorCell(before);
   assert.equal(existing.length, 12);
   assert.ok(existing.filter(m => m.tier === 'solid').length <= 6, 'normal settled-member limit');

   const standaloneLeader = await call('createPerson', { first_name: 'Standalone', last_name: 'Networkleader', sex: 'male', status: 'leader' });
   const standalone = await call('createNetworkStructure', { gender: 'boys', leader_person_id: standaloneLeader.id, cell_leaders: [] });
   await call('setDiscipleshipClassification', standaloneLeader.id, 'network_leader', 'Network Leader');
   const extraLeader = await call('createPerson', { first_name: 'Extra', last_name: 'Networkleader', sex: 'male', status: 'leader' });
   const extra = await call('createNetwork', { name: 'Extra child', gender: 'boys', leader_person_id: extraLeader.id, parent_network_id: root.id });

   const progress = [];
   const result = await dispatchDemo('demoLoad', [], item => progress.push(item));
   assert.ok(result.conflicts.some(c => c.person_id === extraLeader.id && c.reason === 'cell_full' && c.current_cell_id === null && c.expected_cell_id === pastorCell.id));
   const after = (await call('demoExport')).data;
   assert.deepEqual(activeInPastorCell(after), existing, 'the full Cell and its existing assignments remain unchanged');
   assert.equal(after.networks.find(n => n.id === standalone.id).parent_network_id, null, 'standalone was not reparented');
   assert.equal(after.networks.find(n => n.id === extra.id).parent_network_id, root.id);
   assert.ok(!after.lifegroup_memberships.some(m => m.person_id === extraLeader.id && !m.left_at));
   const updates = progress.filter(item => item.phase === 'hierarchy');
   assert.equal(updates.at(-1).completed, 25);
   assert.ok(updates.every(item => item.completed <= item.total && item.total === 25));
   const repeated = await call('demoLoad');
   assert.equal(repeated.created, 0);
   assert.ok(repeated.conflicts.some(c => c.person_id === extraLeader.id && c.reason === 'cell_full'));
  });

  await t.test('unsupported calls fail closed and reset removes dependent data', async () => {
   await assert.rejects(call('system'), /not available/);
   await assert.rejects(call('deletePerson', 1), /not available/);
   assert.equal((await call('demoRemove')).loaded, false);
   const data = (await call('demoExport')).data;
   for (const table of ['people', 'networks', 'lifegroups', 'lifegroup_memberships', 'lifegroup_meetings', 'lifegroup_meeting_attendance']) assert.equal(data[table].length, 0, table);
   assert.equal((await db.query('SELECT count(*)::int AS count FROM audit_log')).rows[0].count, 0);
  });

  await t.test('manual demo hierarchy is fictional, survives reopen, and is reused by fill', async () => {
   const bishop = await call('createPerson', { first_name: 'Manual', last_name: 'Bishop', sex: 'male', status: 'leader' });
   const root = await call('createNetwork', { name: 'Manual Bishop', gender: 'boys', leader_person_id: bishop.id, is_demo: false });
   assert.equal(root.is_demo, true);
   const pastorCell = await call('ensureNetworkLeaderGroup', root.id);
   await call('setDiscipleshipClassification', bishop.id, 'bishop', 'Bishop');

   const leader = await call('createPerson', { first_name: 'Manual', last_name: 'Networkleader', sex: 'male', status: 'leader' });
   const child = await call('createNetworkStructure', { gender: 'boys', leader_person_id: leader.id, cell_leaders: [] });
   assert.equal(child.is_demo, true);
   const linked = await call('updateNetwork', child.id, { parent_network_id: root.id, is_demo: false });
   assert.equal(linked.is_demo, true);
   await call('setDiscipleshipClassification', leader.id, 'network_leader', 'Network Leader');
   const leaderCell = await call('ensureNetworkLeaderGroup', child.id);

   const cellLeader = await call('createPerson', { first_name: 'Manual', last_name: 'Cellleader', sex: 'male', status: 'leader' });
   const cell = await call('createLifegroup', { name: 'Manual Cell', gender: 'boys', network_id: child.id, leader_person_id: cellLeader.id, is_demo: false });
   assert.equal(cell.is_demo, true);
   assert.equal((await call('updateLifegroup', cell.id, { notes: 'Keep this Cell', is_demo: false })).is_demo, true);
   await call('assignLifegroup', leaderCell.lifegroup_id, cellLeader.id, { role: 'member', sex: 'male' });
   await call('setDiscipleshipClassification', cellLeader.id, 'cell_leader', 'Cell Leader');
   const before = (await call('demoExport')).data;
   const membership = before.lifegroup_memberships.find(m => m.person_id === cellLeader.id && !m.left_at);
   assert.equal(membership.lifegroup_id, leaderCell.lifegroup_id);
   assert.ok(before.lifegroups.find(g => g.id === pastorCell.lifegroup_id).is_demo);

   // Repair flags left by an earlier version only in this browser database.
   await db.query('UPDATE networks SET is_demo=false WHERE id=$1', [child.id]);
   await db.query('UPDATE lifegroups SET is_demo=false WHERE id=$1', [cell.id]);
   await initializeDemo(db);
   const reopened = (await call('demoExport')).data;
   assert.ok(reopened.networks.find(n => n.id === child.id).is_demo);
   assert.ok(reopened.lifegroups.find(g => g.id === cell.id).is_demo);

   assert.equal((await call('demoLoad')).created, 864);
   const after = (await call('demoExport')).data;
   assert.equal(after.people.length, 1034);
   assert.equal(after.networks.length, 26);
   assert.equal(after.lifegroups.length, 170);
   assert.equal(after.networks.find(n => n.id === child.id).parent_network_id, root.id);
   assert.ok(after.lifegroups.some(g => g.id === cell.id && g.leader_person_id === cellLeader.id));
   assert.equal(after.lifegroup_memberships.find(m => m.person_id === cellLeader.id && !m.left_at).id, membership.id);
   assert.equal(after.lifegroup_memberships.find(m => m.person_id === leader.id && !m.left_at).lifegroup_id, pastorCell.lifegroup_id);
   await call('demoRemove');
  });

  await t.test('the local server filler preserves existing local-preview seeds and refuses mixed data', async () => {
   // The production pool is substituted by the in-memory adapter above; no
   // connection is made to the placeholder loopback URL used by the guard.
   const keys = ['LOCAL_DEMO', 'DATABASE_URL', 'NODE_ENV', 'VERCEL', 'VERCEL_ENV'];
   const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
   Object.assign(process.env, { LOCAL_DEMO: 'true', DATABASE_URL: 'postgres://postgres@127.0.0.1/lifegen', NODE_ENV: 'test' });
   delete process.env.VERCEL; delete process.env.VERCEL_ENV;
   const actor = { id: 1, role_id: 'admin', display_name: 'Local test administrator' };
   try {
    const seed = await demoOperation('demoLoad', actor);
    assert.equal(seed.people, 24);
    const before = (await call('demoExport')).data;
    assert.equal(before.vip_registrations.length, 24);
    assert.ok(before.vip_checkins.length > 0);
    const filled = await fillDemoNetworkMembers(actor);
    assert.equal(filled.created, 864);
    const after = (await call('demoExport')).data;
    assert.equal(after.people.length, 1058);
    const seededIds = new Set(before.people.map(person => person.id));
    assert.deepEqual(after.people.filter(person => seededIds.has(person.id)), before.people);
    assert.deepEqual(after.vip_registrations, before.vip_registrations);
    assert.deepEqual(after.vip_checkins, before.vip_checkins);
    assert.equal((await fillDemoNetworkMembers(actor)).created, 0);

    await db.query("INSERT INTO people(id,person_code,first_name,last_name,date_registered,is_demo) VALUES(900001,'LOCAL-SENTINEL','Local','Sentinel',CURRENT_DATE,false)");
    const mixed = (await call('demoExport')).data;
    await assert.rejects(fillDemoNetworkMembers(actor), error => error.status === 409 && /non-demo/.test(error.message));
    assert.deepEqual((await call('demoExport')).data, mixed);
   } finally {
    for (const key of keys) saved[key] === undefined ? delete process.env[key] : process.env[key] = saved[key];
   }
  });
 } finally {
  if (db) await db.close();
  await rm(dir, { recursive: true, force: true });
 }
});
