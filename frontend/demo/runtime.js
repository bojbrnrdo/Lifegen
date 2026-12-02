// The same Lifegroup and People business rules as the server, but bundled with
// the browser-only database adapter. No demo operation has a network DB client.
import migrations from 'virtual:demo-migrations';
import { query, transaction, useDatabase, runDomain } from './db.js';
import { handleLifegroupMethod } from '../../src/lifegroups.js';
import { peopleList, peopleSearch, dashboardRead } from '../../src/read-model.js';
import { fillDemoNetworkMembersInTransaction } from '../../src/demo-network-members.js';
import { resolveLeaderScope } from '../../src/leader-scope.js';

const actor = Object.freeze({ id: 1, role_id: 'admin', display_name: 'Demo administrator' });
const domainReads = new Set(['person', 'duplicates']);
const domainWrites = new Set(['createPerson', 'updatePerson', 'archivePerson', 'restorePerson', 'setPersonStatus']);
const trackerMethods = new Set([
 'lifegroupOverview','lifegroups','lifegroupOptions','lifegroupNeeds','lifegroupPeopleIndex','lifegroupRecommend',
 'vipAssignmentPolicy','saveVipAssignmentPolicy','lifegroup','lifegroupProgress','progressOverview','networkCalendar',
 'networks','network','createLifegroup','updateLifegroup','deleteLifegroup','removeNetworkFromTree',
 'removeCellLeaderFromTree','removeMemberFromTree','assignLifegroup','autoAssignLifegroup','leaveLifegroup','setTier',
 'setDiscipleshipClassification','createNetworkStructure','createNetwork','updateNetwork','deleteNetwork',
 'ensureNetworkLeaderGroup','saveMeeting','deleteMeeting'
]);
let instance;

export async function initializeDemo(db, onProgress = () => {}) {
 instance = db; useDatabase(db); await db.waitReady;
 for (let i = 0; i < migrations.length; i++) {
  const [file, sql] = migrations[i];
  onProgress({ phase: 'setup', completed: i, total: migrations.length });
  const exists = (await db.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present")).rows[0].present;
  const version = file.replace(/\.sql$/, '');
  if (exists && (await db.query('SELECT 1 FROM schema_migrations WHERE version=$1', [version])).rows.length) continue;
  await db.exec(sql);
 }
 // Every record in this database is fictional. Business methods that create
 // leadership structures without an explicit is_demo value must use the local
 // default, and structures created by older demo versions need the same flag so
 // a later Fill can reuse them instead of creating duplicates. This runs only
 // against the browser PGlite instance, never against the server database.
 await db.exec(`ALTER TABLE networks ALTER COLUMN is_demo SET DEFAULT true;
  ALTER TABLE lifegroups ALTER COLUMN is_demo SET DEFAULT true;
  UPDATE networks SET is_demo=true WHERE is_demo IS NOT TRUE;
  UPDATE lifegroups SET is_demo=true WHERE is_demo IS NOT TRUE;`);
 // This is a non-login placeholder inside the browser database only. The real
 // account/session is checked by the server and is never copied into this DB.
 await db.query("INSERT INTO staff_users(id,username,display_name,password_hash,role_id) VALUES(1,'browser-demo-stub','Demo administrator','!no-login!','admin') ON CONFLICT(id) DO NOTHING");
 onProgress({ phase: 'setup', completed: migrations.length, total: migrations.length });
}

export async function demoStatus() {
 const { rows: [r] } = await query(`SELECT (SELECT count(*)::int FROM people) AS people,
  (SELECT count(*)::int FROM networks) AS networks,
  (SELECT count(*)::int FROM lifegroups) AS cells`);
 return { ...r, loaded: r.people > 0 || r.networks > 0 || r.cells > 0, enabled: true, can_load: true, reason: null };
}

export async function dispatchDemo(method, args = [], onProgress = () => {}) {
 if (!instance) throw new Error('The browser demo is not ready.');
 if (!Array.isArray(args) || args.length > 6) throw new Error('Invalid demo operation.');
 if (method === 'demoStatus') return demoStatus();
 if (method === 'demoExport') {
  const tables = ['people','networks','lifegroups','lifegroup_memberships','lifegroup_meetings','lifegroup_meeting_attendance','vip_registrations','vip_checkins','calendar_events','community_posts','settings'];
  const data = {};
  for (const table of tables) data[table] = (await query(`SELECT * FROM "${table}"`)).rows;
  return { format: 'lifegen-browser-demo-v1', fictional: true, exported_at: new Date().toISOString(), data };
 }
 if (method === 'demoRemove') {
  // DROP is deliberately confined to the in-browser WASM database. This adapter
  // cannot connect to Supabase. Recreate every object, so meetings, attendance,
  // assignments and any other dependent demo records cannot survive a reset.
  onProgress({ phase: 'reset', completed: 0, total: 1 });
  await instance.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await initializeDemo(instance, onProgress);
  onProgress({ phase: 'reset', completed: 1, total: 1 });
  return { ...await demoStatus(), message: 'All browser demo data and dependent records removed.' };
 }
 if (method === 'demoLoad' || method === 'fillDemoNetworkMembers') {
  const result = await transaction(client => fillDemoNetworkMembersInTransaction(client, actor, { onProgress }));
  return { ...await demoStatus(), ...result, message: result.conflicts?.length
   ? `Demo filled; ${result.conflicts.length} leadership link(s) need review. Existing assignments were not moved.`
   : result.created || result.structure_created ? 'Fictional hierarchy filled.' : 'The fictional hierarchy is already filled.' };
 }
 if (method === 'dashboard') return dashboardRead();
 if (method === 'people') return peopleList(args[0] || {});
 if (method === 'search') return peopleSearch(args[0], args[1] || {});
 if (method === 'leaderScope') return resolveLeaderScope({ query }, actor);
 if (domainReads.has(method) || domainWrites.has(method)) return runDomain(method, args, actor, domainWrites.has(method));
 if (trackerMethods.has(method)) {
  // The shared validation defaults explicit Network/Cell saves to live data.
  // Override that default only in this isolated browser runtime; the server's
  // business rules and live records are unaffected.
  const demoArgs = [...args];
  if (method === 'createNetwork' || method === 'createLifegroup') demoArgs[0] = { ...(args[0] || {}), is_demo: true };
  if (method === 'updateNetwork' || method === 'updateLifegroup') demoArgs[1] = { ...(args[1] || {}), is_demo: true };
  const result = await handleLifegroupMethod(method, demoArgs, actor);
  if (result !== undefined) return result;
 }
 throw Object.assign(new Error('This feature is not available in the browser-only demo. No live data was changed.'), { status: 403 });
}
