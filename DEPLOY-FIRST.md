# Deploy LIFEGEN with Supabase

The app serves the public LIFEGEN website at `/` and its signed-in Admin portal at `/admin` from one Express deployment. Both use the same Supabase PostgreSQL database through the server-side API.

## 1. Prepare the Supabase database

For a fresh installation, use a dedicated LIFEGEN Supabase project when available. Any schema preparation is a separate operation: obtain explicit approval, back up and follow the reviewed sequence in [`docs/SUPABASE-SETUP.md`](docs/SUPABASE-SETUP.md). Do not run migrations against an incompatible schema or assume they import records from another application. The browser demo needs no production database changes.

## 2. Configure the hosting project

For a Vercel deployment, the project root must contain `package.json`, `vercel.json`, `api/`, `src/`, `public/`, `frontend/`, `database/` and `scripts/`. Use these server-side environment variables:

- `DATABASE_URL` — Supabase pooler connection URL (Session Pooler on port `5432`, or Transaction Pooler on `6543`).
- `DATABASE_DIRECT_URL` — Supabase direct database URL when this host can reach it, otherwise the Session Pooler URL on port `5432` (not the transaction pooler). The direct `db.<project-ref>.supabase.co` host is IPv6-only on many projects, so Vercel commonly reports `ENETUNREACH` for it; the pooler host is IPv4-reachable.
- `SERVICE_QR_SECRET` — **required for VIP Sunday check-in.** At least 32 characters of secret text. It signs the printed check-in QR, which is now the only way a VIP records attendance. Without it the *Sunday check-in QR* page reports that the QR is not configured yet; nothing else breaks.
- `DATABASE_SSL_ROOT_CERT` — optional. The Supabase project CA in PEM form, used only when the deployment reports `self-signed certificate in certificate chain`. Certificate verification stays enabled; LIFEGEN adds this CA to Node's system root certificates.
- `SETUP_KEY` — private random setup code of 32+ characters; needed only until the first Admin is created.

The two database URLs must point to the same Supabase project and database. Never put them in public/build-time browser variables, and never set `NODE_TLS_REJECT_UNAUTHORIZED=0`. See the SQL guide for how to locate the URLs, download the project certificate, and use the session-pooler alternative.

The repository's `vercel.json` selects a static build into `public/` plus the single Express function at `api/index.js`, Node 22, and the build command `npm run build`. This ensures build-generated browser assets reach the CDN; the route configuration preserves the original path for Express. The Git build and publishing helper do **not** run migrations. Database migrations are a separate operation requiring a backup, review and explicit authorization; this browser demo requires no production schema change. The publishing helper, if used, validates the Supabase URL pair and passes `DATABASE_SSL_ROOT_CERT` as a sensitive value, but its existing archive-size limits do not accommodate this repository's current media files; use the authorized Git deployment path instead.

When a migration is separately authorized and run, its log identifies the TLS trust store and gives hints for untrusted certificates or unreachable hosts.

## 3. Create the first Admin and verify

1. Visit `/admin` and use `SETUP_KEY` once to create the first administrator.
2. Remove `SETUP_KEY` from the host and redeploy.
3. Visit `/api/health`; a successful connection reports `supabase-postgresql`.
4. After an authorized release, verify the browser demo as described in [`docs/BROWSER-DEMO.md`](docs/BROWSER-DEMO.md). It contains fictional, browser-local data only.
5. Do not submit a test registration or change production records unless the database owner separately authorizes that test; the public registration form always writes to the live database.

The supplied workspace preview is a local demo database and has not been connected to or used to change a production Supabase project. Local tests/builds do not publish a live site; verify the deployment itself after the project owner authorizes and completes deployment.
