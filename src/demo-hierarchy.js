import { allocateId } from './db.js';
import { demoNameAllocator } from './demo-member-names.js';
import { effectiveGroupCapacity, SOLID_TARGET } from './lifegroups.js';

export const DEMO_HIERARCHY = Object.freeze({ networksPerPastor: 12, cellsPerNetwork: 6, membersPerCell: 6 });

// Called inside the demo fill's advisory-locked transaction. Reuse and top up
// demo-owned structure only: a repeat click must not rebuild a ministry tree.
export async function ensureDemoHierarchy(client, actor, { onProgress = () => {} } = {}) {
 const people = (await client.query('SELECT id,first_name,last_name,is_demo,extras FROM people')).rows;
 const networks = (await client.query('SELECT * FROM networks ORDER BY id')).rows;
 const groups = (await client.query('SELECT * FROM lifegroups ORDER BY id')).rows;
 const nextName = demoNameAllocator(people);
 let created = 0;
 const conflicts = [];
 const demoPerson = id => people.find(p => Number(p.id) === Number(id) && p.is_demo);
 const createLeader = async (gender, classification) => {
  const id = await allocateId(client, 'people');
  const { first, last } = nextName(gender);
  const extras = { discipleship_classification: classification };
  await client.query(`INSERT INTO people(id,person_code,first_name,last_name,full_name,sex,status,date_registered,notes,is_demo,extras)
   VALUES($1,$2,$3,$4,$5,$6,'leader',CURRENT_DATE,'Fictional preview leader',true,$7::jsonb)`,
   [id,'DEMO-LEADER-'+id,first,last,first+' '+last,gender==='boys'?'male':'female',JSON.stringify(extras)]);
  const person = {id,first_name:first,last_name:last,is_demo:true,extras};
  people.push(person); created++; return person;
 };
 const name = p => p.first_name+' '+p.last_name;
 const createNetwork = async (gender, person, parent=null, title='Demo') => {
  const id = await allocateId(client, 'networks');
  const network = {id,gender,leader_person_id:person.id,leader_name:name(person),parent_network_id:parent,is_demo:true,is_active:true};
  await client.query(`INSERT INTO networks(id,name,gender,leader_person_id,leader_name,parent_network_id,is_demo,created_by)
   VALUES($1,$2,$3,$4,$5,$6,true,$7)`,[id,title+' '+name(person),gender,person.id,name(person),parent,actor.id]);
  networks.push(network); created++; return network;
 };
 const ensureGroup = async (network, person, leadership=false) => {
  let group = groups.find(g => g.is_active && g.is_demo && Number(g.network_id)===Number(network.id) && Number(g.leader_person_id)===Number(person.id));
  if (!group) {
   const id = await allocateId(client,'lifegroups');
   group = {id,gender:network.gender,network_id:network.id,leader_person_id:person.id,is_active:true,is_demo:true,capacity:12};
   await client.query(`INSERT INTO lifegroups(id,name,gender,network_id,network_manual,leader_person_id,leader_name,capacity,is_demo,created_by)
    VALUES($1,$2,$3,$4,true,$5,$6,12,true,$7)`,[id,name(person)+(leadership?' Leadership Cell':' Cell'),network.gender,network.id,person.id,name(person),actor.id]);
   groups.push(group); created++;
  }
  return group;
 };
 const link = async (person, group) => {
  const current = (await client.query('SELECT lifegroup_id FROM lifegroup_memberships WHERE person_id=$1 AND left_at IS NULL',[person.id])).rows[0];
  if (current) {
   // Preserve existing assignments, but never claim an inconsistent hierarchy
   // is complete. An administrator can review the conflict instead of silently
   // moving somebody to a different Cell.
   if (Number(current.lifegroup_id) !== Number(group.id)) conflicts.push({ person_id: person.id, current_cell_id: Number(current.lifegroup_id), expected_cell_id: Number(group.id), reason: 'different_assignment' });
   return;
  }
  const { rows: [counts] } = await client.query(`SELECT count(*)::int AS active,
   count(*) FILTER (WHERE tier='solid')::int AS solid FROM lifegroup_memberships
   WHERE lifegroup_id=$1 AND left_at IS NULL`, [group.id]);
  if (counts.active >= effectiveGroupCapacity(group)) {
   conflicts.push({ person_id: person.id, current_cell_id: null, expected_cell_id: Number(group.id), reason: 'cell_full' });
   return;
  }
  // The normal tracker allows no more than six settled members per Cell.
  // Leadership teams can hold twelve; later links start as New instead.
  const tier = counts.solid >= SOLID_TARGET ? 'new' : 'solid';
  const id = await allocateId(client,'lifegroup_memberships');
  await client.query(`INSERT INTO lifegroup_memberships(id,person_id,lifegroup_id,role,tier,assigned_by,notes)
   VALUES($1,$2,$3,'member',$4,$5,'Fictional preview leadership link')`,[id,person.id,group.id,tier,actor.id]);
  created++;
 };
 const pastorTypes = [['boys','bishop'],['girls','pastora']];
 // Manual structures can exceed the target. Include them in the denominator
 // so progress never claims 25 of 24 Networks were processed.
 const totalNetworks = pastorTypes.reduce((total, [gender, classification]) => {
  const root = networks.find(n => n.is_active && n.is_demo && n.gender===gender && !n.parent_network_id && demoPerson(n.leader_person_id)?.extras?.discipleship_classification===classification);
  const existing = root ? networks.filter(n => n.is_active && n.is_demo && n.gender===gender && Number(n.parent_network_id)===Number(root.id) && demoPerson(n.leader_person_id)).length : 0;
  return total + Math.max(DEMO_HIERARCHY.networksPerPastor, existing);
 }, 0);
 let completedNetworks = 0;
 for (const [gender, classification] of pastorTypes) {
  let pastorNetwork = networks.find(n => n.is_active && n.is_demo && n.gender===gender && !n.parent_network_id && demoPerson(n.leader_person_id)?.extras?.discipleship_classification===classification);
  if (!pastorNetwork) pastorNetwork = await createNetwork(gender,await createLeader(gender,classification),null,classification==='bishop'?'Bishop':'Pastora');
  const pastorCell = await ensureGroup(pastorNetwork,demoPerson(pastorNetwork.leader_person_id),true);
  const children = networks.filter(n => n.is_active && n.is_demo && n.gender===gender && Number(n.parent_network_id)===Number(pastorNetwork.id) && demoPerson(n.leader_person_id));
  // A standalone Network may have been intentionally left without a pastor.
  // Only reuse children already under this pastor; never silently reparent it.
  while (children.length<DEMO_HIERARCHY.networksPerPastor) children.push(await createNetwork(gender,await createLeader(gender,'network_leader'),pastorNetwork.id));
  for (const network of children) {
   const networkLeader=demoPerson(network.leader_person_id);
   await link(networkLeader,pastorCell);
   const leaderCell=await ensureGroup(network,networkLeader,true);
   const cells=groups.filter(g => g.is_active && g.is_demo && Number(g.network_id)===Number(network.id) && Number(g.leader_person_id)!==Number(networkLeader.id) && demoPerson(g.leader_person_id));
   while (cells.length<DEMO_HIERARCHY.cellsPerNetwork) cells.push(await ensureGroup(network,await createLeader(gender,'cell_leader')));
   for (const cell of cells) await link(demoPerson(cell.leader_person_id),leaderCell);
   completedNetworks++;
   onProgress({ phase: 'hierarchy', completed: completedNetworks, total: totalNetworks });
  }
 }
 return { changed: created>0, changes: created, conflicts };
}
