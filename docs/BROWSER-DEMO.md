# Administrator browser demo

The browser demo is an isolated, fictional workspace, not a second church database.
It needs an active administrator session, a modern HTTPS browser with WebAssembly,
IndexedDB and Web Locks, and an internet connection to re-check authorization. The
first visit downloads about 16 MB of runtime assets. Demo records are stored for
this administrator, browser and site origin; they are not shared with other devices.
Clearing browser site data removes them. Never enter real people in the demo.

1. Sign in as an administrator and open **Settings → Browser demo mode → Enter demo mode**.
2. In **Lifegroups**, use **Fill demo members**, or use **Load / Fill demo data** in
   **Settings**. The banner says **DEMO MODE — fictional data** throughout.
3. The initial hierarchy has one Bishop, one Pastora, 24 Network Leaders, 144 Cell
   Leaders and 864 ordinary members: 1,034 people total. Leadership Cells account
   for 26 Networks and 170 Cells in total. Every leader is assigned to the Cell
   directly above them.
4. Repeating Fill adds only missing structure/members and keeps existing assignments.
   Networks already under a pastor are reused; standalone Networks remain standalone.
   If an existing leadership assignment differs from the hierarchy, or its expected
   Cell is full, it is reported with links in Demo Settings for manual review.
5. **Export demo JSON** exports the local fictional records; the People page also
   offers a filtered CSV. These are exports, not imports or production backups.
   **Reset / Remove demo data** clears the local demo and dependent records.
   If the database cannot start, **Clear broken demo storage** deletes only this
   administrator's named demo IndexedDB database after confirmation.
6. **Exit demo** returns to the real Admin portal; it does not erase the demo.

Only Dashboard, People, Lifegroups and Demo Settings are currently implemented in
the browser demo. Registrations, Calendar, Community, VIP Designs, Youth Welfare and
other unsupported screens are unavailable there rather than falling back to live data.
The public website and all other normal Admin tabs remain live. In particular, do
**not** submit fictional registrations on the real public website: those are real
registrations and use the production database even while a demo tab is open.

## Isolation and authorization

- A dedicated browser worker runs the existing business rules against an embedded
  PGlite database backed by IndexedDB. Its database adapter has no PostgreSQL network
  driver, production connection string or credentials. The SQL migrations run only
  in that browser database; this feature needs no production schema changes.
- The server permits only an active `admin` to open the page and checks the real
  session, same-origin request and CSRF token before each worker operation. Normal
  authentication/session maintenance and public registrations can still write to
  the real database as usual; demo records themselves are never sent to it.
- The demo frontend routes supported tracker calls to the worker and rejects other
  operations. A server guard additionally rejects accidentally direct API calls from
  the demo page, using a demo header and same-origin referrer. This is defense in
  depth, not a boundary against an administrator intentionally forging requests;
  the existing server permissions and CSRF checks remain authoritative.
- A Web Lock allows only one tab for a given administrator's demo at a time.
  Another tab shows an error rather than opening the same IndexedDB database.
  Storage exhaustion, browser privacy settings, a lost connection, or a missing
  runtime asset can prevent the demo from starting; the error is shown and no
  operation is redirected to live data.

## Build and verification

`npm run build` creates `public/admin/demo-runtime/` from the pinned PGlite
package and the existing migrations. The generated WASM and worker assets are
ignored by Git and must be present in the deployment's static output. The Vercel
build command rebuilds them; no demo seed or migration is run on the server.

`npm test` includes in-memory isolation, hierarchy, conflict and reset tests.
For a full browser test, install dependencies and run
`CHROME_PATH=/path/to/chrome npm run test:browser-demo`. It creates randomized test
accounts and a fresh disposable PGlite gateway bound to loopback, runs the real app
and Chromium locally, verifies that the separate sentinel is unchanged, and removes
the temporary database afterward. It does not accept a production database URL.
To also validate the clean Vercel build output locally (the first command downloads
Vercel CLI 68.2.0 from the npm registry if needed):

```sh
node tests/build-vercel-demo-fixture.mjs
VERCEL_DEMO_OUTPUT=.cache/vercel-demo-fixture/.vercel/output node --test tests/browser-demo-vercel-output.test.mjs
CHROME_PATH=/path/to/chrome VERCEL_DEMO_OUTPUT=.cache/vercel-demo-fixture/.vercel/output node tests/browser-demo-browser.mjs
```

This copies the sources without generated assets or environment files, makes an
unlinked local build, then serves its static output and built function through a
local routing simulation with a disposable database. It does not deploy, reach
Supabase, or establish the hosted CDN's behavior. The browser-demo safety workflow
runs the same checks for pull requests.

After an **authorized** merge and deployment, an administrator should verify the
actual website: load `/api/health`, sign in, enter the browser demo, fill it, inspect
and export the fictional hierarchy, repeat the fill, and reset it. Confirm that
`/admin/demo-runtime/worker.js` and its WASM/data files load and that the live public
site still opens normally. Do not submit fictional public registrations or change
production records during this check. A local or CI pass is not a substitute for
this authenticated hosted verification.
