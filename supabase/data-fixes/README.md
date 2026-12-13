# Data fixes

A SQL file that changes rows of the firm's own database (a client named by its id,
a filed month put right, a one-off clean-up) goes here, never in `supabase/migrations/`.
A migration runs on every firm's database; a data fix runs only on `gcquafqxbykxkbexcdpy`
(`node scripts/db-migrate.mjs --project gcquafqxbykxkbexcdpy --data-fixes`).

Name files like migrations (`20261214100000_what_it_fixes.sql`). `scripts/verify-migrations.mjs`
(run by `npm run typecheck`) refuses a new migration that names a row by its UUID.
Files in `supabase/migrations/` from before the baseline keep their old data fixes: they
never run on a new firm (the baseline replaces them).
