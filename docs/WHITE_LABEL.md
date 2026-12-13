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
