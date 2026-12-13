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

Phase 3 runs steps 2 to 5 from one GitHub Action.
