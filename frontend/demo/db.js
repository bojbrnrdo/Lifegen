// Browser-only adapter. This module is bundled into the demo worker in place of
// src/db.js. It has no PostgreSQL network driver, credentials, or server URL.
import { domain, domainContext, DEFAULT_SETTINGS, httpError } from '../../src/domain.js';

let database;
const columnCache = new Map();
export function useDatabase(db) { database = db; columnCache.clear(); }
function db() { if (!database) throw new Error('The browser demo database is not ready.'); return database; }
function pgResult(result) { return { ...result, rowCount: result.affectedRows ?? result.rows?.length ?? 0 }; }
export async function query(text, params = []) { return pgResult(await db().query(text, params)); }
export async function transaction(fn, { write = true, dryRun = false } = {}) {
 if (dryRun) throw new Error('Dry-run transactions are not supported in the browser demo.');
 return db().transaction(async raw => {
  const client = { query: async (text, params = []) => pgResult(await raw.query(text, params)) };
  const result = await fn(client);
  if (write) await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  return result;
 });
}
export async function allocateId(client, entity) {
 const { rows } = await client.query('UPDATE id_counters SET last_id=last_id+1 WHERE entity=$1 RETURNING last_id', [entity]);
 if (!rows[0]) throw new Error('Unknown demo ID counter.');
 return rows[0].last_id;
}
export async function logAction(client, actor, entity, id, action, details = {}) {
 await client.query('INSERT INTO audit_log(actor_id,actor_name,entity,entity_id,action,details) VALUES($1,$2,$3,$4,$5,$6)',
  [actor?.id || null, actor?.display_name || 'Demo administrator', entity, id == null ? null : String(id), action, JSON.stringify(details)]);
}

async function columns(client, table) {
 if (!columnCache.has(table)) {
  const { rows } = await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [table]);
  if (!rows.length) throw httpError(503, 'The local demo schema is missing. Reset the browser demo and try again.');
  columnCache.set(table, rows.map(r => r.column_name));
 }
 return columnCache.get(table);
}
const inflate = row => {
 const r = { ...(row.extras || {}), ...row }; delete r.extras;
 for (const k of ['is_demo', 'is_active']) if (k in r) r[k] = r[k] ? 1 : 0;
 return r;
};
export async function loadState(client, { includeVipRegistrations = false } = {}) {
 const data = { version: 2, settings: { ...DEFAULT_SETTINGS }, seq: {} };
 data.people = (await client.query('SELECT * FROM people ORDER BY id')).rows.map(inflate);
 for (const r of (await client.query('SELECT key,value FROM settings')).rows) data.settings[r.key] = r.value;
 for (const r of (await client.query('SELECT entity,last_id FROM id_counters')).rows) data.seq[r.entity] = r.last_id;
 data.seq.people = Math.max(data.seq.people || 0, ...data.people.map(p => p.id), 0);
 data.vip_registrations = includeVipRegistrations ? (await client.query('SELECT id,person_id,review_status,created_at FROM vip_registrations ORDER BY id')).rows : [];
 data.vip_checkins = includeVipRegistrations ? (await client.query('SELECT * FROM vip_checkins ORDER BY id')).rows : [];
 return data;
}
const defaults = { people: { last_name: '', status: 'first_timer', registration_source: 'staff' } };
function packRow(row, cols, table) {
 const out = {}, known = new Set(cols), extras = { ...(row.extras || {}) };
 for (const [k, v] of Object.entries(row)) if (!known.has(k)) extras[k] = v;
 for (const c of cols) {
  if (c === 'extras') { out[c] = extras; continue; }
  let v = row[c];
  if (v === undefined) {
   if (c === 'is_active') v = true;
   else if (c === 'is_demo') v = true;
   else if (['created_at', 'updated_at', 'recorded_at'].includes(c)) v = new Date().toISOString();
   else v = defaults[table]?.[c] ?? null;
  }
  if (['is_demo', 'is_active'].includes(c)) v = Boolean(v);
  out[c] = v;
 }
 // All manual records in this offline workspace are demo records as well.
 if (table === 'people') out.is_demo = true;
 return out;
}
async function upsertRows(client, table, rows) {
 if (!rows.length) return;
 const cols = await columns(client, table), names = cols.map(c => `"${c}"`).join(',');
 const updates = cols.filter(c => c !== 'id').map(c => `"${c}"=EXCLUDED."${c}"`).join(',');
 for (let i = 0; i < rows.length; i += 200) {
  const batch = rows.slice(i, i + 200).map(r => packRow(r, cols, table));
  await client.query(`INSERT INTO "${table}" (${names}) SELECT ${names} FROM jsonb_populate_recordset(NULL::"${table}",$1::jsonb) ON CONFLICT(id) DO UPDATE SET ${updates}`, [JSON.stringify(batch)]);
 }
}
async function flushState(client, before, after, actor) {
 const retained = new Set(after.people.map(p => p.id));
 if (before.people.some(p => !retained.has(p.id))) throw httpError(409, 'Archive people rather than permanently deleting them.');
 const old = new Map(before.people.map(p => [p.id, p]));
 const changed = after.people.filter(p => JSON.stringify(p) !== JSON.stringify(old.get(p.id)));
 await upsertRows(client, 'people', changed);
 for (const p of changed) await logAction(client, actor, 'people', p.id, old.has(p.id) ? 'update' : 'create');
 for (const [key, value] of Object.entries(after.settings)) if (JSON.stringify(value) !== JSON.stringify(before.settings[key])) {
  await client.query('INSERT INTO settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', [key, JSON.stringify(value)]);
  await logAction(client, actor, 'settings', key, 'update');
 }
 for (const [entity, n] of Object.entries(after.seq)) if (n !== (before.seq[entity] || 0))
  await client.query('INSERT INTO id_counters(entity,last_id) VALUES($1,$2) ON CONFLICT(entity) DO UPDATE SET last_id=GREATEST(id_counters.last_id,EXCLUDED.last_id)', [entity, n]);
}
export async function withState(fn, { actor = null, write = false } = {}) {
 return transaction(async client => {
  const data = await loadState(client, { includeVipRegistrations: true });
  let persisted = structuredClone(data);
  const context = { data, client, actor, dirty: false, flushed: false, flush: async () => {
   await flushState(client, persisted, data, actor); persisted = structuredClone(data); context.flushed = true;
  } };
  const result = await domainContext.run(context, () => fn({ data, client, context }));
  if (write) await context.flush();
  else if (context.dirty) throw new Error('A read operation attempted to change the demo data.');
  return result;
 }, { write });
}
export async function runDomain(method, args = [], actor = null, write = false) {
 // Select only the supported operations, without invoking a user-controlled
 // property name (including inherited properties such as constructor).
 let operation;
 switch (method) {
  case 'person': operation = domain.person; break;
  case 'duplicates': operation = domain.duplicates; break;
  case 'createPerson': operation = domain.createPerson; break;
  case 'updatePerson': operation = domain.updatePerson; break;
  case 'archivePerson': operation = domain.archivePerson; break;
  case 'restorePerson': operation = domain.restorePerson; break;
  case 'setPersonStatus': operation = domain.setPersonStatus; break;
  default: throw httpError(404, 'This operation is not available in the browser demo.');
 }
 return withState(async ({ data, client }) => {
  if (method === 'archivePerson') {
   data.networks = (await client.query('SELECT id,leader_person_id,is_active FROM networks')).rows;
   data.lifegroups = (await client.query('SELECT id,leader_person_id,is_active FROM lifegroups')).rows;
  }
  return operation(...args);
 }, { actor, write });
}
