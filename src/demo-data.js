import { createHash } from 'node:crypto';
import { allocateId, logAction, query, transaction } from './db.js';
import { httpError, today } from './domain.js';
import { demoNameAllocator } from './demo-member-names.js';
import { YOUTH_WELFARE_CONSENT_VERSION } from './youth-welfare-form.js';

const LOCATIONS = ['Balibago', 'Anunas', 'Malabanias', 'Cutcut', 'Pulungbulu', 'Santo Rosario'];
const SCHOOLS = ['Angeles City National High School', 'Holy Angel University', 'Angeles University Foundation', 'Don Bosco Academy', 'Systems Plus College Foundation', 'STI College Angeles'];
const MINISTRIES = ['Worship Team', 'Kids Ministry', 'Media / Tech', 'Ushering', 'Prayer', 'Production', 'Outreach', 'Not yet in a ministry'];
const MEETING_TOPICS = ['Rooted in the Word', 'A life of prayer', 'Faith at home', 'Serving with joy', 'Growing together', 'Sharing good news'];

const ID_TABLES = Object.freeze({
  people: 'people',
  networks: 'networks',
  lifegroups: 'lifegroups',
  lifegroup_memberships: 'lifegroup_memberships',
  lifegroup_meetings: 'lifegroup_meetings',
  lifegroup_meeting_attendance: 'lifegroup_meeting_attendance',
  vip_registrations: 'vip_registrations',
  vip_checkins: 'vip_checkins',
  vip_gift_handouts: 'vip_gift_handouts',
  calendar_events: 'calendar_events',
  community_posts: 'community_posts',
});

const COUNTS_SQL = `SELECT
  (SELECT count(*)::int FROM public.people WHERE is_demo=true) AS people,
  (SELECT count(*)::int FROM public.networks WHERE is_demo=true) AS networks,
  (SELECT count(*)::int FROM public.networks WHERE is_demo=true AND parent_network_id IS NULL) AS pastor_networks,
  (SELECT count(*)::int FROM public.lifegroups WHERE is_demo=true) AS lifegroups,
  (SELECT count(*)::int FROM public.lifegroups WHERE is_demo=true AND category='cell') AS cells,
  (SELECT count(*)::int FROM public.lifegroup_memberships m
    LEFT JOIN public.people p ON p.id=m.person_id
    LEFT JOIN public.lifegroups g ON g.id=m.lifegroup_id
    WHERE p.is_demo=true OR g.is_demo=true) AS lifegroup_memberships,
  (SELECT count(*)::int FROM public.lifegroup_meetings mt
    JOIN public.lifegroups g ON g.id=mt.lifegroup_id WHERE g.is_demo=true) AS lifegroup_meetings,
  (SELECT count(*)::int FROM public.lifegroup_meeting_attendance a
    JOIN public.lifegroup_meetings mt ON mt.id=a.meeting_id
    JOIN public.lifegroups g ON g.id=mt.lifegroup_id
    JOIN public.people p ON p.id=a.person_id
    WHERE g.is_demo=true OR p.is_demo=true) AS lifegroup_meeting_attendance,
  (SELECT count(*)::int FROM public.vip_registrations v
    JOIN public.people p ON p.id=v.person_id WHERE p.is_demo=true) AS vip_registrations,
  (SELECT count(*)::int FROM public.vip_checkins c
    JOIN public.vip_registrations v ON v.id=c.registration_id
    JOIN public.people p ON p.id=v.person_id WHERE p.is_demo=true) AS vip_checkins,
  (SELECT count(*)::int FROM public.vip_checkins c
    JOIN public.vip_registrations v ON v.id=c.registration_id
    JOIN public.people p ON p.id=v.person_id
    WHERE p.is_demo=true AND c.status='valid') AS valid_vip_checkins,
  (SELECT count(*)::int FROM public.vip_gift_handouts h
    JOIN public.people p ON p.id=h.person_id WHERE p.is_demo=true) AS vip_gift_handouts,
  (SELECT count(*)::int FROM public.calendar_events WHERE is_demo=true) AS calendar_events,
  (SELECT count(*)::int FROM public.community_posts WHERE is_demo=true) AS community_posts,
  (SELECT count(*)::int FROM public.prayer_reactions r
    JOIN public.community_posts p ON p.id=r.post_id WHERE p.is_demo=true) AS prayer_reactions,
  (SELECT count(*)::int FROM public.youth_welfare_categories c
    JOIN public.people p ON p.id=c.person_id WHERE p.is_demo=true) AS youth_welfare_categories,
  (SELECT count(*)::int FROM public.youth_welfare_records w
    JOIN public.people p ON p.id=w.person_id WHERE p.is_demo=true) AS youth_welfare_records,
  (SELECT count(*)::int FROM public.monthly_prizes WHERE is_demo=true) AS monthly_prizes`;

export function statusFromCounts(counts) {
  const loaded = counts.people > 0 || counts.networks > 0 || counts.lifegroups > 0 ||
    counts.calendar_events > 0 || counts.community_posts > 0 || counts.monthly_prizes > 0;
  const complete = counts.people >= 260 && counts.networks >= 8 && counts.pastor_networks >= 2 &&
    counts.cells >= 36 && counts.lifegroups >= 44 && counts.lifegroup_memberships >= 260 &&
    counts.lifegroup_meetings >= 264 && counts.lifegroup_meeting_attendance >= 1560 &&
    counts.vip_registrations >= 24 && counts.valid_vip_checkins >= 84 && counts.vip_gift_handouts >= 5 &&
    counts.calendar_events >= 8 && counts.community_posts >= 8 && counts.prayer_reactions >= 12 &&
    counts.youth_welfare_categories >= 12 && counts.youth_welfare_records >= 12 && counts.monthly_prizes >= 1;
  return { loaded, demo_loaded: loaded, complete, counts };
}

async function readCounts(client) {
  const { rows } = await client.query(COUNTS_SQL);
  const counts = Object.fromEntries(Object.entries(rows[0] || {}).map(([key, value]) => [key, Number(value) || 0]));
  return statusFromCounts(counts);
}

export async function demoDataStatus() {
  return readCounts({ query });
}

function asIso(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function addDays(iso, amount) {
  const date = new Date(`${iso}T12:00:00`);
  date.setDate(date.getDate() + amount);
  return asIso(date);
}
function lastSundays(count, reference = today()) {
  const date = new Date(`${reference}T12:00:00`);
  date.setDate(date.getDate() - date.getDay());
  return Array.from({ length: count }, (_, index) => {
    const sunday = new Date(date);
    sunday.setDate(date.getDate() - (count - index - 1) * 7);
    return asIso(sunday);
  });
}
function stamp(iso, hour = 18, minute = 0) {
  return `${iso}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`;
}
function birthdateForAge(age, reference = today()) {
  const date = new Date(`${reference}T12:00:00`);
  date.setFullYear(date.getFullYear() - age);
  return asIso(date);
}
function sexToGroup(sex) { return sex === 'male' ? 'boys' : 'girls'; }
// Reserve a contiguous block, but use the same server-side allocator used by
// normal writes for its first ID. The application transaction lock prevents an
// interleaving writer while the remaining IDs are reserved in one query.
async function reserveIds(client, entity, count) {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`Invalid ${entity} ID reservation.`);
  if (!count) return [];
  const table = ID_TABLES[entity];
  if (!table) throw new Error(`Unknown demo ID entity: ${entity}`);
  await client.query(`UPDATE public.id_counters SET last_id=GREATEST(last_id,
      (SELECT COALESCE(max(id),0) FROM public.${table})) WHERE entity=$1`, [entity]);
  const first = Number(await allocateId(client, entity));
  if (count > 1) {
    const { rows } = await client.query('UPDATE public.id_counters SET last_id=last_id+$2 WHERE entity=$1 RETURNING last_id', [entity, count - 1]);
    if (!rows[0]) throw new Error(`Missing ${entity} ID counter. Run the database migrations first.`);
  }
  return Array.from({ length: count }, (_, index) => first + index);
}

async function bulkInsert(client, sql, rows) {
  if (rows.length) await client.query(sql, [JSON.stringify(rows)]);
}

async function assertDemoGraphCanBeRemoved(client) {
  const { rows } = await client.query(`SELECT
    (SELECT count(*)::int FROM public.lifegroup_memberships m
      JOIN public.lifegroups g ON g.id=m.lifegroup_id
      LEFT JOIN public.people p ON p.id=m.person_id
      WHERE g.is_demo=true AND (p.id IS NULL OR p.is_demo=false)) AS real_members_in_demo_groups,
    (SELECT count(*)::int FROM public.lifegroup_meeting_attendance a
      JOIN public.lifegroup_meetings mt ON mt.id=a.meeting_id
      JOIN public.lifegroups g ON g.id=mt.lifegroup_id
      JOIN public.people p ON p.id=a.person_id
      WHERE g.is_demo=true AND p.is_demo=false) AS real_attendance_in_demo_groups,
    (SELECT count(*)::int FROM public.lifegroup_memberships m
      JOIN public.people p ON p.id=m.person_id
      JOIN public.lifegroups g ON g.id=m.lifegroup_id
      WHERE p.is_demo=true AND g.is_demo=false) AS demo_people_in_real_groups,
    (SELECT count(*)::int FROM public.lifegroup_meeting_attendance a
      JOIN public.lifegroup_meetings mt ON mt.id=a.meeting_id
      JOIN public.lifegroups g ON g.id=mt.lifegroup_id
      JOIN public.people p ON p.id=a.person_id
      WHERE p.is_demo=true AND g.is_demo=false) AS demo_attendance_in_real_groups,
    (SELECT count(*)::int FROM public.staff_users su
      JOIN public.people p ON p.id=su.person_id WHERE p.is_demo=true) AS staff_linked_to_demo_people,
    (SELECT count(*)::int FROM public.lifegroups g
      JOIN public.networks n ON n.id=g.network_id
      WHERE g.is_demo=false AND n.is_demo=true) AS real_groups_in_demo_networks,
    (SELECT count(*)::int FROM public.networks n
      JOIN public.networks parent ON parent.id=n.parent_network_id
      WHERE n.is_demo=false AND parent.is_demo=true) AS real_networks_under_demo_networks,
    (SELECT count(*)::int FROM public.lifegroups g
      JOIN public.people p ON p.id=g.leader_person_id
      WHERE g.is_demo=false AND p.is_demo=true) AS real_groups_led_by_demo_people,
    (SELECT count(*)::int FROM public.networks n
      JOIN public.people p ON p.id=n.leader_person_id
      WHERE n.is_demo=false AND p.is_demo=true) AS real_networks_led_by_demo_people,
    (SELECT count(*)::int FROM public.youth_welfare_records w
      JOIN public.people leader ON leader.id=w.cell_leader_person_id
      JOIN public.people member ON member.id=w.person_id
      WHERE leader.is_demo=true AND member.is_demo=false) AS real_welfare_records_linked_to_demo_people`);
  const blockers = Object.values(rows[0] || {}).reduce((sum, count) => sum + Number(count || 0), 0);
  if (blockers) {
    throw httpError(409, 'Real records are linked to demo Cells, Networks or people. Reassign those links first; demo removal will not change real records.');
  }
}

async function removeDemoGraph(client) {
  const before = await readCounts(client);
  if (!before.loaded) return { before, removed: false };
  await assertDemoGraphCanBeRemoved(client);

  const personIds = (await client.query('SELECT id FROM public.people WHERE is_demo=true')).rows.map(row => Number(row.id));
  const groupIds = (await client.query('SELECT id FROM public.lifegroups WHERE is_demo=true')).rows.map(row => Number(row.id));
  const networkIds = (await client.query('SELECT id FROM public.networks WHERE is_demo=true')).rows.map(row => Number(row.id));

  await client.query('DELETE FROM public.calendar_events WHERE is_demo=true');
  await client.query('DELETE FROM public.monthly_prizes WHERE is_demo=true');
  await client.query('DELETE FROM public.community_posts WHERE is_demo=true');

  // These records do not carry their own demo bit; their owning Person or Cell
  // is the scope. Delete their exact demo-linked rows before removing that owner.
  if (personIds.length) {
    await client.query(`DELETE FROM public.vip_checkins c USING public.vip_registrations v
      WHERE v.id=c.registration_id AND v.person_id=ANY($1::bigint[])`, [personIds]);
    await client.query('DELETE FROM public.vip_gift_handouts WHERE person_id=ANY($1::bigint[])', [personIds]);
    await client.query('DELETE FROM public.vip_registrations WHERE person_id=ANY($1::bigint[])', [personIds]);
    await client.query('DELETE FROM public.lifegroup_meeting_attendance WHERE person_id=ANY($1::bigint[])', [personIds]);
    await client.query('DELETE FROM public.lifegroup_memberships WHERE person_id=ANY($1::bigint[])', [personIds]);
  }
  if (groupIds.length) {
    await client.query(`DELETE FROM public.lifegroup_meeting_attendance a USING public.lifegroup_meetings mt
      WHERE mt.id=a.meeting_id AND mt.lifegroup_id=ANY($1::bigint[])`, [groupIds]);
    await client.query('DELETE FROM public.lifegroup_meetings WHERE lifegroup_id=ANY($1::bigint[])', [groupIds]);
    await client.query('DELETE FROM public.lifegroup_memberships WHERE lifegroup_id=ANY($1::bigint[])', [groupIds]);
    await client.query('DELETE FROM public.lifegroups WHERE id=ANY($1::bigint[]) AND is_demo=true', [groupIds]);
  }
  if (networkIds.length) await client.query('DELETE FROM public.networks WHERE id=ANY($1::bigint[]) AND is_demo=true', [networkIds]);
  if (personIds.length) await client.query('DELETE FROM public.people WHERE id=ANY($1::bigint[]) AND is_demo=true', [personIds]);

  return { before, removed: true };
}

export function buildDemoChurchPlan(todayKey, existingPeople = []) {
  const nextName = demoNameAllocator(existingPeople);
  const people = [];
  const addPerson = ({ sex, role, age, status, youth = false }) => {
    const { first, last } = nextName(sexToGroup(sex));
    const person = {
      first_name: first,
      last_name: last,
      full_name: `${first} ${last}`,
      sex,
      age,
      birthdate: birthdateForAge(age, todayKey),
      status,
      role,
      youth,
      date_registered: addDays(todayKey, -(12 + (people.length * 7) % 190)),
      date_first_attended: null,
      school: age <= 22 ? SCHOOLS[people.length % SCHOOLS.length] : null,
      course_year: age <= 22 ? (age < 18 ? `Grade ${9 + (age % 4)}` : `Year ${1 + (age % 4)}`) : null,
      occupation: age > 22 ? ['Teacher', 'Small business owner', 'Health worker', 'College student', 'Office administrator', 'Skilled trades'][people.length % 6] : null,
      ministry: MINISTRIES[people.length % MINISTRIES.length],
      inviter: role === 'member' ? 'LIFEGEN welcome team' : null,
      preferred_area: LOCATIONS[people.length % LOCATIONS.length],
      preferred_day: 'sat',
      preferred_time: 'afternoon',
      preferred_category: 'in_person',
      registration_source: youth ? 'youth_welfare' : 'staff',
      notes: 'Fictional demo data. This is not a real person.',
    };
    people.push(person);
    return person;
  };

  const pastors = [
    { title: 'Bishop', sex: 'male', gender: 'boys', age: 48 },
    { title: 'Pastora', sex: 'female', gender: 'girls', age: 45 },
  ].map(spec => ({ ...spec, person: addPerson({ ...spec, role: 'pastor', status: 'leader' }) }));

  const pastorNetworks = pastors.map(pastor => ({
    name: `${pastor.title} ${pastor.person.full_name}`,
    gender: pastor.gender,
    leader: pastor.person,
    parent: null,
    pastor: true,
    children: [],
  }));
  for (const network of pastorNetworks) {
    network.leaderGroup = { name: `${network.name} Leaders`, gender: network.gender, leader: network.leader, network, category: 'leadership', members: [network.leader], capacity: 12 };
  }

  const networkLabels = [
    { name: 'Covenant Network', pastor: 0, gender: 'boys' },
    { name: 'Grace Network', pastor: 0, gender: 'boys' },
    { name: 'Victory Network', pastor: 0, gender: 'boys' },
    { name: 'Hope Network', pastor: 1, gender: 'girls' },
    { name: 'Faith Network', pastor: 1, gender: 'girls' },
    { name: 'Joy Network', pastor: 1, gender: 'girls' },
  ];
  const networks = [...pastorNetworks];
  const cells = [];
  const youthPeople = [];
  let memberIndex = 0;
  for (const [networkIndex, spec] of networkLabels.entries()) {
    const network = {
      name: spec.name,
      gender: spec.gender,
      leader: addPerson({ sex: spec.gender === 'boys' ? 'male' : 'female', role: 'network_leader', age: 31 + networkIndex % 12, status: 'leader' }),
      parent: pastorNetworks[spec.pastor],
      pastor: false,
      children: [],
    };
    network.parent.children.push(network);
    networks.push(network);

    const leaderGroup = { name: `${network.name} Leaders`, gender: network.gender, leader: network.leader, network, category: 'leadership', members: [], capacity: 12 };
    network.leaderGroup = leaderGroup;
    network.parent.leaderGroup.members.push(network.leader);

    for (let cellIndex = 0; cellIndex < 6; cellIndex += 1) {
      const location = LOCATIONS[cellIndex];
      const cellLeader = addPerson({ sex: spec.gender === 'boys' ? 'male' : 'female', role: 'cell_leader', age: 22 + (networkIndex * 3 + cellIndex) % 25, status: 'leader' });
      const cell = {
        name: `${network.name.replace(/ Network$/, '')} · ${location} Cell`,
        gender: network.gender,
        leader: cellLeader,
        network,
        category: 'cell',
        area: location,
        capacity: 12,
        members: [],
      };
      cells.push(cell);
      network.leaderGroup.members.push(cellLeader);
      for (let slot = 0; slot < 6; slot += 1) {
        const youth = slot === 0 && (cells.length - 1) % 3 === 0;
        const youthAges = [15, 16, 17, 18, 19, 20, 21, 22, 16, 17, 18, 19];
        const person = addPerson({
          sex: spec.gender === 'boys' ? 'male' : 'female',
          role: 'member',
          age: youth ? youthAges[youthPeople.length] : 19 + (memberIndex * 7) % 43,
          status: youth ? 'regular' : ['member', 'member', 'regular', 'volunteer', 'new_believer', 'first_timer'][memberIndex % 6],
          youth,
        });
        person.memberIndex = memberIndex++;
        person.cell = cell;
        cell.members.push(person);
        if (youth) {
          person.youthGroup = cell;
          youthPeople.push(person);
        }
      }
    }
  }

  const groups = pastorNetworks.map(network => network.leaderGroup);
  for (const network of networks.filter(item => !item.pastor)) {
    groups.push(network.leaderGroup);
    for (const cell of cells.filter(item => item.network === network)) groups.push(cell);
  }

  const sundays = lastSundays(6, todayKey);
  const vipPeople = people.filter(person => person.role === 'member' && !person.youth).slice(0, 24);
  const vipPlan = vipPeople.map((person, index) => {
    const validCount = 1 + index % 6;
    const validDates = sundays.slice(sundays.length - validCount);
    const pendingDate = index % 8 === 0 ? sundays.find(date => !validDates.includes(date)) || null : null;
    person.date_registered = [validDates[0], sundays[index % sundays.length]].sort()[0];
    person.date_first_attended = validDates[0];
    return {
      person,
      index,
      validDates,
      pendingDate,
      serviceDate: sundays[index % sundays.length],
      reviewStatus: index % 4 === 0 ? 'new' : 'reviewed',
    };
  });

  return { people, pastors, networks, pastorNetworks, cells, groups, youthPeople, vipPlan, sundays };
}

function seedFields(person, id, todayKey) {
  return {
    id,
    person_code: `DEMO-${String(id).padStart(6, '0')}`,
    first_name: person.first_name,
    last_name: person.last_name,
    full_name: person.full_name,
    age: person.age,
    sex: person.sex,
    birthdate: person.birthdate,
    school: person.school,
    course_year: person.course_year,
    occupation: person.occupation,
    ministry: person.ministry,
    inviter: person.inviter,
    status: person.status,
    date_registered: person.date_registered,
    date_first_attended: person.date_first_attended,
    notes: person.notes,
    address: 'Angeles City, Pampanga',
    preferred_area: person.preferred_area,
    preferred_day: person.preferred_day,
    preferred_time: person.preferred_time,
    preferred_category: person.preferred_category,
    privacy_consent_at: person.date_registered,
    registration_source: person.registration_source,
    is_demo: true,
    created_at: stamp(person.date_registered, 9, 0),
    updated_at: stamp(todayKey, 9, 0),
  };
}

async function seedDemoChurch(client, actor) {
  const todayKey = today();
  const existingPeople = (await client.query('SELECT first_name,last_name FROM public.people')).rows;
  const plan = buildDemoChurchPlan(todayKey, existingPeople);
  const now = stamp(todayKey, 9, 0);

  const personIds = await reserveIds(client, 'people', plan.people.length);
  plan.people.forEach((person, index) => { person.id = personIds[index]; });
  const networkIds = await reserveIds(client, 'networks', plan.networks.length);
  plan.networks.forEach((network, index) => { network.id = networkIds[index]; });
  const groupIds = await reserveIds(client, 'lifegroups', plan.groups.length);
  plan.groups.forEach((group, index) => { group.id = groupIds[index]; });
  const membershipPlan = [];
  for (const network of plan.pastorNetworks) membershipPlan.push({ person: network.leader, group: network.leaderGroup, role: 'leader', tier: 'solid' });
  for (const network of plan.networks.filter(item => !item.pastor)) {
    membershipPlan.push({ person: network.leader, group: network.parent.leaderGroup, role: 'leader', tier: 'solid' });
  }
  for (const cell of plan.cells) {
    membershipPlan.push({ person: cell.leader, group: cell.network.leaderGroup, role: 'leader', tier: 'solid' });
    cell.members.forEach((person, index) => membershipPlan.push({ person, group: cell, role: 'member', tier: index < 4 ? 'solid' : 'new' }));
  }
  const membershipIds = await reserveIds(client, 'lifegroup_memberships', membershipPlan.length);
  membershipPlan.forEach((membership, index) => {
    membership.id = membershipIds[index];
    membership.person_id = membership.person.id;
    membership.lifegroup_id = membership.group.id;
  });

  const peopleRows = plan.people.map(person => seedFields(person, person.id, todayKey));
  await bulkInsert(client, `INSERT INTO public.people(
      id,person_code,first_name,last_name,full_name,age,sex,birthdate,school,course_year,occupation,ministry,inviter,status,
      date_registered,date_first_attended,notes,address,preferred_area,preferred_day,preferred_time,preferred_category,
      privacy_consent_at,registration_source,is_demo,created_at,updated_at)
    SELECT id,person_code,first_name,last_name,full_name,age,sex,birthdate::date,school,course_year,occupation,ministry,inviter,status,
      date_registered::date,date_first_attended::date,notes,address,preferred_area,preferred_day,preferred_time,preferred_category,
      privacy_consent_at::date,registration_source,is_demo::boolean,created_at::timestamptz,updated_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,person_code text,first_name text,last_name text,full_name text,age integer,sex text,birthdate date,school text,
      course_year text,occupation text,ministry text,inviter text,status text,date_registered date,date_first_attended date,
      notes text,address text,preferred_area text,preferred_day text,preferred_time text,preferred_category text,
      privacy_consent_at date,registration_source text,is_demo boolean,created_at timestamptz,updated_at timestamptz)`, peopleRows);

  await bulkInsert(client, `INSERT INTO public.networks(
      id,name,gender,leader_person_id,leader_name,notes,is_active,is_auto,is_demo,created_by,parent_network_id)
    SELECT id,name,gender,leader_person_id,leader_name,notes,is_active,is_auto,is_demo::boolean,created_by,parent_network_id
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,name text,gender text,leader_person_id bigint,leader_name text,notes text,is_active boolean,is_auto boolean,
      is_demo boolean,created_by bigint,parent_network_id bigint)`, plan.networks.map(network => ({
    id: network.id,
    name: network.name,
    gender: network.gender,
    leader_person_id: network.leader.id,
    leader_name: network.leader.full_name,
    notes: network.pastor ? 'Pastoral leadership hub for the fictional demo church.' : 'Fictional demo Network under its pastor.',
    is_active: true,
    is_auto: false,
    is_demo: true,
    created_by: actor?.id || null,
    parent_network_id: network.parent?.id || null,
  })));

  await bulkInsert(client, `INSERT INTO public.lifegroups(
      id,name,gender,leader_person_id,leader_name,network_id,network_manual,network,area,schedule_day,schedule_time,
      category,capacity,venue,notes,is_active,is_demo,created_by)
    SELECT id,name,gender,leader_person_id,leader_name,network_id,network_manual,network,area,schedule_day,schedule_time,
      category,capacity,venue,notes,is_active,is_demo::boolean,created_by
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,name text,gender text,leader_person_id bigint,leader_name text,network_id bigint,network_manual boolean,
      network text,area text,schedule_day text,schedule_time time,category text,capacity integer,venue text,notes text,
      is_active boolean,is_demo boolean,created_by bigint)`, plan.groups.map(group => ({
    id: group.id,
    name: group.name,
    gender: group.gender,
    leader_person_id: group.leader.id,
    leader_name: group.leader.full_name,
    network_id: group.network.id,
    network_manual: group.category === 'cell',
    network: group.network.name,
    area: group.area || null,
    schedule_day: 'sat',
    schedule_time: group.category === 'cell' ? '16:00' : '17:30',
    category: group.category,
    capacity: group.capacity,
    venue: group.area ? `${group.area} community room` : 'Lifegiver Church of Faith — Central',
    notes: group.category === 'cell' ? 'Weekly demo Cell; fictional roster.' : 'Demo leadership group; fictional roster.',
    is_active: true,
    is_demo: true,
    created_by: actor?.id || null,
  })));

  const memberships = membershipPlan.map((membership, index) => ({
    id: membership.id,
    person_id: membership.person_id,
    lifegroup_id: membership.lifegroup_id,
    role: membership.role,
    tier: membership.tier,
    joined_at: membership.person.date_registered,
    notes: 'Fictional demo membership.',
    assigned_by: actor?.id || null,
  }));
  await bulkInsert(client, `INSERT INTO public.lifegroup_memberships(id,person_id,lifegroup_id,role,tier,joined_at,notes,assigned_by)
    SELECT id,person_id,lifegroup_id,role,tier,joined_at::date,notes,assigned_by
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,person_id bigint,lifegroup_id bigint,role text,tier text,joined_at date,notes text,assigned_by bigint)`, memberships);

  const sundayDates = plan.sundays;
  const meetingDates = sundayDates.map(sunday => addDays(sunday, -1));
  const membershipByGroup = new Map();
  for (const membership of membershipPlan) {
    if (!membershipByGroup.has(membership.group.id)) membershipByGroup.set(membership.group.id, []);
    membershipByGroup.get(membership.group.id).push(membership);
  }
  const meetings = [];
  const attendance = [];
  let attendanceSequence = 0;
  plan.groups.forEach((group, groupIndex) => {
    const members = membershipByGroup.get(group.id) || [];
    meetingDates.forEach((date, weekIndex) => {
      const meeting = {
        lifegroup_id: group.id,
        meeting_date: date,
        held: true,
        no_meeting_reason: null,
        topic: MEETING_TOPICS[weekIndex],
        notes: 'Demo report — fictional weekly attendance sample.',
        submitted_via: 'admin',
        submitted_by_user: actor?.id || null,
        submitted_by_name: actor?.display_name || 'LIFEGEN Admin',
        created_at: stamp(date, 19, 0),
        updated_at: stamp(date, 19, 0),
      };
      const presentCount = members.reduce((sum, member, memberIndex) => sum + ((groupIndex + weekIndex + memberIndex) % 6 === 0 ? 0 : 1), 0);
      meeting.present_count = presentCount;
      meetings.push(meeting);
      for (const [memberIndex, member] of members.entries()) {
        const present = (groupIndex + weekIndex + memberIndex) % 6 !== 0;
        const devotion = present && (groupIndex + weekIndex + memberIndex) % 3 === 0;
        attendance.push({
          meeting_index: meetings.length - 1,
          person_id: member.person.id,
          present,
          devotion,
          absent: !present,
          marked_by: actor?.display_name || 'LIFEGEN Admin',
          marked_at: stamp(date, 20, 0),
          _sequence: attendanceSequence++,
        });
      }
    });
  });
  const meetingIds = await reserveIds(client, 'lifegroup_meetings', meetings.length);
  meetings.forEach((meeting, index) => { meeting.id = meetingIds[index]; });
  const attendanceIds = await reserveIds(client, 'lifegroup_meeting_attendance', attendance.length);
  const attendanceRows = attendance.map((row, index) => ({
    id: attendanceIds[index],
    meeting_id: meetings[row.meeting_index].id,
    person_id: row.person_id,
    present: row.present,
    devotion: row.devotion,
    absent: row.absent,
    marked_by: row.marked_by,
    marked_at: row.marked_at,
  }));
  await bulkInsert(client, `INSERT INTO public.lifegroup_meetings(
      id,lifegroup_id,meeting_date,held,no_meeting_reason,topic,notes,present_count,submitted_via,submitted_by_user,
      submitted_by_name,created_at,updated_at)
    SELECT id,lifegroup_id,meeting_date::date,held,no_meeting_reason,topic,notes,present_count,submitted_via,submitted_by_user,
      submitted_by_name,created_at::timestamptz,updated_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,lifegroup_id bigint,meeting_date date,held boolean,no_meeting_reason text,topic text,notes text,
      present_count integer,submitted_via text,submitted_by_user bigint,submitted_by_name text,created_at timestamptz,updated_at timestamptz)`, meetings);
  await bulkInsert(client, `INSERT INTO public.lifegroup_meeting_attendance(
      id,meeting_id,person_id,present,devotion,absent,marked_by,marked_at)
    SELECT id,meeting_id,person_id,present,devotion,absent,marked_by,marked_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,meeting_id bigint,person_id bigint,present boolean,devotion boolean,absent boolean,marked_by text,marked_at timestamptz)`, attendanceRows);

  const registrationIds = await reserveIds(client, 'vip_registrations', plan.vipPlan.length);
  const vipRegistrations = plan.vipPlan.map((vip, index) => {
    vip.registrationId = registrationIds[index];
    return {
      id: vip.registrationId,
      person_id: vip.person.id,
      full_name: vip.person.full_name,
      age: vip.person.age,
      school: vip.person.school,
      inviter: vip.person.cell?.leader.full_name || 'LIFEGEN welcome team',
      contact: null,
      review_status: vip.reviewStatus,
      reviewed_by: vip.reviewStatus === 'reviewed' ? actor?.id || null : null,
      reviewed_at: vip.reviewStatus === 'reviewed' ? stamp(vip.serviceDate, 12, 0) : null,
      service_date: vip.serviceDate,
      created_at: stamp(vip.serviceDate, 9 + (index % 4), (index * 7) % 60),
    };
  });
  await bulkInsert(client, `INSERT INTO public.vip_registrations(
      id,person_id,full_name,age,school,inviter,contact,review_status,reviewed_by,reviewed_at,service_date,created_at)
    SELECT id,person_id,full_name,age,school,inviter,contact,review_status,reviewed_by,reviewed_at::timestamptz,
      service_date::date,created_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,person_id bigint,full_name text,age integer,school text,inviter text,contact text,review_status text,
      reviewed_by bigint,reviewed_at timestamptz,service_date date,created_at timestamptz)`, vipRegistrations);

  const checkinPlan = [];
  for (const vip of plan.vipPlan) {
    for (const date of vip.validDates) checkinPlan.push({
      registration_id: vip.registrationId,
      date_key: date,
      status: 'valid',
      validated_by: actor?.id || null,
      validated_at: stamp(date, 13, 0),
      created_at: stamp(date, 12, 45),
    });
    if (vip.pendingDate) checkinPlan.push({
      registration_id: vip.registrationId,
      date_key: vip.pendingDate,
      status: 'pending',
      validated_by: null,
      validated_at: null,
      created_at: stamp(vip.pendingDate, 12, 55),
    });
  }
  const checkinIds = await reserveIds(client, 'vip_checkins', checkinPlan.length);
  const checkins = checkinPlan.map((checkin, index) => ({ id: checkinIds[index], ...checkin }));
  await bulkInsert(client, `INSERT INTO public.vip_checkins(id,registration_id,date_key,status,validated_by,validated_at,created_at)
    SELECT id,registration_id,date_key::date,status,validated_by,validated_at::timestamptz,created_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,registration_id bigint,date_key date,status text,validated_by bigint,validated_at timestamptz,created_at timestamptz)`, checkins);

  const eligibleVips = plan.vipPlan.filter(vip => vip.validDates.length >= 4).slice(0, 5);
  const giftIds = await reserveIds(client, 'vip_gift_handouts', eligibleVips.length);
  await bulkInsert(client, `INSERT INTO public.vip_gift_handouts(id,person_id,registration_id,marked_by,marked_by_name,marked_at)
    SELECT id,person_id,registration_id,marked_by,marked_by_name,marked_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,person_id bigint,registration_id bigint,marked_by bigint,marked_by_name text,marked_at timestamptz)`, eligibleVips.map((vip, index) => ({
    id: giftIds[index],
    person_id: vip.person.id,
    registration_id: vip.registrationId,
    marked_by: actor?.id || null,
    marked_by_name: actor?.display_name || 'LIFEGEN Admin',
    marked_at: stamp(vip.validDates.at(-1), 15, 0),
  })));

  const youthCategory = ['student', 'working_student', 'student', 'not_studying', 'unable_to_continue', 'student', 'working_student', 'student', 'not_studying', 'student', 'young_professional', 'student'];
  const youthEducation = ['currently_studying', 'working_student', 'currently_studying', 'out_of_school', 'currently_als', 'currently_studying', 'working_student', 'currently_studying', 'out_of_school', 'currently_studying', 'graduated', 'currently_studying'];
  const youthGrade = ['senior_high_grade_11', 'college_first_year', 'senior_high_grade_12', null, 'als_senior_high', 'junior_high_grade_10', 'college_second_year', 'senior_high_grade_11', 'senior_high_grade_12', 'college_first_year', 'college_fourth_year', 'junior_high_grade_9'];
  const nextGuardianName = demoNameAllocator([...existingPeople, ...plan.people]);
  const guardians = plan.youthPeople.map(person => {
    const { first, last } = nextGuardianName(person.sex === 'male' ? 'girls' : 'boys');
    return `${first} ${last}`;
  });
  const categoryRows = plan.youthPeople.map((person, index) => ({ person_id: person.id, category: youthCategory[index], updated_by: actor?.id || null }));
  await bulkInsert(client, `INSERT INTO public.youth_welfare_categories(person_id,category,updated_by)
    SELECT person_id,category,updated_by FROM jsonb_to_recordset($1::jsonb) AS x(person_id bigint,category text,updated_by bigint)`, categoryRows);

  const welfareRows = plan.youthPeople.map((person, index) => {
    const verified = index % 3 !== 0;
    const lcsol = index % 2 === 0;
    const reasons = ['out_of_school', 'currently_als'].includes(youthEducation[index]) ? ['financial_problem'] : [];
    return {
      person_id: person.id,
      messenger_facebook_name: person.full_name,
      complete_address: 'Angeles City, Pampanga',
      contact_number: null,
      parent_guardian_name: guardians[index],
      parent_guardian_contact: null,
      cell_leader_person_id: person.youthGroup.leader.id,
      cell_leader_manual_name: null,
      education_status: youthEducation[index],
      grade_year_level: youthGrade[index],
      school_stop_period: reasons.length ? (index % 2 ? 'last_school_year' : 'current_ay_2026_2027') : null,
      school_stop_reasons: reasons,
      continue_studies: index % 4 === 0 ? 'yes_need_help' : 'yes_definitely',
      church_invited_at: person.date_registered,
      lcsol_enrolled: lcsol,
      lcsol_status: lcsol ? (index % 2 ? 'currently_in_consolidation' : 'sol_1') : 'not_yet_started',
      welfare_consent_at: now,
      welfare_consent_version: YOUTH_WELFARE_CONSENT_VERSION,
      verification_status: verified ? 'verified' : 'pending',
      verified_by: verified ? actor?.id || null : null,
      verified_at: verified ? now : null,
      source: 'staff_entry',
      created_by: actor?.id || null,
      updated_by: actor?.id || null,
      care_status: ['doing_well', 'monitor', 'needs_support', 'doing_well'][index % 4],
      care_status_reviewed_at: now,
    };
  });
  await bulkInsert(client, `INSERT INTO public.youth_welfare_records(
      person_id,messenger_facebook_name,complete_address,contact_number,parent_guardian_name,parent_guardian_contact,
      cell_leader_person_id,cell_leader_manual_name,education_status,grade_year_level,school_stop_period,school_stop_reasons,
      continue_studies,church_invited_at,lcsol_enrolled,lcsol_status,welfare_consent_at,welfare_consent_version,
      verification_status,verified_by,verified_at,source,created_by,updated_by,care_status,care_status_reviewed_at)
    SELECT person_id,messenger_facebook_name,complete_address,contact_number,parent_guardian_name,parent_guardian_contact,
      cell_leader_person_id,cell_leader_manual_name,education_status,grade_year_level,school_stop_period,school_stop_reasons,
      continue_studies,church_invited_at::date,lcsol_enrolled,lcsol_status,welfare_consent_at::timestamptz,welfare_consent_version,
      verification_status,verified_by,verified_at::timestamptz,source,created_by,updated_by,care_status,care_status_reviewed_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(
      person_id bigint,messenger_facebook_name text,complete_address text,contact_number text,parent_guardian_name text,
      parent_guardian_contact text,cell_leader_person_id bigint,cell_leader_manual_name text,education_status text,
      grade_year_level text,school_stop_period text,school_stop_reasons text[],continue_studies text,church_invited_at date,
      lcsol_enrolled boolean,lcsol_status text,welfare_consent_at timestamptz,welfare_consent_version text,
      verification_status text,verified_by bigint,verified_at timestamptz,source text,created_by bigint,updated_by bigint,
      care_status text,care_status_reviewed_at timestamptz)`, welfareRows);

  const calendarEvents = [
    { title: 'Youth Connect Night', description: 'An evening for worship, friends and a short message.', category: 'youth', offset: 4, start: '18:00', end: '20:00', location: 'Lifegiver Church of Faith — Central' },
    { title: 'Community Pantry Outreach', description: 'Serve neighbours with care packs and prayer.', category: 'outreach', offset: 8, start: '09:00', end: '12:00', location: 'Balibago community hub' },
    { title: 'Worship and Prayer Evening', description: 'A simple evening of worship and prayer together.', category: 'worship', offset: 13, start: '18:30', end: '20:00', location: 'Lifegiver Church of Faith — Central' },
    { title: 'Cell Leaders Huddle', description: 'A short training and encouragement gathering for Cell Leaders.', category: 'lifegroup', offset: 18, start: '16:00', end: '17:30', location: 'Lifegiver Church of Faith — Central' },
    { title: 'Family Fellowship Sunday', description: 'Bring a friend and stay for fellowship after service.', category: 'special', offset: 24, start: '13:00', end: '15:00', location: 'Lifegiver Church of Faith — Central' },
    { title: 'Prayer Walk for Angeles', description: 'Walk together and pray for the community.', category: 'prayer', offset: 31, start: '07:00', end: '08:00', location: 'Angeles City' },
    { title: 'Neighbourhood Serve Day', description: 'A practical morning of service led by the Networks.', category: 'outreach', offset: -9, start: '08:00', end: '11:00', location: 'Pulungbulu' },
    { title: 'LIFEGEN Youth Fellowship', description: 'Games, snacks and a conversation about faith.', category: 'youth', offset: -20, start: '17:00', end: '19:00', location: 'Lifegiver Church of Faith — Central' },
  ].map(event => ({ ...event, event_date: addDays(todayKey, event.offset) }));
  const eventIds = await reserveIds(client, 'calendar_events', calendarEvents.length);
  await bulkInsert(client, `INSERT INTO public.calendar_events(
      id,title,description,location,category,event_date,start_time,end_time,all_day,is_published,is_demo,created_by)
    SELECT id,title,description,location,category,event_date::date,start_time::time,end_time::time,all_day,is_published,is_demo::boolean,created_by
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,title text,description text,location text,category text,event_date date,start_time time,end_time time,
      all_day boolean,is_published boolean,is_demo boolean,created_by bigint)`, calendarEvents.map((event, index) => ({
    id: eventIds[index],
    title: event.title,
    description: event.description,
    location: event.location,
    category: event.category,
    event_date: event.event_date,
    start_time: event.start,
    end_time: event.end,
    all_day: false,
    is_published: true,
    is_demo: true,
    created_by: actor?.id || null,
  })));

  const communitySpecs = [
    { type: 'prayer', author: null, anonymous: true, content: 'Please pray for wisdom and peace for our family this week.' },
    { type: 'testimony', author: plan.people[12].full_name, anonymous: false, content: 'I am grateful for the people who checked in on me and helped me feel at home.' },
    { type: 'praise', author: plan.people[48].full_name, anonymous: false, content: 'Thankful for a safe week, good conversations, and a chance to serve together.' },
    { type: 'prayer', author: plan.people[74].full_name, anonymous: false, content: 'Please pray for students preparing for exams and for their families.' },
    { type: 'praise', author: null, anonymous: true, content: 'Grateful for the small moments of kindness we saw in our neighbourhood.' },
    { type: 'testimony', author: plan.people[93].full_name, anonymous: false, content: 'Our Cell has been encouraging one another to make time for prayer.' },
    { type: 'prayer', author: null, anonymous: true, content: 'Praying for strength and hope for everyone looking for work.' },
    { type: 'praise', author: plan.people[116].full_name, anonymous: false, content: 'Praise God for another joyful gathering and new friends at the table.' },
  ];
  const postIds = await reserveIds(client, 'community_posts', communitySpecs.length);
  const posts = communitySpecs.map((post, index) => ({
    id: postIds[index],
    type: post.type,
    author: post.anonymous ? null : post.author,
    content: post.content,
    is_anonymous: post.anonymous,
    is_hidden: false,
    is_demo: true,
    created_at: stamp(addDays(todayKey, -((index * 3 + 1) % 24)), 10 + (index % 8), 10),
  }));
  await bulkInsert(client, `INSERT INTO public.community_posts(id,type,author,content,is_anonymous,is_hidden,is_demo,created_at)
    SELECT id,type,author,content,is_anonymous,is_hidden,is_demo::boolean,created_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(
      id bigint,type text,author text,content text,is_anonymous boolean,is_hidden boolean,is_demo boolean,created_at timestamptz)`, posts);
  const reactions = posts.filter(post => post.type === 'prayer').flatMap((post, postIndex) => Array.from({ length: 3 + postIndex }, (_, index) => ({
    post_id: post.id,
    visitor_hash: createHash('sha256').update(`lifegen-demo-prayer-${post.id}-${index}`).digest('hex'),
    created_at: stamp(addDays(todayKey, -postIndex), 11 + index, 0),
  })));
  await bulkInsert(client, `INSERT INTO public.prayer_reactions(post_id,visitor_hash,created_at)
    SELECT post_id,visitor_hash,created_at::timestamptz
    FROM jsonb_to_recordset($1::jsonb) AS x(post_id bigint,visitor_hash text,created_at timestamptz)`, reactions);

  await client.query(`INSERT INTO public.monthly_prizes(month,description,is_demo)
    VALUES($1,$2,true) ON CONFLICT(month,is_demo)
    DO UPDATE SET description=EXCLUDED.description,updated_at=now()`, [todayKey.slice(0, 7), 'Demo prize: family care pack and grocery gift bundle']);
  return { people: peopleRows.length, networks: plan.networks.length, cells: plan.cells.length, meetings: meetings.length, vip_registrations: vipRegistrations.length };
}

export async function loadDemoChurch(actor) {
  return transaction(async client => {
    const existing = await readCounts(client);
    if (existing.complete) return { ...existing, message: 'The full demo church is already loaded.' };
    let replaced = false;
    if (existing.loaded) {
      await removeDemoGraph(client);
      replaced = true;
    }
    const created = await seedDemoChurch(client, actor);
    const status = await readCounts(client);
    await logAction(client, actor, 'demo_data', null, replaced ? 'replace_demo_church' : 'load_demo_church', {
      counts: status.counts,
      created,
      real_records_changed: false,
    });
    return { ...status, message: 'Full fictional demo church loaded. Real records were left unchanged.', replaced_existing_demo: replaced };
  });
}

export async function removeDemoChurch(actor) {
  return transaction(async client => {
    const result = await removeDemoGraph(client);
    if (!result.removed) return { ...result.before, message: 'There is no demo data to remove.' };
    const after = await readCounts(client);
    await logAction(client, actor, 'demo_data', null, 'remove_demo_church', {
      removed_counts: result.before.counts,
      real_records_changed: false,
    });
    return { ...after, message: 'Demo data removed. Real records were left unchanged.', removed_counts: result.before.counts };
  });
}
