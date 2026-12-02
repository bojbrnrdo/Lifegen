# Database repair and demo data

## Applied database repair (2026-12-02)

The connected LIFEGEN Supabase database was at migration `010_public_registration`,
while the application expected migrations through `017_vip_only_attendance`.
The missing staff identity link, Network parent link, Youth Welfare workspace,
response/review storage, eligibility policy and history were applied through the
Supabase connector. The application ledger now contains all 20 SQL filenames
(including the two files sharing each of prefixes 002, 011 and 016).

The attendance migration now renames retired tables to `legacy_records`,
`legacy_services`, and `legacy_audit` rather than deleting historical rows.
Existing VIP attendance is copied to `vip_checkins` first. Deferred foreign-key
triggers are flushed before DDL; without that, a populated database can fail with
`cannot CREATE INDEX ... because it has pending trigger events`.
The live database retained its 20 real people and two rows in each retired table.
No demo people or demo administrator credentials were added to Supabase.
Youth Welfare tables retain RLS and have no anonymous/authenticated browser grants.

`011_staff_people_link.sql` now records its own ledger entry, preventing needless
reapplication on every deployment. The embedded preview migration runner also
checks the ledger before applying a file.

## Demo data controls

Admin → Settings → **Demo data** provides Load and Remove buttons, counts and an
explanation when unavailable. Demo writes require all of:

- `LOCAL_DEMO=true`;
- a loopback PostgreSQL `DATABASE_URL`;
- no production Node/Vercel environment;
- the existing `settings:manage` permission and authenticated, CSRF-protected API.

Loading checks for real People inside the same advisory-locked write transaction
as insertion. It creates 24 fictional people, their VIP registrations and verified
check-ins across ten recent Sundays. IDs come from the PostgreSQL counters.
Repeated loads do not add duplicates. Removal deletes only `is_demo=true` people,
with linked records cleaned up by their foreign keys. It does not delete staff
accounts or real people. Domain state synchronization no longer handles demo
writes: it only persisted People and could neither save the generated VIP rows
nor remove People through its guarded synchronization path.

Production deliberately keeps these controls disabled because it contains real
records. Use a separate disposable local database for demonstrations. Do not
point the demo environment at the live Supabase database.

## Running and verifying locally

With a disposable PostgreSQL database already available, set private loopback
`DATABASE_URL` and `DATABASE_DIRECT_URL`, plus `LOCAL_DEMO=true`, then run:

```sh
npm ci
npm run db:migrate
npm run demo:seed
npm start
```

The local-only seed reports its demonstration login. Embedded PostgreSQL setup is
also documented in `preview-db/README.md`. Preview database files under `.cache/`
and `preview-db/data/` are ignored and must not be deployed or committed.

Validation:

```sh
npm run build
npm test
# Destructive only to demo records in an explicitly disposable local database:
DEMO_INTEGRATION_DATABASE_URL=<disposable-loopback-url> node tests/demo-data-integration.mjs
```

The integration check verifies database persistence across reconnect, idempotent
loading, valid Sunday check-ins, demo removal without deleting a non-demo sentinel,
real-data load refusal, and environment guards. It leaves the database unseeded;
run `npm run demo:seed` afterward if using it for a preview.

The Settings UI and demo API fixes still need the normal website deployment to
reach an existing hosted application. The schema repairs above are already live.

## Full Lifegroup demo hierarchy

Lifegroups → **Fill demo members** now builds and tops up the complete demo tree:

- One Bishop and one Pastora, each with a pastoral Network and leadership Cell.
- Twelve child Networks per pastor (24 child Networks total).
- Six Cell Leaders per child Network (144 ordinary Cells total).
- Six fictional members per ordinary Cell (864 ordinary members total).

Network Leaders are members of their pastor's leadership Cell; Cell Leaders are
members of their Network Leader's leadership Cell. The resulting tracker has
26 Network records and 170 Cell records, including 26 leadership Cells.
The full hierarchy has 1,034 people, in addition to any separate VIP demo people.

The previous flat two-Network demo is adopted beneath the pastors, retaining its
existing Cell Leaders and memberships. Only demo-owned structure is created or
reparented. Repeated fills add only missing structure and members; they do not
move existing memberships. All operations share one advisory-locked transaction
and remain restricted to the isolated non-production loopback database.

Verify on a fresh disposable database or the former two-Network demo:

```sh
DEMO_INTEGRATION_DATABASE_URL=<disposable-loopback-url> node tests/demo-hierarchy-integration.mjs
```

This checks the complete tree, every upward leadership membership, retention of
original assignments, and repeat-fill idempotency. It leaves the demo populated.
