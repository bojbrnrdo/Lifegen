-- ============================================================================
-- LIFEGEN · Restore general Sunday attendance (018_restore_attendance)
-- ============================================================================
--
-- Migration 017 retired general Sunday attendance and renamed the three tables
-- it no longer read:
--   services  -> legacy_services
--   records   -> legacy_records
--   audit     -> legacy_audit
-- (Renames retain rows, foreign keys, triggers, RLS and privileges.)
--
-- The church asked for the feature back, so this migration restores it:
--   1. If the legacy_* tables exist, they are renamed BACK to
--      services / records / audit, so every historical row, the audit trail
--      and the granted/revoked privileges come home untouched.
--   2. If they do not exist (a deployment that already ran the manual
--      docs/supabase-remove-attendance.sql drop script), the three tables are
--      recreated empty with the exact 001_init definitions, indexes,
--      change-notification triggers and PUBLIC revocations.
--   3. Sundays that only exist as validated VIP check-ins get a services row,
--      and each validated VIP check-in that has no records row is mirrored
--      into records (status='present', source='vip') so the restored roster
--      and reports do not silently lose VIP history. The first such Sunday
--      for a person is classified 'first_timer', later ones 'returning'.
--   4. id_counters for services/records/audit are raised to the highest id
--      actually present, so the app allocator never reissues an id.
--
-- vip_checkins stays the source of truth for the VIP portal, the Gift Tracker
-- and registration streaks. records is the source of truth for the general
-- Sunday attendance roster and reports. Staff-validated VIP check-ins are
-- mirrored into records by the application (src/attendance.js); existing
-- staff marks are never overwritten here (ON CONFLICT DO NOTHING).
--
-- SAFE TO RUN TWICE. Every step is guarded with to_regclass, so a second run
-- is a no-op. It is also safe on a fresh database (001 -> 017 -> 018 renames
-- the tables back) and after the manual drop script (tables are recreated).
-- ============================================================================
BEGIN;

-- Serialise against a concurrent check-in / migration so nothing is written to
-- services or records while the tables are renamed or recreated. The app's
-- transaction() helper takes the same advisory lock on every write.
SELECT pg_advisory_xact_lock(72114026);

DO $migrate$
DECLARE
  restored bigint := 0;
  created_sundays bigint := 0;
BEGIN
  -- 1. Rename the legacy tables back, or recreate them if they are gone.
  IF to_regclass('public.services') IS NOT NULL
     AND to_regclass('public.records') IS NOT NULL
     AND to_regclass('public.audit') IS NOT NULL THEN
    RAISE NOTICE 'Already restored: services/records/audit exist. Nothing to do.';
  ELSE
    IF to_regclass('public.legacy_services') IS NOT NULL AND to_regclass('public.services') IS NULL THEN
      ALTER TABLE legacy_services RENAME TO services;
    END IF;
    IF to_regclass('public.legacy_records') IS NOT NULL AND to_regclass('public.records') IS NULL THEN
      ALTER TABLE legacy_records RENAME TO records;
    END IF;
    IF to_regclass('public.legacy_audit') IS NOT NULL AND to_regclass('public.audit') IS NULL THEN
      ALTER TABLE legacy_audit RENAME TO audit;
    END IF;

    -- Recreate only what is still missing (the manual drop script may have
    -- removed the tables entirely). Definitions match database/001_init.sql.
    IF to_regclass('public.services') IS NULL THEN
      CREATE TABLE services (
        id bigint PRIMARY KEY, service_date date NOT NULL UNIQUE CHECK(EXTRACT(DOW FROM service_date)=0),
        service_type text NOT NULL DEFAULT 'lifegen', notes text, is_demo boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), extras jsonb NOT NULL DEFAULT '{}'
      );
      IF EXISTS(SELECT 1 FROM pg_proc WHERE proname='lifegen_notify_change') THEN
        CREATE TRIGGER lifegen_changed AFTER INSERT OR UPDATE OR DELETE ON services FOR EACH ROW EXECUTE FUNCTION lifegen_notify_change();
      END IF;
      REVOKE ALL ON TABLE public.services FROM PUBLIC;
    END IF;

    IF to_regclass('public.records') IS NULL THEN
      CREATE TABLE records (
        id bigint PRIMARY KEY, service_id bigint NOT NULL REFERENCES services(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
        person_id bigint NOT NULL REFERENCES people(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
        status text NOT NULL CHECK(status IN ('present','absent')), classification text CHECK(classification IN ('first_timer','returning')),
        recorded_by bigint REFERENCES staff_users(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED, recorded_by_name text,
        recorded_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), source text NOT NULL DEFAULT 'staff',
        extras jsonb NOT NULL DEFAULT '{}', UNIQUE(service_id,person_id),
        CHECK((status='present' AND classification IS NOT NULL) OR (status='absent' AND classification IS NULL))
      );
      CREATE INDEX records_person_idx ON records(person_id,status);
      IF EXISTS(SELECT 1 FROM pg_proc WHERE proname='lifegen_notify_change') THEN
        CREATE TRIGGER lifegen_changed AFTER INSERT OR UPDATE OR DELETE ON records FOR EACH ROW EXECUTE FUNCTION lifegen_notify_change();
      END IF;
      REVOKE ALL ON TABLE public.records FROM PUBLIC;
    END IF;

    IF to_regclass('public.audit') IS NULL THEN
      CREATE TABLE audit (
        id bigint PRIMARY KEY, user_id bigint REFERENCES staff_users(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
        user_name text, person_id bigint REFERENCES people(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
        service_id bigint REFERENCES services(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
        action text NOT NULL, old_status text, new_status text, old_classification text, new_classification text,
        created_at timestamptz NOT NULL DEFAULT now(), extras jsonb NOT NULL DEFAULT '{}'
      );
      REVOKE ALL ON TABLE public.audit FROM PUBLIC;
    END IF;
  END IF;

  -- 2. Give every validated VIP check-in Sunday a services row. Sundays are
  --    calendar facts, but the restored roster keys records off services.id.
  WITH missing AS (
    SELECT DISTINCT c.date_key
    FROM vip_checkins c
    WHERE c.status='valid'
      AND NOT EXISTS (SELECT 1 FROM services s WHERE s.service_date=c.date_key)
  )
  INSERT INTO services (id, service_date)
  SELECT (SELECT coalesce(max(id),0) FROM services) + row_number() OVER (ORDER BY m.date_key), m.date_key
  FROM missing m
  ON CONFLICT (service_date) DO NOTHING;
  GET DIAGNOSTICS created_sundays = ROW_COUNT;

  -- 3. Mirror every validated VIP check-in that has no records row into
  --    records, so VIP history survives the restoration. A staff mark that
  --    already exists for that Sunday is never touched.
  INSERT INTO records (id, service_id, person_id, status, classification, recorded_by, recorded_by_name, recorded_at, updated_at, source)
  SELECT
    (SELECT coalesce(max(id),0) FROM records) + row_number() OVER (ORDER BY c.date_key, vr.id, c.id),
    s.id,
    vr.person_id,
    'present',
    CASE WHEN NOT EXISTS (
           SELECT 1 FROM records r2
           JOIN services s2 ON s2.id=r2.service_id
           WHERE r2.person_id=vr.person_id AND r2.status='present' AND s2.service_date < c.date_key
         ) AND NOT EXISTS (
           SELECT 1 FROM vip_checkins c2
           JOIN vip_registrations vr2 ON vr2.id=c2.registration_id
           WHERE vr2.person_id=vr.person_id AND c2.status='valid' AND c2.date_key < c.date_key
         )
    THEN 'first_timer' ELSE 'returning' END,
    c.validated_by,
    (SELECT su.display_name FROM staff_users su WHERE su.id=c.validated_by),
    coalesce(c.validated_at, c.created_at, now()),
    coalesce(c.validated_at, c.created_at, now()),
    'vip'
  FROM vip_checkins c
  JOIN vip_registrations vr ON vr.id=c.registration_id
  JOIN services s ON s.service_date=c.date_key
  WHERE c.status='valid'
    AND NOT EXISTS (
      SELECT 1 FROM records r3
      JOIN services s3 ON s3.id=r3.service_id
      WHERE r3.service_id=s.id AND r3.person_id=vr.person_id
    )
  ON CONFLICT (service_id,person_id) DO NOTHING;
  GET DIAGNOSTICS restored = ROW_COUNT;

  -- 4. The id allocator must never reissue an id that is actually present.
  INSERT INTO id_counters (entity) VALUES ('services'),('records'),('audit') ON CONFLICT DO NOTHING;
  UPDATE id_counters SET last_id=GREATEST(last_id,(SELECT coalesce(max(id),0) FROM services)) WHERE entity='services';
  UPDATE id_counters SET last_id=GREATEST(last_id,(SELECT coalesce(max(id),0) FROM records)) WHERE entity='records';
  UPDATE id_counters SET last_id=GREATEST(last_id,(SELECT coalesce(max(id),0) FROM audit)) WHERE entity='audit';

  RAISE NOTICE 'Attendance restored: % VIP check-in(s) mirrored into records, % Sunday(s) added to services.', restored, created_sundays;
END
$migrate$;

-- Flush the deferred foreign-key checks queued by the mirror inserts before
-- anything else runs, mirroring the pattern in 017 and the app's transaction().
SET CONSTRAINTS ALL IMMEDIATE;

-- Record it in the app's own ledger so `npm run db:migrate` skips this file
-- on the next run.
INSERT INTO schema_migrations (version)
VALUES ('018_restore_attendance')
ON CONFLICT DO NOTHING;

COMMIT;