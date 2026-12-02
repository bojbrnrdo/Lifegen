import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDemoChurchPlan, statusFromCounts } from '../src/demo-data.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const sunday = date => new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
const normalizedName = person => `${person.first_name} ${person.last_name}`.replace(/\s+/g, ' ').trim().toLowerCase();

const fullCounts = {
  people: 260,
  networks: 8,
  pastor_networks: 2,
  lifegroups: 44,
  cells: 36,
  lifegroup_memberships: 260,
  lifegroup_meetings: 264,
  lifegroup_meeting_attendance: 1560,
  vip_registrations: 24,
  valid_vip_checkins: 84,
  vip_gift_handouts: 5,
  calendar_events: 8,
  community_posts: 8,
  prayer_reactions: 12,
  youth_welfare_categories: 12,
  youth_welfare_records: 12,
  monthly_prizes: 1,
};

test('the full demo plan has the requested fictional church hierarchy and activity', () => {
  const plan = buildDemoChurchPlan('2026-12-01');
  assert.equal(plan.people.length, 260);
  assert.equal(plan.pastors.length, 2);
  assert.equal(plan.networks.length, 8);
  assert.equal(plan.pastorNetworks.length, 2);
  assert.equal(plan.networks.filter(network => !network.pastor).length, 6);
  assert.equal(plan.cells.length, 36);
  assert.equal(plan.groups.length, 44);
  assert.equal(plan.youthPeople.length, 12);
  assert.equal(plan.vipPlan.length, 24);
  assert.equal(plan.sundays.length, 6);
  assert.equal(plan.groups.length * plan.sundays.length, 264);
  assert.ok(plan.sundays.every(sunday));

  for (const network of plan.networks.filter(item => !item.pastor)) {
    assert.ok(network.parent?.pastor, `${network.name} should sit under one of the two pastors`);
    assert.equal(plan.cells.filter(cell => cell.network === network).length, 6, `${network.name} should have six Cells`);
  }
  for (const cell of plan.cells) {
    assert.equal(cell.members.length, 6, `${cell.name} should have a six-person sample roster`);
    assert.equal(cell.leader.sex, cell.gender === 'boys' ? 'male' : 'female');
    assert.ok(cell.members.every(person => person.cell === cell));
  }
  for (const vip of plan.vipPlan) {
    assert.ok(vip.validDates.length >= 1 && vip.validDates.length <= 6);
    assert.ok(vip.validDates.every(sunday));
    assert.ok(sunday(vip.serviceDate));
    if (vip.pendingDate) {
      assert.ok(sunday(vip.pendingDate));
      assert.ok(!vip.validDates.includes(vip.pendingDate));
    }
  }
});

test('demo names remain unique against one another and existing people', () => {
  const existing = [
    { first_name: 'miguel', last_name: 'REYES' },
    { first_name: 'Angela', last_name: 'reyes' },
    { first_name: 'Daniel', last_name: 'Santos' },
  ];
  const plan = buildDemoChurchPlan('2026-12-01', existing);
  const seen = new Set(existing.map(normalizedName));
  for (const person of plan.people) {
    const key = normalizedName(person);
    assert.ok(!seen.has(key), `duplicate demo/existing name: ${key}`);
    seen.add(key);
  }
});

test('demo completeness requires the full six-week, VIP, calendar, community and welfare sample', () => {
  const result = statusFromCounts(fullCounts);
  assert.equal(result.loaded, true);
  assert.equal(result.demo_loaded, true);
  assert.equal(result.complete, true);
  assert.deepEqual(statusFromCounts({ ...fullCounts, people: 259 }).complete, false);
  assert.equal(statusFromCounts({ ...fullCounts, lifegroup_meetings: 263 }).complete, false);
  assert.equal(statusFromCounts({ ...fullCounts, valid_vip_checkins: 83 }).complete, false);
  assert.equal(statusFromCounts({ ...fullCounts, monthly_prizes: 0 }).complete, false);
  assert.equal(statusFromCounts({}).loaded, false);
  assert.equal(statusFromCounts({ monthly_prizes: 1 }).loaded, true);
});

test('the migration adds demo markers without changing existing rows and permits a demo prize beside a real prize', () => {
  const migration = read('../database/018_demo_data.sql');
  assert.match(migration, /community_posts\s+ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false/);
  assert.match(migration, /monthly_prizes\s+ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false/);
  assert.match(migration, /PRIMARY KEY \(month,is_demo\)/);
  assert.match(migration, /VALUES \('018_demo_data'\)/);
  assert.match(migration, /BEGIN;[\s\S]*COMMIT;/);
});

test('demo removal is guarded against demo-to-real references and deletes demo-owned rows in dependency order', () => {
  const source = read('../src/demo-data.js');
  assert.match(source, /demo_people_in_real_groups/);
  assert.match(source, /demo_attendance_in_real_groups/);
  assert.match(source, /staff_linked_to_demo_people/);
  assert.match(source, /real_members_in_demo_groups/);
  assert.match(source, /real_attendance_in_demo_groups/);
  assert.match(source, /real_groups_in_demo_networks/);
  assert.match(source, /real_networks_under_demo_networks/);
  assert.match(source, /real_welfare_records_linked_to_demo_people/);
  assert.match(source, /DELETE FROM public\.community_posts WHERE is_demo=true/);
  assert.match(source, /DELETE FROM public\.lifegroup_meetings WHERE lifegroup_id=ANY/);
  assert.match(source, /DELETE FROM public\.lifegroups WHERE id=ANY\(\$1::bigint\[\]\) AND is_demo=true/);
  assert.match(source, /DELETE FROM public\.people WHERE id=ANY\(\$1::bigint\[\]\) AND is_demo=true/);
});

test('public reads exclude demo people, VIP sessions, events, prizes, leaders and community posts', () => {
  const calendar = read('../src/calendar.js');
  const api = read('../src/public-api.js');
  const announcement = read('../src/vip-announcement.js');
  assert.match(calendar, /includeDemo = false/);
  assert.match(calendar, /AND is_demo=false/);
  assert.match(api, /p\.is_demo=false WHERE s\.token_hash/);
  assert.match(api, /p\.is_demo=false WHERE v\."\$\{col\}"=\$1/);
  assert.match(api, /WHERE month=\$1 AND is_demo=false/);
  assert.match(api, /p\.is_demo=false ORDER BY p\.created_at DESC/);
  assert.match(api, /NOT is_hidden AND is_demo=false/);
  assert.match(api, /related_network\.is_demo=true OR related_leader\.is_demo=true OR parent_network\.is_demo=true/);
  assert.match(announcement, /p\.is_demo = false/);
});

test('Admin routes can load and remove demo data in live deployments and identify demo records', () => {
  const server = read('../src/app.js');
  const settings = read('../public/admin/js/views/settings.js');
  const admin = read('../public/admin/js/app.js');
  const registrations = read('../public/admin/js/views/registrations.js');
  const calendar = read('../public/admin/js/views/calendar.js');
  const community = read('../public/admin/js/views/community.js');
  assert.match(server, /demoLoad:\['settings:manage',true\]/);
  assert.match(server, /demoRemove:\['settings:manage',true\]/);
  assert.match(server, /if\(name==='demoLoad'\)return loadDemoChurch\(actor\)/);
  assert.match(server, /if\(name==='demoRemove'\)return removeDemoChurch\(actor\)/);
  assert.match(settings, /api\.demoLoad\(\)/);
  assert.match(settings, /api\.demoRemove\(\)/);
  assert.match(settings, /confirmWord:'REMOVE'/);
  assert.match(admin, /Fictional demo data is loaded/);
  assert.match(registrations, /r\.is_demo/);
  assert.match(registrations, /c\.is_demo/);
  assert.match(calendar, /e\.is_demo/);
  assert.match(community, /p\.is_demo/);
  assert.match(server, /p\.is_demo,coalesce\(a\.sundays_attended/);
  assert.match(server, /is_hidden,is_demo,created_at/);
});

test('the local demo seed command uses the database-backed seeder and keeps its local-only guard', () => {
  const script = read('../scripts/seed-demo.mjs');
  assert.match(script, /import \{loadDemoChurch\} from '\.\.\/src\/demo-data\.js'/);
  assert.match(script, /await loadDemoChurch\(publicUser\(user\)\)/);
  assert.match(script, /process\.env\.NODE_ENV==='production'/);
  assert.match(script, /process\.env\.LOCAL_DEMO!=='true'/);
  assert.match(script, /WHERE NOT is_demo LIMIT 1/);
  assert.doesNotMatch(script, /runDomain\('demoLoad'/);
});
