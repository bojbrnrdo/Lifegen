// Run against a migrated disposable loopback demo database, fresh or seeded
// with the previous flat two-Network demo. Leaves the full demo ready to view.
import assert from 'node:assert/strict';
const url=process.env.DEMO_INTEGRATION_DATABASE_URL;
if(!url||!['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname)||process.env.NODE_ENV==='production'||process.env.VERCEL)throw Error('A disposable loopback DEMO_INTEGRATION_DATABASE_URL is required.');
process.env.DATABASE_URL=url;process.env.DATABASE_DIRECT_URL=url;process.env.LOCAL_DEMO='true';
const {query,closePool}=await import('../src/db.js');
const {fillDemoNetworkMembers}=await import('../src/demo-network-members.js');
try {
 const actor=(await query("SELECT id,display_name FROM staff_users WHERE username='demo@lifegen.local'")).rows[0];
 assert.ok(actor,'Seed a demo administrator first.');
 assert.equal((await query('SELECT count(*)::int AS n FROM people WHERE NOT is_demo')).rows[0].n,0,'Use a disposable demo-only database.');
 const existing=(await query('SELECT id,person_id,lifegroup_id FROM lifegroup_memberships ORDER BY id')).rows;
 const result=await fillDemoNetworkMembers(actor);console.log('Fill:',result);
 const counts=async()=>(await query(`SELECT (SELECT count(*)::int FROM people) AS people,
  (SELECT count(*)::int FROM networks) AS networks,(SELECT count(*)::int FROM lifegroups) AS groups,
  (SELECT count(*)::int FROM lifegroup_memberships) AS memberships`)).rows[0];
 const after=await counts();assert.equal(after.networks,26);assert.equal(after.groups,170);
 const pastors=(await query(`SELECT n.id,p.extras->>'discipleship_classification' AS role,
  (SELECT count(*)::int FROM networks c WHERE c.parent_network_id=n.id) AS children
  FROM networks n JOIN people p ON p.id=n.leader_person_id WHERE n.parent_network_id IS NULL ORDER BY role`)).rows;
 assert.deepEqual(pastors.map(p=>p.role),['bishop','pastora']);assert.ok(pastors.every(p=>p.children===12));
 const networks=(await query(`SELECT n.id,
  (SELECT count(*)::int FROM lifegroups g WHERE g.network_id=n.id AND g.leader_person_id<>n.leader_person_id) AS cells
  FROM networks n WHERE n.parent_network_id IS NOT NULL`)).rows;
 assert.equal(networks.length,24);assert.ok(networks.every(n=>n.cells===6));
 const ordinary=(await query(`SELECT g.id,count(m.id)::int AS members FROM lifegroups g
  JOIN networks n ON n.id=g.network_id LEFT JOIN lifegroup_memberships m ON m.lifegroup_id=g.id AND m.left_at IS NULL
  WHERE g.leader_person_id<>n.leader_person_id GROUP BY g.id`)).rows;
 assert.equal(ordinary.length,144);assert.ok(ordinary.every(g=>g.members===6));
 const broken=(await query(`SELECT n.id FROM networks n JOIN networks parent ON parent.id=n.parent_network_id
  WHERE NOT EXISTS(SELECT 1 FROM lifegroups g JOIN lifegroup_memberships m ON m.lifegroup_id=g.id
   WHERE g.network_id=parent.id AND g.leader_person_id=parent.leader_person_id AND m.person_id=n.leader_person_id AND m.left_at IS NULL)
  UNION ALL SELECT g.id FROM lifegroups g JOIN networks n ON n.id=g.network_id WHERE g.leader_person_id<>n.leader_person_id
  AND NOT EXISTS(SELECT 1 FROM lifegroups leadership JOIN lifegroup_memberships m ON m.lifegroup_id=leadership.id
   WHERE leadership.network_id=n.id AND leadership.leader_person_id=n.leader_person_id AND m.person_id=g.leader_person_id AND m.left_at IS NULL)`)).rows;
 assert.equal(broken.length,0,'Every leader belongs to the Cell directly above them.');
 const retained=(await query('SELECT id,person_id,lifegroup_id FROM lifegroup_memberships WHERE id=ANY($1::bigint[]) ORDER BY id',[existing.map(m=>m.id)])).rows;
 assert.deepEqual(retained,existing,'Original memberships are preserved.');
 const second=await fillDemoNetworkMembers(actor);assert.equal(second.created,0);assert.equal(second.structure_created,false);
 assert.deepEqual(await counts(),after,'Repeated fills are idempotent.');
 console.log('PASS: Bishop/Pastora → 12 Networks each → 6 Cell Leaders each → 6 members each; leadership membership links; original assignments; idempotency.');
 console.log('Counts:',after);
}finally{await closePool();}
