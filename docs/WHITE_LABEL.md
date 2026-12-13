# White-label: one codebase, one database per firm

Plan and architecture: [GST Keeper: white-label architecture and build plan](https://claude.ai/artifact/Y8hZhSu2SeYrffmC76gXcY)
(13 Dec 2026). Each licensed firm runs its own Supabase project, Vercel project and extension
build, all in Kunal's accounts, from this one `main` branch. This file holds the rules the code
must keep so that stays true. Each phase adds its section.

## Phase 0: a database anyone can rebuild (13 Dec 2026)

### Where this copy lives: `tenant_instance`

One row (`20261213210000_tenant_instance_and_ledger.sql`): this database's Supabase address
(`supabase_url`) and the app's web address (`app_origin`), no trailing slash. SQL reads them
through `public.tenant_supabase_url()` and `public.tenant_app_origin()`; nothing in the database
names `gcquafqxbykxkbexcdpy.supabase.co` or `gst.vjdesai.com` any more (the migration rewrote every
function that did, the two pg_cron jobs that posted to a fixed address, and the default of
`notice_settings.app_base_url`).

It is set only by `tenant_instance_set(supabase_url, app_origin, cron_anon_key)`: SQL editor or the
provisioning Action, never the app's key. The third argument writes the Vault secret
`gst_cron_anon_key`, which the cron jobs send to Edge Functions. The firm's own database got its
row from the migration itself.

**Rule:** a new migration never names a project or web address. Read the two functions.

### The baseline: `supabase/baseline/`

| File | What | Written by |
| --- | --- | --- |
| `schema.sql` | `supabase db dump` of the firm's own database: every table, function, view, policy, trigger, grant. No rows. | `.github/workflows/db-baseline.yml` |
| `seed.sql` | The rows every firm starts with, only from the tables in `seed-tables.txt` (form rules, stages, reply templates, holidays, limitation years, reminder schedules, settings). A column pointing at a person or a client is written NULL. | `scripts/db-baseline.mjs` |
| `manifest.txt` | The migration files `schema.sql` already holds (named before `CUTOFF`). | `scripts/db-baseline.mjs` |
| `CUTOFF` | The first migration file not applied to the firm's database when it was dumped. | by hand |
| `seed-tables.txt` | The reference tables. Never a table of clients, people, returns or logs. | by hand |

The 330 migration files before the baseline stay in `supabase/migrations/` (scripts and tests
read them), but they never run on a new firm: the baseline replaces them.

To refresh the baseline: on a branch, change `CUTOFF` (or run Actions → DB baseline). The workflow
dumps, builds an empty Postgres 17 from the baseline alone, runs every later migration on it,
checks the objects the app needs, and commits the three files back to the branch. It needs the
repository secret `SUPABASE_ACCESS_TOKEN`; add `SUPABASE_DB_PASSWORD` too if the CLI's temporary
login role is refused (supabase/cli#5091).

### The ledger and the runner

`public.app_migrations` holds one row per file a database has had (`kind` baseline, migration or
data-fix). `scripts/db-migrate.mjs` reads it:

```sh
# a new firm's empty project: baseline, seed, then every migration after the baseline
node scripts/db-migrate.mjs --project <ref> --fresh
# any firm afterwards: every file in supabase/migrations not in its ledger, in name order
node scripts/db-migrate.mjs --project <ref> [--dry-run]
# the firm's own database, once: record the manifest as applied (it was applied by hand)
node scripts/db-migrate.mjs --project gcquafqxbykxkbexcdpy --init-existing --dry-run
# any Postgres through psql (CI, scratch)
node scripts/db-migrate.mjs --db-url postgresql://... --fresh
```

It talks to the management API with `SUPABASE_ACCESS_TOKEN`, so it runs from GitHub Actions (the
cloud sessions' proxy refuses api.supabase.com). It refuses `hubyywmodekfdzhwiumb` and the old
Lovable project whatever it is told, never reads `SUPABASE_PROJECT_REF`, and stops at the first file
that fails. Until Phase 4's release Action, the firm's own database keeps the usual practice: each
migration is applied by hand when its PR merges.

**Rule:** every migration after the baseline must be safe to run twice (`IF NOT EXISTS`,
`CREATE OR REPLACE`, `ON CONFLICT DO NOTHING`): a file merged after the dump but already applied
live by hand is run again on a new firm.

### Data fixes: `supabase/data-fixes/`

A file that changes rows of the firm's own database (a client named by its id, a filed month put
right) goes there, never in `supabase/migrations/`, and runs only on `gcquafqxbykxkbexcdpy`
(`--data-fixes`). `scripts/verify-migrations.mjs`, run by `npm run typecheck`, refuses a migration
after the baseline that names a row by its UUID (end the line with `-- uuid-ok` for an id the
migration itself creates) or names this firm's addresses.

## Phase 1: the firm's own name and logo (14 Dec 2026)

Nothing in the app, its exports, its e-mails or its AI prompts names a firm any more.
Everything comes from the one row `firm_profile`, which the **Firm Admin** edits in
**Settings → Firm profile** (logo, square icon, name, short name, FRN, address, partner,
grievance officer, the firm's e-mail domains, the product name on screens).

- **Database** (`20261214100000_firm_branding.sql`): new columns `short_name`, `website`,
  `product_name`, `logo_data` / `logo_width` / `logo_height` (a PNG or JPEG data URL with
  its pixel size, at most ~500 KB), `icon_data`, `email_domains`. Saved only through
  `firm_profile_save(token, patch)` (Firm Admin, every save in the private
  `firm_profile_log`, read through `firm_profile_history`, Firm Admin or GST Manager).
  SQL reads `firm_name()`, `firm_short_name()`, `firm_email()`, `firm_email_domains()`;
  the seven functions that typed the firm's name, e-mail or domain were rewritten to call
  them (a RAISE message gets the address as its `%` argument). A new database gets a
  placeholder row ("Your firm name") the Firm Admin replaces.
- **The firm's own copy**: `supabase/data-fixes/20261214100100_vjdesai_branding.sql` fills
  its short name, domain and the logo the app used to bundle, so nothing it sees changes.
- **App**: `src/lib/firmBrand.ts` holds `BRAND` (pure: no React, no Supabase, so engines
  and verify scripts may import it); `src/lib/firmBrandLoad.ts` reads it before the first
  paint (cached in localStorage `gstk_brand`, at most 1.5 s wait) and gives `useFirmBrand()`;
  `<FirmLogo />` (`src/components/brand/FirmLogo.tsx`) draws the logo, or the firm name /
  initials when there is none. `REPORT_FIRM`, `FIRM` (report exports), `GST_FIRM` and the
  GSTR-9 papers' `firmName()` are views over `BRAND`, so the Big4 papers keep their look and
  print the firm's own name; `drawFirmLogo` draws `BRAND.logo` at its own aspect, else the name.
  The firm logo files are no longer in `src/assets/`.
- **Edge Functions**: `supabase/functions/_shared/firm.ts` (`FIRM`, `loadFirm()`, read with the
  service key, cached 5 minutes); the e-mail shell, reminders, engagement letter, password
  reset, BU confirmation and the GST Assistant prompts read it. The sending mailbox stays the
  `GRAPH_SENDER` secret (set per firm), else the firm e-mail.
- **Check**: `scripts/verify-tenant-branding.mjs` (run by `npm run typecheck`) fails on the
  firm's name, FRN, address, partner, phone or e-mail anywhere in `src/`, `supabase/functions/`
  or `index.html` outside comments, and on a bundled logo. Addresses (`gst.vjdesai.com`, the
  Supabase project) are Phase 2's.
- **Release order**: run the migration and the data fix on the live database first, then
  merge (the app asks for the new columns; before them it falls back to the old ones and
  shows no logo).

## Phase 2: the firm's own domain and extension (14 Dec 2026)

No code names the app's or the database's address any more (`verify-tenant-branding.mjs` checks
`src/`, `supabase/functions/` and `index.html` for this firm's domain and project too).

- **App**: talks to the database its `.env` names (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`,
  set per Vercel project); links that leave the app (exports, the `/d/<id>` short links) use
  `window.location.origin`, so they carry the firm's own domain (`setDocLinkOrigin` in
  `supabase/functions/_shared/docLink.ts`, set by `src/lib/docLinks.ts`).
- **Edge Functions**: `loadFirm()` (`_shared/firm.ts`) also reads `tenant_instance.app_origin` with the
  service key; every e-mailed link (document links, the engagement letter, the password reset page,
  the sign-in link) is on that address. `tenant_instance` has no write grant for the public key
  (only `tenant_instance_set`, SQL editor), so nobody using the app can point a reset link elsewhere;
  with no address set, `client-password-reset` sends nothing (reported failed).
- **Extension 0.21.5**: `config.js` carries `APP_ORIGINS` (the app bridge answers only those, the popup
  opens the first). `node scripts/build-extension.mjs --project <ref> --anon-key <public key>
  --app-origin https://gst.<firm>.com --name "<Firm> GST Keeper Sync"` writes the firm's copy and its
  zip (its `config.js`, Supabase host permission, app-bridge matches and name; refuses a service key,
  the two projects that are not firms, and any leftover of another firm's address). The copy in
  `extension/` is V. J. Desai & Co.'s own.

### Putting a firm on its own domain (one time, per firm)

1. In the firm's DNS: `CNAME gst.<firm>.com → cname.vercel-dns.com` (the firm's IT, or Kunal with its DNS login).
2. In the firm's Vercel project: Settings → Domains → add `gst.<firm>.com` (Vercel issues the certificate);
   Environment Variables `VITE_SUPABASE_URL`, `VITE_SUPABASE_PROJECT_ID`, `VITE_SUPABASE_PUBLISHABLE_KEY`
   of the firm's Supabase project.
3. In the firm's database (SQL editor): `SELECT public.tenant_instance_set('https://<ref>.supabase.co',
   'https://gst.<firm>.com', '<anon key>');`
4. Edge Function secrets of the firm's project: `GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID`, `GRAPH_CLIENT_SECRET`,
   `GRAPH_SENDER` (the firm's own Microsoft 365 mailbox, or the shared sending mailbox).
5. Build its extension (above) and give the firm the zip; each Chrome pairs on its first sign-in.

Phase 3 runs steps 2 to 5 from one GitHub Action (below); step 1 stays with the firm's DNS.

## Phase 3: a new firm in one run (15 Dec 2026)

**Actions → Provision a firm → Run workflow** (`.github/workflows/provision-firm.yml`), with the
firm's slug (`abc`), name, Firm Admin login name and e-mail, domain (`gst.abc.com`, or empty for
`gst-keeper-abc.vercel.app`), sending mailbox, region (`ap-south-1`) and, when the seller has made
one, the subscription's id. It runs `scripts/provision-firm.mjs`, then deploys the Edge Functions
and the app:

| Step | What | Where |
| --- | --- | --- |
| project | new Supabase project "GST Keeper - abc" in `SUPABASE_ORG_ID`, waits until healthy; its database password is random and never kept (reset it in the dashboard if ever needed) | management API |
| keys | the project's public anon key | management API |
| database | `db-migrate.mjs --fresh`: baseline, seed, every later migration | management API |
| tenant | `tenant_instance_set(project address, app address, anon key)`; the firm's name, e-mail and domain on `firm_profile` | SQL |
| admin | `firm_admin_bootstrap` with a random first password, written only to the artifact `firm-admin-<slug>` (kept one day, never in the log); the app asks a new password and an authenticator at first sign-in | SQL |
| secrets | `GRAPH_TENANT_ID` / `GRAPH_CLIENT_ID` / `GRAPH_CLIENT_SECRET` (repository secrets), `GRAPH_SENDER` (input), `AUTH_TOTP_ISSUER` | management API |
| vercel | Vercel project `gst-keeper-<slug>` (Vite), its three `VITE_SUPABASE_*` variables, the domain | Vercel API |
| extension | `build-extension.mjs` for the firm, artifact `extension-<slug>` | runner |
| seller | with a subscription id: its `supabase_project_ref` and `app_url` on the seller's subscription, logged `provisioned` (this database is the control plane) | SQL on this database |
| functions | every Edge Function but `queue-notice-alerts`, `verify_jwt` from `supabase/config.toml` | Supabase CLI |
| app | `vercel build` without this firm's `.env` (refused if the build still names this database), deployed to production | Vercel CLI |

Each step done is kept per slug (Actions cache), so a run that stops is started again with the
same inputs and goes on from the failed step; `project` resumes with a project made earlier. The
run's summary lists what is still by hand: the DNS record, giving the Firm Admin the first password
(by phone or in person) and the firm the extension zip.

Repository secrets it needs: `SUPABASE_ACCESS_TOKEN` (set), `SUPABASE_ORG_ID`, `VERCEL_TOKEN`,
`VERCEL_TEAM_ID` (when the projects live in a Vercel team), and the three `GRAPH_*` for e-mail.

What the baseline cannot carry: `schema.sql` is the `public` schema only, so the storage buckets,
their policies and the pg_cron jobs come from `20261215100000_tenant_storage_and_jobs.sql` (each
created only where missing; on this database it changes nothing). A new bucket, storage policy or
cron job goes in a migration of its own, never only in the dashboard.

Not loaded on a new firm: the GST Assistant's docs (`assistant_knowledge`), because
`build-assistant-knowledge.mjs` reads this repository's own notes; the assistant answers from the
live screens until Phase 4 gives firms their own set.

Check: `node scripts/verify-provision-firm.mjs` runs every step but the database against fake
Supabase and Vercel APIs (inputs refused, the request bodies, the password never printed, nothing
sent to the projects that are not firms).

## Phase 4: licence and releases (15 Dec 2026)

Migration `20261215110000_licence_and_releases.sql`, tests `supabase/tests/licence/run.sh`, `node scripts/verify-licence.mjs` (in `npm run typecheck`).

### The licence

- A licence is a JSON document (firm, project ref, plan, starts_on, expires_on, max_staff, max_clients, modules, status, issued_at), written with its keys sorted at every level and signed with Ed25519 by `scripts/licence.mjs`.
- The private key lives only in the seller's database Vault (`licence_signing_key_<key_id>`); its public half is in `licence_keys`. The first `issue` makes the pair.
- A firm's database keeps the licence in `tenant_licence` (RLS on, no grants to the public key), installed only by `tenant_licence_install` (service role or SQL editor). It refuses a licence for another project, a malformed one, or one older than what is installed; every install is logged in `tenant_licence_log`. Postgres cannot check Ed25519, so the script verifies the signature before installing, and `node scripts/licence.mjs verify --project <ref>` re-checks it at any time.
- `licence_state()` (open to the app) says: `unlicensed` (no licence row: the seller's own database, no limits), `active`, `grace` (15 days after expiry, still writable), `read_only` or `suspended`.

### What the licence enforces

- Only on a database that holds a licence (`licence_guard_attach`); the seller's own database gets no trigger.
- Read-only / suspended: a statement trigger `zz_licence_write_guard` on every public table refuses writes. Sign-in, the change log, alerts, document links, tenant tables and the ledger stay writable (`licence_guard_exempt`); on `profiles` / `user_roles` only new and removed rows are refused, so people can still sign in and change their password. The event trigger `licence_guard_on_ddl` guards tables added later.
- Limits: `zz_licence_client_limit` and `zz_licence_staff_limit` refuse a client or staff login beyond `max_clients` / `max_staff`.
- Screens: when the licence lists modules, the app hides the other `module_*` screens (`src/lib/licence.ts`, `AuthContext.canOpenModule`, MainLayout says "not in your plan"). This is in the app only.
- Staff see a banner (`LicenceBanner`) in grace, read-only or suspended, and the Firm Admin 30 days before expiry.

### Issuing a licence

Subscriptions (seller login) → Release: slug, release ring and the screens. Then Actions → **Issue a licence** with the subscription id (dry run first if you like). Renewal is the same: change the dates on the subscription and issue again. Suspending = set the subscription to Suspended and issue again. Provisioning (Phase 3) issues the first licence when it is given a subscription id.

### Releases, ring by ring

- Ring 0 is the seller's own firm: main deploys there by itself (Vercel + `edge-functions.yml`).
- Rings 1 to 3 are licensed firms (`subscriptions.release_ring`). Actions → **Release to firms** (firm = one slug or all, max ring, plan only) runs `scripts/release-firms.mjs`: for each firm in ring order, the migrations (`db-migrate.mjs`), the firm-safe GST Assistant docs, every Edge Function (`scripts/lib/edgeFunctions.mjs`), then the app build on the firm's Vercel project. It records `deployed_commit`, `deployed_at` and `release_status` on the subscription, and stops at the first failure (`release_status = 'failed'`, with the reason).
- Release ring 1 first, check it, then ring 2 and 3.

### The GST Assistant on another firm

`node scripts/build-assistant-knowledge.mjs --for-firm` builds a firm-safe set: no engineering docs (CLAUDE.md, this file, login security and the like), and no file paths, migration names, project refs or the seller firm's name. Provisioning and releases load only this set on a firm's database.
