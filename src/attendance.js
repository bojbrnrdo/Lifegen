// General Sunday attendance — restored by database/018_restore_attendance.sql.
//
// Two attendance sources coexist and must not be confused:
//   records (services + records + audit)  the general Sunday roster every
//     active person can be marked present/absent on, with a first_timer /
//     returning classification, plus the per-status change audit.
//   vip_checkins                          the VIP portal source of truth that
//     drives the gift tracker and registration streaks (see src/vip-attendance.js).
//
// The two stay consistent with each other: when staff validates a VIP check-in
// the application mirrors it into `records` (source='vip'), and this module is
// the only place that mirroring is defined, so the definition cannot drift.
// Staff marks always win over mirrored rows — a manual mark is never overwritten
// by a re-validation, and invalidating a check-in only removes the mirrored row.
//
// Every function takes a `client` with a .query() method (the pg pool, a
// transaction client, or PGlite in tests) so callers control the transaction.
import { query as poolQuery, allocateId, logAction } from './db.js';
import { httpError, isSunday, today } from './domain.js';
import { sundaysBetween } from './vip-attendance.js';

// The pg pool behind the same .query() interface the transaction clients have,
// so read handlers can call these functions without opening a transaction.
export const poolRunner = { query: (text, params) => poolQuery(text, params) };

// ---------------------------------------------------------------------------
// Availability. The app is deployed before the migration may be applied, so
// every read/write degrades with a clear 503 instead of a raw SQL error.
// ---------------------------------------------------------------------------
const READY_CACHE_MS = 60_000;
let readyCache = null;

export async function attendanceReady(client = poolRunner) {
  if (readyCache && Date.now() - readyCache.at < READY_CACHE_MS) return readyCache.value;
  const { rows } = await client.query(
    "SELECT to_regclass('public.services') IS NOT NULL AS s, to_regclass('public.records') IS NOT NULL AS r, to_regclass('public.audit') IS NOT NULL AS a");
  const value = Boolean(rows[0]?.s && rows[0]?.r && rows[0]?.a);
  readyCache = { value, at: Date.now() };
  return value;
}

// Test/deploy hook: forget the cached availability answer (e.g. right after 018).
export function resetAttendanceCache() { readyCache = null; }

export async function requireAttendanceReady(client = poolRunner) {
  if (!(await attendanceReady(client))) {
    throw httpError(503, 'Sunday attendance is not set up on this database yet. An administrator must apply database/018_restore_attendance.sql (npm run db:migrate).');
  }
}

// ---------------------------------------------------------------------------
// Services (one row per Sunday)
// ---------------------------------------------------------------------------

/** The services row for a Sunday, creating it on first use. Ids come from the
 *  shared allocator, and the upsert keeps concurrent creators from colliding. */
export async function ensureService(client, date) {
  const found = await client.query('SELECT id, service_date::text AS service_date, service_type, notes FROM services WHERE service_date=$1::date', [date]);
  if (found.rows[0]) return found.rows[0];
  const id = await allocateId(client, 'services');
  await client.query('INSERT INTO services(id, service_date) VALUES($1,$2::date) ON CONFLICT (service_date) DO NOTHING', [id, date]);
  const row = await client.query('SELECT id, service_date::text AS service_date, service_type, notes FROM services WHERE service_date=$1::date', [date]);
  if (!row.rows[0]) throw httpError(500, 'The Sunday service row could not be created.');
  return row.rows[0];
}

export function validateSundayDate(value) {
  const date = String(value || '').trim();
  if (!isSunday(date)) throw httpError(400, 'Choose a Sunday (the date must be a real Sunday).');
  return date;
}

// ---------------------------------------------------------------------------
// Roster read for one Sunday
// ---------------------------------------------------------------------------

/** Everyone the roster covers: active, non-archived people. Deactivated and
 *  archived people are excluded, matching the person profile's promise that
 *  deactivated people "no longer appear on the Sunday attendance list". */
const ROSTER_WHERE = `p.archived_at IS NULL AND p.status <> 'inactive'`;

/** Sundays attended per person across BOTH sources, with the count before a
 *  given date so the UI can default the first-timer/returning classification. */
const ATTENDED_UNION = `(
  SELECT r.person_id, s.service_date AS d FROM records r JOIN services s ON s.id=r.service_id WHERE r.status='present'
  UNION
  SELECT vr.person_id, c.date_key AS d FROM vip_checkins c JOIN vip_registrations vr ON vr.id=c.registration_id WHERE c.status='valid'
)`;

export async function readSunday(client, value) {
  const date = validateSundayDate(value);
  await requireAttendanceReady(client);
  const svc = (await client.query('SELECT id, service_date::text AS service_date, service_type, notes FROM services WHERE service_date=$1::date', [date])).rows[0] || null;
  const { rows } = await client.query(`
    SELECT p.id, p.person_code, p.first_name, p.last_name, p.status, p.date_first_attended::text,
           r.id AS record_id, r.status AS att_status, r.classification, r.source, r.recorded_at, r.recorded_by_name,
           coalesce(a.sundays_attended,0)::int AS sundays_attended,
           coalesce(a.attended_before,0)::int AS attended_before,
           a.last_attended::text AS last_attended,
           v.checkin_status
      FROM people p
      LEFT JOIN records r ON r.person_id=p.id AND ($2::bigint IS NOT NULL AND r.service_id=$2::bigint)
      LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE d <= $1::date)::int AS sundays_attended,
               count(*) FILTER (WHERE d <  $1::date)::int AS attended_before,
               max(d) FILTER (WHERE d <= $1::date) AS last_attended
          FROM ${ATTENDED_UNION} t WHERE t.person_id=p.id
      ) a ON TRUE
      LEFT JOIN LATERAL (
        SELECT CASE WHEN count(*) FILTER (WHERE c.status='valid')>0   THEN 'valid'
                    WHEN count(*) FILTER (WHERE c.status='pending')>0 THEN 'pending'
                    WHEN count(*)>0                                  THEN 'invalid'
               END AS checkin_status
          FROM vip_checkins c JOIN vip_registrations vr ON vr.id=c.registration_id
         WHERE vr.person_id=p.id AND c.date_key=$1::date
      ) v ON TRUE
     WHERE ${ROSTER_WHERE}
     ORDER BY lower(p.last_name), lower(p.first_name), p.id`, [date, svc ? svc.id : null]);

  const roster = rows.map((r) => ({
    ...r,
    id: Number(r.id),
    person_id: Number(r.id),
    record_id: r.record_id == null ? null : Number(r.record_id),
    services_since: r.sundays_attended,
  }));
  const present = roster.filter((r) => r.att_status === 'present');
  const counts = {
    roster_total: roster.length,
    present: present.length,
    first_timer: present.filter((r) => r.classification === 'first_timer').length,
    returning: present.filter((r) => r.classification === 'returning').length,
    absent: roster.filter((r) => r.att_status === 'absent').length,
    unmarked: roster.filter((r) => !r.att_status).length,
    vip_validated: roster.filter((r) => r.checkin_status === 'valid').length,
  };
  return { date, today: today(), service: svc, counts, roster };
}

/** Recent Sundays that have a services row, newest first, with their marks. */
export async function listSundays(client, { limit = 26 } = {}) {
  await requireAttendanceReady(client);
  const capped = Math.min(Math.max(Number(limit) || 26, 1), 104);
  const { rows } = await client.query(`
    SELECT s.id, s.service_date::text AS date, s.service_type, s.notes,
           count(r.id) FILTER (WHERE r.status='present')::int AS present,
           count(r.id) FILTER (WHERE r.status='present' AND r.classification='first_timer')::int AS first_timers,
           count(r.id) FILTER (WHERE r.status='present' AND r.classification='returning')::int AS returning,
           count(r.id) FILTER (WHERE r.status='absent')::int AS absent,
           count(r.id)::int AS marked
      FROM services s LEFT JOIN records r ON r.service_id=s.id
     GROUP BY s.id ORDER BY s.service_date DESC LIMIT $1::int`, [capped]);
  // The picker also offers calendar Sundays with no marks yet: the 12 most
  // recent Sundays up to today, whether or not a services row exists.
  const t = today();
  const from = (() => { const d = new Date(`${t}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 84); return d.toISOString().slice(0, 10); })();
  const calendar = sundaysBetween(from, t).reverse();
  const recorded = new Set(rows.map((r) => r.date));
  const recent = [...new Set([...calendar, ...rows.map((r) => r.date)])].sort().reverse().slice(0, 26);
  // Default selection: the latest Sunday already marked, else the latest Sunday
  // that has already happened (today when today is Sunday).
  const suggested = rows.find((r) => r.marked > 0 && r.date <= t)?.date || (rows[0]?.date <= t ? rows[0].date : null) || calendar[0] || t;
  return { sundays: rows, recent, suggested, today: t };
}

// ---------------------------------------------------------------------------
// Writes: mark / undo / service notes
// ---------------------------------------------------------------------------

async function assertMarkablePerson(client, personId) {
  const { rows } = await client.query('SELECT id, first_name, last_name, status, archived_at FROM people WHERE id=$1', [Number(personId)]);
  const person = rows[0];
  if (!person) throw httpError(404, 'Person not found.');
  if (person.archived_at) throw httpError(409, 'Archived people are not on the Sunday attendance roster. Restore the profile first.');
  if (person.status === 'inactive') throw httpError(409, 'Inactive people are not on the Sunday attendance roster. Reactivate the profile first.');
  return person;
}

/** Write audit-table history for one attendance change (the pre-017 trail). */
async function writeAttendanceAudit(client, actor, { personId, serviceId, action, oldRow = null, newRow = null, extras = {} }) {
  const id = await allocateId(client, 'audit');
  await client.query(`INSERT INTO audit(id,user_id,user_name,person_id,service_id,action,old_status,new_status,old_classification,new_classification,extras)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
    [id, actor?.id ?? null, actor?.display_name ?? null, personId, serviceId, action,
     oldRow?.status ?? null, newRow?.status ?? null, oldRow?.classification ?? null, newRow?.classification ?? null,
     JSON.stringify(extras)]);
}

export async function markAttendance(client, { date, personId, status, classification, actor }) {
  const sunday = validateSundayDate(date);
  if (sunday > today()) throw httpError(400, 'That Sunday has not happened yet.');
  await requireAttendanceReady(client);
  if (!['present', 'absent'].includes(status)) throw httpError(400, 'Choose Present or Absent.');
  const person = await assertMarkablePerson(client, personId);
  const svc = await ensureService(client, sunday);

  let cls = classification === 'first_timer' || classification === 'returning' ? classification : null;
  if (status === 'present') {
    if (!cls) {
      // Default: anyone who has attended before is returning; a first visit is
      // a first timer. The roster row already carries attended_before.
      const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${ATTENDED_UNION} t WHERE t.person_id=$1::bigint AND t.d < $2::date`, [person.id, sunday]);
      cls = (rows[0]?.n || 0) > 0 ? 'returning' : 'first_timer';
    }
  } else cls = null;

  const existing = (await client.query('SELECT id, status, classification, source FROM records WHERE service_id=$1 AND person_id=$2 FOR UPDATE', [svc.id, person.id])).rows[0] || null;
  const id = existing ? existing.id : await allocateId(client, 'records');
  await client.query(`INSERT INTO records(id,service_id,person_id,status,classification,recorded_by,recorded_by_name,recorded_at,updated_at,source)
    VALUES($1,$2,$3,$4,$5,$6,$7,now(),now(),$8)
    ON CONFLICT (service_id,person_id) DO UPDATE SET
      status=EXCLUDED.status, classification=EXCLUDED.classification,
      recorded_by=EXCLUDED.recorded_by, recorded_by_name=EXCLUDED.recorded_by_name,
      recorded_at=now(), updated_at=now(), source=EXCLUDED.source`,
    [id, svc.id, person.id, status, cls, actor?.id ?? null, actor?.display_name ?? null, 'staff']);
  await writeAttendanceAudit(client, actor, {
    personId: person.id, serviceId: svc.id,
    action: existing ? 'update' : 'mark',
    oldRow: existing, newRow: { status, classification: cls },
    extras: { date: sunday, previous_source: existing?.source || null },
  });
  await logAction(client, actor, 'records', id, existing ? 'attendance_updated' : 'attendance_marked',
    { date: sunday, person_id: person.id, status, classification: cls, previous: existing ? { status: existing.status, classification: existing.classification, source: existing.source } : null });
  if (status === 'present') {
    // A person's earliest attended Sunday is their "date first attended"; the
    // mark keeps it meaningful exactly as it did before the retirement.
    await client.query('UPDATE people SET date_first_attended=$2::date, updated_at=now() WHERE id=$1 AND (date_first_attended IS NULL OR date_first_attended > $2::date)', [person.id, sunday]);
  }
  return { date: sunday, person_id: person.id, status, classification: cls, updated: Boolean(existing) };
}

export async function undoAttendance(client, { date, personId, actor }) {
  const sunday = validateSundayDate(date);
  await requireAttendanceReady(client);
  const svc = (await client.query('SELECT id FROM services WHERE service_date=$1::date', [sunday])).rows[0];
  if (!svc) throw httpError(404, `Nothing was recorded for ${sunday}.`);
  const existing = (await client.query(`SELECT r.id, r.status, r.classification, r.source FROM records r WHERE r.service_id=$1 AND r.person_id=$2 FOR UPDATE`, [svc.id, Number(personId)])).rows[0];
  if (!existing) throw httpError(404, 'Nothing to undo for that person on that Sunday.');
  await client.query('DELETE FROM records WHERE id=$1', [existing.id]);
  await writeAttendanceAudit(client, actor, {
    personId: Number(personId), serviceId: svc.id, action: 'undo',
    oldRow: existing, newRow: null, extras: { date: sunday, removed_source: existing.source },
  });
  await logAction(client, actor, 'records', existing.id, 'attendance_undo',
    { date: sunday, person_id: Number(personId), removed: { status: existing.status, classification: existing.classification, source: existing.source } });
  // date_first_attended is intentionally sticky: undoing one Sunday does not
  // rewrite a person's history, mirroring the VIP path.
  return { date: sunday, person_id: Number(personId), undone: true };
}

export async function updateServiceNotes(client, { date, notes, actor }) {
  const sunday = validateSundayDate(date);
  await requireAttendanceReady(client);
  const text = notes == null || notes === '' ? null : String(notes).trim();
  if (text && text.length > 2000) throw httpError(400, 'The service note is too long (2000 characters max).');
  const svc = await ensureService(client, sunday);
  await client.query('UPDATE services SET notes=$2, updated_at=now() WHERE id=$1', [svc.id, text]);
  await logAction(client, actor, 'services', svc.id, 'service_note_updated', { date: sunday, note: text });
  return { ...svc, notes: text };
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

const isIsoDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(`${s}T12:00:00Z`).getTime());
const shiftDays = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

const clampRange = (from, to) => {
  const t = today();
  let f = String(from || '').trim(), u = String(to || '').trim();
  if (!isIsoDay(f) || !isIsoDay(u) || f > u) {
    // Default: the 12 most recent Sundays up to today (or the given end date).
    const end = isIsoDay(u) ? u : t;
    f = shiftDays(end, -84); u = end;
  }
  if (f < shiftDays(u, -371)) throw httpError(400, 'Choose a range of one year or less.');
  return { from: f, to: u };
};

export async function attendanceReport(client, params = {}) {
  await requireAttendanceReady(client);
  const { from, to } = clampRange(params.from, params.to);
  const sundays = sundaysBetween(from, to);
  const t = today();
  const counted = sundays.filter((d) => d <= t);

  const { rows: weekRows } = await client.query(`
    SELECT s.service_date::text AS date,
           count(r.id) FILTER (WHERE r.status='present')::int AS present,
           count(r.id) FILTER (WHERE r.status='present' AND r.classification='first_timer')::int AS first_timers,
           count(r.id) FILTER (WHERE r.status='present' AND r.classification='returning')::int AS returning,
           count(r.id) FILTER (WHERE r.status='absent')::int AS absent,
           count(r.id)::int AS marked
      FROM services s LEFT JOIN records r ON r.service_id=s.id
     WHERE s.service_date >= $1::date AND s.service_date <= $2::date
     GROUP BY s.id ORDER BY s.service_date`, [from, to]);
  const byDate = new Map(weekRows.map((r) => [r.date, r]));
  const weeks = sundays.map((date) => byDate.get(date) || { date, present: 0, first_timers: 0, returning: 0, absent: 0, marked: 0 });

  // Per-person attendance inside the range. Field names match the viewer
  // redaction allowlist so Viewer/Leader accounts keep names and counts.
  const { rows: peopleRows } = await client.query(`
    SELECT p.id AS person_id, p.person_code, p.first_name, p.last_name, p.status,
           count(DISTINCT x.d) FILTER (WHERE x.d >= $1::date AND x.d <= $2::date)::int AS sundays_attended,
           max(x.d) FILTER (WHERE x.d >= $1::date AND x.d <= $2::date AND x.d <= $3::date)::text AS last_attended
      FROM people p
      LEFT JOIN ${ATTENDED_UNION} x ON x.person_id=p.id
     WHERE ${ROSTER_WHERE}
     GROUP BY p.id, p.person_code, p.first_name, p.last_name, p.status
     ORDER BY lower(p.last_name), lower(p.first_name), p.id`, [from, to, t]);
  const denominator = Math.max(counted.length, 1);
  const people = peopleRows.map((r) => ({
    ...r,
    person_id: Number(r.person_id),
    attendance_rate: counted.length ? Math.round((r.sundays_attended / denominator) * 100) / 100 : null,
  }));

  const totals = weeks.reduce((acc, w) => ({ present: acc.present + w.present, first_timers: acc.first_timers + w.first_timers, returning: acc.returning + w.returning }), { present: 0, first_timers: 0, returning: 0 });
  const elapsed = weeks.filter((w) => w.date <= t).length || 1;
  return {
    from, to, sundays, weeks, people,
    averages: {
      present: Math.round((totals.present / elapsed) * 10) / 10,
      first_timers: Math.round((totals.first_timers / elapsed) * 10) / 10,
      returning: Math.round((totals.returning / elapsed) * 10) / 10,
    },
    today: t,
  };
}

// ---------------------------------------------------------------------------
// Person profile history + dashboard summary
// ---------------------------------------------------------------------------

export async function personAttendance(client, personId) {
  await requireAttendanceReady(client);
  const id = Number(personId);
  if (!Number.isSafeInteger(id) || id < 1) throw httpError(400, 'Invalid record ID.');
  const person = (await client.query('SELECT id, date_first_attended::text FROM people WHERE id=$1', [id])).rows[0];
  if (!person) throw httpError(404, 'Person not found.');
  const { rows } = await client.query(`
    SELECT t.d AS date, t.status, t.classification, t.source, t.recorded_at, t.recorded_by_name, t.kind
      FROM (
        SELECT s.service_date::text AS d, r.status, r.classification, r.source, r.recorded_at, r.recorded_by_name, 'record' AS kind, 0 AS precedence
          FROM records r JOIN services s ON s.id=r.service_id
         WHERE r.person_id=$1
        UNION ALL
        SELECT c.date_key::text, 'present'::text, NULL::text, 'vip'::text, coalesce(c.validated_at,c.created_at), NULL::text, 'vip_checkin', 1
          FROM vip_checkins c JOIN vip_registrations vr ON vr.id=c.registration_id
         WHERE vr.person_id=$1 AND c.status='valid'
      ) t
     ORDER BY t.d DESC, t.precedence ASC
     LIMIT 400`, [id]);
  // One entry per Sunday: the general record wins over the mirrored check-in.
  const seen = new Set(); const history = [];
  for (const r of rows) {
    const date = String(r.date).slice(0, 10);
    if (seen.has(date)) continue;
    seen.add(date);
    history.push({ date, status: r.status, classification: r.classification, source: r.source, recorded_at: r.recorded_at, recorded_by_name: r.recorded_by_name });
  }
  const attended = history.filter((h) => h.status === 'present').map((h) => h.date).sort();
  return {
    person_id: id,
    sundays_attended: attended.length,
    first_attended: attended[0] || person.date_first_attended || null,
    last_attended: attended.at(-1) || null,
    history: history.slice(0, 52),
  };
}

/** Dashboard card: the latest Sunday's marks plus a short trend. Null-safe —
 *  returns {sundays:[]} before the migration and never throws on a fresh DB. */
export async function attendanceDashboardSummary(client = poolRunner) {
  if (!(await attendanceReady(client))) return null;
  const t = today();
  const { rows } = await client.query(`
    SELECT s.service_date::text AS date,
           count(r.id) FILTER (WHERE r.status='present')::int AS present,
           count(r.id) FILTER (WHERE r.status='present' AND r.classification='first_timer')::int AS first_timers,
           count(r.id) FILTER (WHERE r.status='present' AND r.classification='returning')::int AS returning,
           count(r.id)::int AS marked
      FROM services s LEFT JOIN records r ON r.service_id=s.id
     WHERE s.service_date <= $1::date
     GROUP BY s.id ORDER BY s.service_date DESC LIMIT 8`, [t]);
  const sundays = rows.reverse(); // oldest → newest for a left-to-right trend
  const last = sundays.at(-1) || null;
  return { last_sunday: last, sundays, today: t };
}

// ---------------------------------------------------------------------------
// VIP check-in mirroring — the one place the two sources are reconciled
// ---------------------------------------------------------------------------

/** Called inside validateCheckin's transaction. A validated VIP check-in marks
 *  the person present on the general roster (source='vip') without ever
 *  overwriting a staff mark; invalidating removes only the mirrored row. */
export async function mirrorVipAttendance(client, { personId, dateKey, valid, actor }) {
  if (!(await attendanceReady(client))) return { mirrored: false, reason: 'attendance tables not ready' };
  if (!isSunday(dateKey)) return { mirrored: false, reason: 'not a Sunday' };
  const svc = (await client.query('SELECT id FROM services WHERE service_date=$1::date', [dateKey])).rows[0];
  if (!valid) {
    if (!svc) return { mirrored: false };
    const gone = (await client.query(`DELETE FROM records WHERE service_id=$1 AND person_id=$2 AND source='vip' RETURNING id,status,classification`, [svc.id, Number(personId)])).rows[0];
    if (gone) await writeAttendanceAudit(client, actor, { personId: Number(personId), serviceId: svc.id, action: 'undo', oldRow: gone, newRow: null, extras: { date: dateKey, reason: 'vip_checkin_invalidated' } });
    return { mirrored: Boolean(gone) };
  }
  const service = svc || await ensureService(client, dateKey);
  const prior = (await client.query(`SELECT count(*)::int AS n FROM ${ATTENDED_UNION} t WHERE t.person_id=$1::bigint AND t.d < $2::date`, [Number(personId), dateKey])).rows[0];
  const classification = (prior?.n || 0) > 0 ? 'returning' : 'first_timer';
  const id = await allocateId(client, 'records');
  // node-pg reports writes as rowCount; PGlite (the test/preview engine) uses
  // affectedRows. Read both so the mirror behaves identically everywhere.
  const result = await client.query(`INSERT INTO records(id,service_id,person_id,status,classification,recorded_by,recorded_by_name,recorded_at,updated_at,source)
    VALUES($1,$2,$3,'present',$4,$5,$6,now(),now(),'vip')
    ON CONFLICT (service_id,person_id) DO UPDATE SET
      classification=EXCLUDED.classification, recorded_by=EXCLUDED.recorded_by, recorded_by_name=EXCLUDED.recorded_by_name,
      recorded_at=EXCLUDED.recorded_at, updated_at=now()
    WHERE records.source='vip'`,
    [id, service.id, Number(personId), classification, actor?.id ?? null, actor?.display_name ?? null]);
  const written = Number(result.rowCount ?? result.affectedRows ?? 0);
  if (written) await writeAttendanceAudit(client, actor, { personId: Number(personId), serviceId: service.id, action: 'mark', newRow: { status: 'present', classification }, extras: { date: dateKey, mirrored_from: 'vip_checkin' } });
  return { mirrored: written > 0, classification };
}