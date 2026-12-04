// Sunday attendance restoration (database/018_restore_attendance.sql +
// src/attendance.js + the Admin Attendance page).
//
// Two layers, matching how this repository already checks features:
//  1. Static wiring — the migration, the API methods, the admin routes/views
//     and the docs are asserted against the shipped source.
//  2. Behaviour — the real SQL runs on an in-memory PostgreSQL (PGlite) for
//     every path the migration must survive: the legacy rename-back, the
//     recreate-after-drop path, mark/undo/mirror/report lifecycles and
//     idempotent re-runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

// A fixed "today" that is a Sunday (Asia/Manila), so the roster, the future
// guard and the report window are deterministic.
process.env.NODE_ENV = 'test';
process.env.APP_TEST_DATE = '2026-12-06';

import {
  resetAttendanceCache, attendanceReady, listSundays, readSunday,
  markAttendance, undoAttendance, updateServiceNotes, attendanceReport,
  personAttendance, attendanceDashboardSummary, mirrorVipAttendance,
} from '../src/attendance.js';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const MIGRATIONS = path.join(root, 'database');
const ACTOR = { id: 1, display_name: 'Test Staff' };
const SUNDAY = '2026-12-06';      // APP_TEST_DATE, a Sunday
const LAST_SUNDAY = '2026-11-29'; // the previous Sunday

async function freshDb({ skip = [] } = {}) {
  const db = new PGlite();
  for (const file of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    if (skip.includes(file.replace(/\.sql$/, ''))) continue;
    await db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
  }
  return db;
}

async function seed(db) {
  await db.query(`INSERT INTO staff_users(id,username,display_name,password_hash,role_id) VALUES(1,'tester','Test Staff','scrypt$test','staff')`);
  const person = (id, code, first, last, status, archived) => db.query(
    `INSERT INTO people(id,person_code,first_name,last_name,status,date_registered,archived_at)
     VALUES($1,$2,$3,$4,$5,'2026-11-01',$6)`,
    [id, code, first, last, status, archived || null]);
  await person(1, 'LG-2026-0001', 'Ana', 'Cruz', 'regular', null);
  await person(2, 'LG-2026-0002', 'Maria', 'Villanueva', 'first_timer', null);
  await person(3, 'LG-2026-0003', 'Juan', 'Reyes', 'inactive', null);
  await person(4, 'LG-2026-0004', 'Carlo', 'Tan', 'member', '2026-11-15 00:00:00+08');
}

const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];

// ---------------------------------------------------------------------------
// 1. Static wiring
// ---------------------------------------------------------------------------

test('migration 018 restores the legacy tables and rebuilds them when they are gone', () => {
  const sql = read('database/018_restore_attendance.sql').replace(/--[^\n]*/g, '');
  for (const table of ['services', 'records', 'audit']) {
    assert.match(sql, new RegExp(`ALTER TABLE legacy_${table} RENAME TO ${table}`), table);
    assert.match(sql, new RegExp(`CREATE TABLE ${table} \\(`), table);
  }
  // Guarded, re-runnable, and it never overwrites existing staff history.
  assert.match(sql, /to_regclass\('public\.legacy_services'\)/);
  assert.match(sql, /ON CONFLICT \(service_id,person_id\) DO NOTHING/);
  assert.match(sql, /INSERT INTO schema_migrations \(version\)\s*VALUES \('018_restore_attendance'\)/);
  assert.match(sql, /SET CONSTRAINTS ALL IMMEDIATE/);
  assert.match(sql, /pg_advisory_xact_lock\(72114026\)/);
  // The VIP mirror backfill is present and classified.
  assert.match(sql, /'first_timer' ELSE 'returning' END/);
  assert.match(sql, /UPDATE id_counters SET last_id=GREATEST/);
});

test('the tracker API exposes the attendance methods with the right permissions', () => {
  const app = read('src/app.js');
  assert.match(app, /from '\.\/attendance\.js'/);
  for (const method of ['attendanceOverview', 'attendanceSunday', 'attendanceReport', 'personAttendance']) {
    assert.match(app, new RegExp(`${method}:\\['people:view',false\\]`), method);
    assert.ok(app.includes(`if(name==='${method}')`), method);
  }
  for (const method of ['mark', 'undoMark', 'updateService']) {
    assert.match(app, new RegExp(`${method}:\\['people:write',true\\]`), method);
    assert.ok(app.includes(`if(name==='${method}')`), method);
  }
  // No dead references to unimported functions remain.
  assert.doesNotMatch(app, /markAttendance\(args\[0\],args\[1\]/);
});

test('validating a VIP check-in mirrors the general roster', () => {
  const app = read('src/app.js');
  assert.match(app, /mirrorVipAttendance\(client,\{personId:c\.person_id,dateKey:c\.date_key,valid,actor\}\)/);
  const attendance = read('src/attendance.js');
  // The mirror never overwrites a staff mark and only removes its own rows.
  assert.match(attendance, /WHERE records\.source='vip'/);
  assert.match(attendance, /DELETE FROM records WHERE service_id=\$1 AND person_id=\$2 AND source='vip'/);
});

test('the admin portal routes, links and fetches the restored attendance feature', () => {
  const shell = read('public/admin/js/app.js');
  assert.match(shell, /import \{ renderAttendance \} from '\.\/views\/attendance\.js'/);
  assert.match(shell, /view: renderAttendance, nav: 'attendance', perm: 'people:view'/);
  assert.match(shell, /navLink\('#\/attendance', 'attendance', 'Attendance'/);
  const api = read('public/admin/js/api.js');
  for (const method of ['attendanceOverview', 'attendanceSunday', 'attendanceReport', 'personAttendance', 'mark', 'undoMark', 'updateService']) {
    assert.ok(api.includes(`'${method}'`), method);
  }
  const view = read('public/admin/js/views/attendance.js');
  for (const needle of ['api.attendanceOverview()', 'api.attendanceSunday(', 'api.attendanceReport(', 'api.mark(', 'api.undoMark(', 'api.updateService(', 'Sunday roster', 'Weekly report', 'err?.status === 503']) {
    assert.ok(view.includes(needle), needle);
  }
  const dashboard = read('public/admin/js/views/dashboard.js');
  assert.match(dashboard, /d\.attendance/);
  const person = read('public/admin/js/views/person.js');
  assert.match(person, /id="personAttendance"/);
  const readModel = read('src/read-model.js');
  assert.match(readModel, /attendanceDashboardSummary/);
});

test('the retirement docs no longer contradict the restored feature', () => {
  assert.match(read('docs/supabase-remove-attendance.sql'), /SUPERSEDED — DO NOT RUN ANYMORE/);
  assert.match(read('src/app.js'), /Sunday attendance is recorded for everyone on the church roster/);
});

// ---------------------------------------------------------------------------
// 2. Behaviour on real SQL (PGlite)
// ---------------------------------------------------------------------------

test('attendance lifecycle: mark, correct, undo, mirror, report, dashboard', async () => {
  const db = await freshDb();
  resetAttendanceCache();
  try {
    await seed(db);
    assert.equal(await attendanceReady(db), true);

    // The picker offers calendar Sundays even before anything is recorded.
    const overview = await listSundays(db);
    assert.deepEqual(overview.sundays, []);
    assert.ok(overview.suggested);

    // Empty roster: the two active people; inactive and archived are excluded.
    let sunday = await readSunday(db, SUNDAY);
    assert.equal(sunday.counts.roster_total, 2);
    assert.equal(sunday.counts.unmarked, 2);
    assert.equal(sunday.service, null);

    // Guards: future Sundays, non-Sundays, archived and inactive people.
    await assert.rejects(markAttendance(db, { date: '2026-12-13', personId: 1, status: 'present', classification: null, actor: ACTOR }), (e) => e.status === 400);
    await assert.rejects(markAttendance(db, { date: '2026-12-07', personId: 1, status: 'present', classification: null, actor: ACTOR }), (e) => e.status === 400);
    await assert.rejects(markAttendance(db, { date: SUNDAY, personId: 4, status: 'present', classification: null, actor: ACTOR }), (e) => e.status === 409);
    await assert.rejects(markAttendance(db, { date: SUNDAY, personId: 3, status: 'present', classification: null, actor: ACTOR }), (e) => e.status === 409);

    // First mark: classification is inferred (no prior attendance = first timer)
    // and the person's date_first_attended is maintained, as before 017.
    const first = await markAttendance(db, { date: SUNDAY, personId: 1, status: 'present', classification: null, actor: ACTOR });
    assert.equal(first.classification, 'first_timer');
    assert.equal(first.updated, false);
    assert.equal((await one(db, `SELECT date_first_attended::text AS d FROM people WHERE id=1`)).d, SUNDAY);

    // A correction replaces the mark and is audited as an update.
    const second = await markAttendance(db, { date: SUNDAY, personId: 1, status: 'present', classification: 'returning', actor: ACTOR });
    assert.equal(second.updated, true);
    const auditActions = (await db.query(`SELECT action FROM audit WHERE person_id=1 ORDER BY id`)).rows.map((r) => r.action);
    assert.deepEqual(auditActions, ['mark', 'update']);

    // Absent needs no classification (the 001 CHECK constraint enforces this).
    await markAttendance(db, { date: SUNDAY, personId: 2, status: 'absent', classification: 'first_timer', actor: ACTOR });
    const absentRow = await one(db, `SELECT status, classification FROM records r JOIN services s ON s.id=r.service_id WHERE s.service_date=$1::date AND r.person_id=2`, [SUNDAY]);
    assert.deepEqual(absentRow, { status: 'absent', classification: null });

    sunday = await readSunday(db, SUNDAY);
    assert.equal(sunday.counts.present, 1);
    assert.equal(sunday.counts.returning, 1);
    assert.equal(sunday.counts.first_timer, 0);
    assert.equal(sunday.counts.absent, 1);
    assert.equal(sunday.counts.unmarked, 0);
    assert.ok(sunday.service, 'the services row was created by the first mark');

    // VIP mirror: a validated check-in from LAST_SUNDAY joins the roster as
    // present with source='vip', and re-mirroring never duplicates.
    await db.query(`INSERT INTO vip_registrations(id,person_id,full_name,age,school,inviter,contact) VALUES(501,2,'Maria Villanueva',20,'School','Inviter','09170000000')`);
    await db.query(`INSERT INTO vip_checkins(id,registration_id,date_key,status,validated_by,validated_at) VALUES(601,501,$1::date,'valid',1,$2)`, [LAST_SUNDAY, `${LAST_SUNDAY} 15:30:00+08`]);
    const mirrored = await mirrorVipAttendance(db, { personId: 2, dateKey: LAST_SUNDAY, valid: true, actor: ACTOR });
    assert.equal(mirrored.mirrored, true);
    assert.equal(mirrored.classification, 'first_timer');
    await mirrorVipAttendance(db, { personId: 2, dateKey: LAST_SUNDAY, valid: true, actor: ACTOR });
    assert.equal((await one(db, `SELECT count(*)::int AS n FROM records r JOIN services s ON s.id=r.service_id WHERE s.service_date=$1::date`, [LAST_SUNDAY])).n, 1);

    // The profile history merges both sources, one entry per Sunday. The
    // absent mark is not an attended Sunday, so only the VIP Sunday counts.
    const history = await personAttendance(db, 2);
    assert.equal(history.sundays_attended, 1);
    assert.ok(history.history.some((h) => h.date === LAST_SUNDAY && h.status === 'present' && h.source === 'vip'));
    assert.ok(history.history.some((h) => h.date === SUNDAY && h.status === 'absent'));

    // A staff mark wins: re-validation must not flip it, and invalidating the
    // check-in removes only the mirrored row.
    await markAttendance(db, { date: SUNDAY, personId: 2, status: 'present', classification: 'first_timer', actor: ACTOR });
    const afterStaff = await mirrorVipAttendance(db, { personId: 2, dateKey: SUNDAY, valid: true, actor: ACTOR });
    assert.equal(afterStaff.mirrored, false);
    assert.equal((await one(db, `SELECT source FROM records r JOIN services s ON s.id=r.service_id WHERE s.service_date=$1::date AND r.person_id=2`, [SUNDAY])).source, 'staff');
    await mirrorVipAttendance(db, { personId: 2, dateKey: SUNDAY, valid: false, actor: ACTOR });
    assert.equal((await one(db, `SELECT source FROM records r JOIN services s ON s.id=r.service_id WHERE s.service_date=$1::date AND r.person_id=2`, [SUNDAY])).source, 'staff');

    // Undo removes the mark and leaves an audit trail.
    const undone = await undoAttendance(db, { date: SUNDAY, personId: 2, actor: ACTOR });
    assert.equal(undone.undone, true);
    assert.equal((await db.query(`SELECT 1 FROM records r JOIN services s ON s.id=r.service_id WHERE s.service_date=$1::date AND r.person_id=2`, [SUNDAY])).rows.length, 0);
    await assert.rejects(undoAttendance(db, { date: SUNDAY, personId: 2, actor: ACTOR }), (e) => e.status === 404);

    // Service notes persist.
    const noted = await updateServiceNotes(db, { date: SUNDAY, notes: 'Baptism Sunday', actor: ACTOR });
    assert.equal(noted.notes, 'Baptism Sunday');

    // Weekly report across three Sundays.
    const report = await attendanceReport(db, { from: '2026-11-22', to: SUNDAY });
    assert.equal(report.weeks.length, 3);
    const byDate = Object.fromEntries(report.weeks.map((w) => [w.date, w]));
    assert.equal(byDate[LAST_SUNDAY].present, 1);
    assert.equal(byDate[SUNDAY].present, 1);
    assert.equal(byDate[SUNDAY].absent, 0);
    assert.equal(byDate['2026-11-22'].present, 0);
    const ana = report.people.find((p) => p.person_id === 1);
    assert.equal(ana.sundays_attended, 1);
    assert.equal(ana.attendance_rate, 0.33);
    await assert.rejects(attendanceReport(db, { from: '2024-01-01', to: SUNDAY }), (e) => e.status === 400);

    // Dashboard summary: latest Sunday + a short trend, oldest first.
    const summary = await attendanceDashboardSummary(db);
    assert.equal(summary.last_sunday.date, SUNDAY);
    assert.equal(summary.last_sunday.present, 1);
    assert.deepEqual(summary.sundays.map((w) => w.date), [LAST_SUNDAY, SUNDAY]);

    // Re-running the migration is a no-op that changes nothing.
    const before = (await db.query(`SELECT count(*)::int AS n FROM records`)).rows[0].n;
    await db.exec(read('database/018_restore_attendance.sql'));
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM records`)).rows[0].n, before);
  } finally { await db.close(); }
});

test('migration 018 renames the legacy tables back with their history intact', async () => {
  // A database frozen at 017: the tables are legacy_*, as in production today.
  const db = await freshDb({ skip: ['018_restore_attendance'] });
  resetAttendanceCache();
  try {
    assert.equal((await one(db, `SELECT to_regclass('public.services') AS t`)).t, null);
    assert.equal(await attendanceReady(db), false);
    await assert.rejects(readSunday(db, SUNDAY), (e) => e.status === 503);

    await seed(db);
    await db.query(`INSERT INTO legacy_services(id,service_date,notes) VALUES(900,'2026-11-29','Legacy service')`);
    await db.query(`INSERT INTO legacy_records(id,service_id,person_id,status,classification,source) VALUES(901,900,1,'present','returning','staff')`);
    await db.query(`INSERT INTO legacy_audit(id,action,old_status,new_status) VALUES(902,'mark',NULL,'present')`);

    await db.exec(read('database/018_restore_attendance.sql'));
    resetAttendanceCache();
    assert.equal((await one(db, `SELECT to_regclass('public.services') AS t`)).t, 'services');
    assert.equal((await one(db, `SELECT to_regclass('public.legacy_services') AS t`)).t, null);

    // The historical row is back and readable through the restored page.
    const sunday = await readSunday(db, '2026-11-29');
    assert.equal(sunday.counts.present, 1);
    assert.equal(sunday.roster[0].classification, 'returning');
    assert.equal(sunday.service.notes, 'Legacy service');
    assert.equal((await one(db, `SELECT count(*)::int AS n FROM audit WHERE id=902`)).n, 1);
    // The allocator will not reissue the restored ids.
    assert.ok(Number((await one(db, `SELECT last_id FROM id_counters WHERE entity='records'`)).last_id) >= 901);
    assert.ok(Number((await one(db, `SELECT last_id FROM id_counters WHERE entity='services'`)).last_id) >= 900);
  } finally { await db.close(); }
});

test('migration 018 recreates the tables after the old drop script and refills VIP history', async () => {
  const db = await freshDb();
  resetAttendanceCache();
  try {
    await seed(db);
    await db.query(`INSERT INTO vip_registrations(id,person_id,full_name) VALUES(501,2,'Maria Villanueva')`);
    await db.query(`INSERT INTO vip_checkins(id,registration_id,date_key,status,validated_at) VALUES(601,501,'2026-11-29','valid','2026-11-29 15:30:00+08')`);

    // Simulate docs/supabase-remove-attendance.sql having been run.
    await db.exec(`DROP TABLE records; DROP TABLE audit; DROP TABLE services;`);
    resetAttendanceCache();
    assert.equal(await attendanceReady(db), false);

    await db.exec(read('database/018_restore_attendance.sql'));
    resetAttendanceCache();
    assert.equal(await attendanceReady(db), true);

    // Empty again, except the VIP history the migration rescues from
    // vip_checkins: one Sunday, one present row with source='vip'.
    const sunday = await readSunday(db, '2026-11-29');
    assert.equal(sunday.counts.present, 1);
    assert.equal(sunday.roster.find((p) => p.person_id === 2).classification, 'first_timer');
    assert.equal((await one(db, `SELECT source FROM records`)).source, 'vip');
    assert.ok(Number((await one(db, `SELECT last_id FROM id_counters WHERE entity='records'`)).last_id) >= 1);
    // The live-update trigger was recreated with the table.
    const triggers = (await db.query(`SELECT tgname FROM pg_trigger WHERE tgrelid='records'::regclass AND NOT tgisinternal`)).rows.map((r) => r.tgname);
    assert.ok(triggers.includes('lifegen_changed'));
  } finally { await db.close(); }
});