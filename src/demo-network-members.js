import { transaction, logAction } from './db.js';
import { httpError } from './domain.js';
import { demoNameAllocator } from './demo-member-names.js';
import { ensureDemoHierarchy, DEMO_HIERARCHY } from './demo-hierarchy.js';

// This tool is deliberately restricted to a disposable, loopback database.
export function demoNetworkMembersEnabled(env = process.env) {
  if (env.LOCAL_DEMO !== 'true' || env.NODE_ENV === 'production' || env.VERCEL || env.VERCEL_ENV === 'production') return false;
  try { return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(env.DATABASE_URL).hostname); }
  catch { return false; }
}

export async function assertDemoOnlyDatabase(client) {
  // Missing/nullable flags are not evidence that a record is fictional.
  const { rows: [state] } = await client.query(`SELECT
    EXISTS(SELECT 1 FROM people WHERE is_demo IS NOT TRUE) OR
    EXISTS(SELECT 1 FROM networks WHERE is_demo IS NOT TRUE) OR
    EXISTS(SELECT 1 FROM lifegroups WHERE is_demo IS NOT TRUE) AS has_non_demo`);
  if (state.has_non_demo) throw httpError(409, 'This local database contains non-demo records. Demo filling is disabled to protect them.');
}

export async function fillDemoNetworkMembers(actor) {
  if (!demoNetworkMembersEnabled()) throw httpError(403, 'Demo members are only available in an isolated local preview.');
  return transaction(async client => {
    await assertDemoOnlyDatabase(client);
    return fillDemoNetworkMembersInTransaction(client, actor);
  });
}

// The caller must provide an already-isolated transaction. The production API
// never calls this directly; the browser sandbox uses its own in-browser Postgres.
export async function fillDemoNetworkMembersInTransaction(client, actor, { onProgress = () => {} } = {}) {
  const hierarchy = await ensureDemoHierarchy(client, actor, { onProgress });
  // Network leader groups represent leadership rather than ordinary member Cells.
  const { rows: groups } = await client.query(`SELECT g.id, g.gender, g.network_id,
    GREATEST(0, LEAST(6, COALESCE(g.capacity, 12), 12) - COUNT(m.id)::int) AS needed
    FROM lifegroups g JOIN networks n ON n.id=g.network_id AND n.is_active
    LEFT JOIN lifegroup_memberships m ON m.lifegroup_id=g.id AND m.left_at IS NULL
    WHERE g.is_active AND NOT EXISTS (SELECT 1 FROM networks leader_network
      WHERE leader_network.is_active AND leader_network.leader_person_id=g.leader_person_id)
    GROUP BY g.id ORDER BY g.id`);
  const total = groups.reduce((sum, group) => sum + Number(group.needed), 0);
  if (!total) return { created: 0, cells: groups.length, networks: new Set(groups.map(group => String(group.network_id))).size, structure_created: hierarchy.changed, hierarchy: DEMO_HIERARCHY, conflicts: hierarchy.conflicts, reason: groups.length ? 'already_full' : 'no_eligible_cells' };
  const peopleCounter = (await client.query("UPDATE id_counters SET last_id=last_id+$1 WHERE entity='people' RETURNING last_id", [total])).rows[0];
  const membershipCounter = (await client.query("UPDATE id_counters SET last_id=last_id+$1 WHERE entity='lifegroup_memberships' RETURNING last_id", [total])).rows[0];
  if (!peopleCounter || !membershipCounter) throw new Error('Missing demo ID counters.');
  const existingPeople = (await client.query('SELECT first_name,last_name FROM people')).rows;
  const nextName = demoNameAllocator(existingPeople);
  const people = [];
  for (const group of groups) for (let i=0; i<Number(group.needed); i++) {
    const index=people.length, id=Number(peopleCounter.last_id)-total+index+1;
    const { first, last } = nextName(group.gender);
    people.push({ id, membership_id: Number(membershipCounter.last_id)-total+index+1, group_id: Number(group.id), first, last, sex: group.gender === 'boys' ? 'male' : 'female' });
  }
  onProgress({ phase: 'members', completed: 0, total });
  const data=JSON.stringify(people);
  await client.query(`INSERT INTO people(id,person_code,first_name,last_name,full_name,sex,status,date_registered,registration_source,notes,is_demo)
    SELECT id,'DEMO-CELL-'||id,first,last,first||' '||last,sex,'member',CURRENT_DATE,'staff','Fictional preview member',true
    FROM jsonb_to_recordset($1::jsonb) AS x(id bigint,first text,last text,sex text)`, [data]);
  await client.query(`INSERT INTO lifegroup_memberships(id,person_id,lifegroup_id,role,tier,joined_at,assigned_by,notes)
    SELECT membership_id,id,group_id,'member','solid',CURRENT_DATE,$2,'Fictional preview member'
    FROM jsonb_to_recordset($1::jsonb) AS x(id bigint,membership_id bigint,group_id bigint)`, [data, actor.id]);
  await logAction(client, actor, 'lifegroups', null, 'fill_demo_network_members', { created: total });
  onProgress({ phase: 'members', completed: total, total });
  const changedGroups = groups.filter(group => Number(group.needed) > 0);
  return { created: total, structure_created: hierarchy.changed, hierarchy: DEMO_HIERARCHY, conflicts: hierarchy.conflicts, cells: changedGroups.length, networks: new Set(changedGroups.map(group => String(group.network_id))).size };
}
