# Live updates

Every open screen shows another person's change by itself, within a few seconds of the save (22 Dec 2026).

## How it works

1. **The list.** A statement trigger on each working table (`live_note`, put on by `live_attach(table, area)`, `20261222130000_live_updates.sql`) writes to the private `live_changes` which table, client and period changed, by whom and from which browser tab. Never a figure. One row a transaction for each table, client and period; a stamp alone (`updated_at`) is not news. Kept a day (pg_cron `live-changes-prune`).
2. **The bell.** The same trigger sends, once a transaction for each area, `{area: 'annual'}` on the public Realtime topic `gst-live`. Realtime cannot see GST Keeper's sign-in (`x-gst-session`), so **nothing about a client or a person may ever be put on it**, and what it says is never trusted: it only makes a screen ask.
3. **The question.** The screen calls `live_changes_since(cursor)` under its own session. Staff get the clients they are allotted (and not those waiting for approval), a client login its own. A change whose client is not known is told without a name to a limited person. The cursor is a transaction id (`pg_snapshot_xmin`), so a change that commits late is never skipped; it may be given twice and the app drops the repeat.
4. **The refresh.** `useLiveChanges` / `useLiveQueries` (`src/lib/live/useLive.ts`) hand each screen the changes to its tables, client and period, and it reads its data again.

If the bell cannot reach a browser (an office network that blocks WebSockets), the same question is asked every 25 seconds and whenever the tab is returned to. A hidden tab asks nothing. A bell is answered at most once in 2 seconds. Nothing in this chain can fail a save.

**Off switch:** Settings → Controls → Live updates (policy `live_updates`, duty `manage_policies`). Off: a screen reads again only when the tab is returned to.

`postgres_changes` never arrives under the session-gated RLS (since `20261217100000`) and must not be used; nor may a screen poll on its own (`verify-live-updates.mjs`). Watching a job this screen itself started (a pull's progress) may still use an interval.

## Rules for a screen

- Refresh **quietly**: no page spinner, no lost scroll, open dialog, tab, filter or selection.
- **Never replace unsaved typing.** A screen with unsaved edits keeps them. It either merges what the person has not touched, or shows a banner ("Changed by Harsh. Load the latest") and leaves the choice to them.
- **A save must not write over another person's change**: write only the rows and columns changed, and only while the row still holds what the screen loaded.
- Working screens say who changed it (`noteLiveUpdate`); lists and dashboards refresh without a note.
- A screen slow to read sets `minGapMs` (15 to 60 seconds).
- A failed background read shows no error message to the person: throw, and it is tried again.
- The phone view (`src/pages/phone/`, `src/components/phone/views/`) follows the same rules. If it loads its own data it calls the hook itself.

## Adding a table or a screen

- A new table: `SELECT public.live_attach('<table>', '<area>');` in its migration and the table in `src/lib/live/tables.ts`; or, when it is private or a log, its name in `NOT_LIVE` in `scripts/verify-live-updates.mjs`.
- A new route: an entry in `src/lib/live/coverage.ts`.

Checks: `node scripts/verify-live-updates.mjs` (in `npm run typecheck`; drives the engine on a made-up clock) and `supabase/tests/full_schema/test_98_live_updates.sql`.

## Annual Return

A sheet is one document, so two people's saves are merged figure by figure (`src/lib/gstr9/docMerge.ts`, `scripts/verify-gstr9-doc-merge.mjs`): rows by their id, a reason or an answer as one thing. A figure both changed stands as saved and is shown with both values for a choice (`LiveEditNotices`). A change waits while a box or a window is being typed in (`src/lib/live/heldEdit.ts`). A sign-off that closes the working applies at once; what could not be saved is listed to copy.
