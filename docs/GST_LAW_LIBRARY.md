# GST law library

The sections, rules, circulars, notifications, instructions and judgments that a reply or
an appeal may cite. It lives in Notices · Reply Factory → **Law library**
(`/notices-reply-factory?tab=law`). The AI drafting functions read it and may cite only what
it holds.

- Migration: `supabase/migrations/20261216110000_gst_law_library.sql`
- Edge Function module: `supabase/functions/_shared/lawLibrary.ts`, used by `notice-ai` (`draft/run.ts`) and `notice-appeal-ai` (`appeal.ts`)
- App: `src/lib/lawLibrary.ts`, `src/components/notices/reply/factory/LawLibraryTab.tsx`
- Checks: `node scripts/verify-law-library.mjs` (run by `npm run typecheck`), `deno test supabase/functions/_shared/test/lawLibrary.test.ts`

## 1. The table `gst_law_authorities`

One row per authority. `citation` is unique. The columns:

- `kind` is one of `section`, `rule`, `circular`, `notification`, `instruction`, `judgment`.
- `title`, `date`, `court` and `bench`. A judgment needs its court.
- `holding` is **a summary in the firm's own words**, never the source's text.
- `paragraph_text` holds **only words quoted exactly from the source**, otherwise NULL.
- `source_url` is the https address the row was checked against.
- `issue_codes` holds `reply_issue_types` codes. `sections` holds the provisions the authority is about, such as `16(2)(c)` or `IGST 13(8)(b)`.
- `fy_from` / `fy_to` (`YYYY-YY`) give the window it applies to. NULL means open-ended.
- `status` is `in_force`, `superseded`, `stayed` or `overruled`.
- The verification stamp: `verified`, `verified_by`, `verified_by_name`, `verified_at`, `signoff_note`.
- `verify_note` tells the verifier what to check.

Indexes: GIN on `issue_codes`, on `sections`, and on the full text of citation, title and holding.

The licence and allotment rules:
- RLS is open to `public` (CLAUDE.md), like every app table.
- The table has no `client_id`, so it takes no allotment guard.
- The licence guard attaches by itself (`licence_guard_on_ddl`). After a licence lapses the library is read-only, like the rest of the database.

Every change is kept in `gst_change_log`. The rows are labelled by citation and belong to no client or month.

## 2. Sign-off

Only `gst_law_signoff(p_token, p_id, p_note, p_withdraw)` (SECURITY DEFINER) changes the verification stamp.
- `p_token` is the session token, checked by `auth_session_of`.
- Who may sign off (`gst_law_signer`): a Firm Admin, a GST Manager, or a staff member holding the permission key `sign_off_law_library`. In the app the check is `canSignOffLawLibrary()`.
- A row without a `source_url` cannot be signed off.
- Withdrawing a sign-off needs a reason, which is kept in `signoff_note`.

The trigger `a_gst_law_authorities_guard` holds the rest:
- a direct write to the stamp is refused;
- an insert always starts unverified;
- a change to what a signed-off row says (citation, title, date, court, holding, paragraph, source, codes, sections, years, status) takes the sign-off off.

Editing `verify_note` keeps the sign-off.

Who adds and edits rows is the app's gate: `canEditNoticeStatus()`. Exports follow `canExportData()`.

## 3. Retrieval: `gst_law_lookup(p_issue_codes, p_sections, p_fy, p_limit, p_text)`

Which rows it returns:
- With issue codes or sections given, a row must match at least one of them, and the text only ranks.
- With neither given, the text (an OR full-text query) selects.
- A row whose FY window excludes `p_fy` is left out.

How rows are scored:

| Signal | Points |
|---|---|
| Each issue code hit (`OTHER` not counted) | 40 |
| Each section hit, up to 3 | 25 |
| Text rank | up to 30 |
| A FY window is set and holds the year | 10 |
| Supreme Court | 12 |
| Gujarat High Court | 9 |
| Another High Court | 5 |
| In force | 15 |
| Stayed | 3 |
| Verified | 8 |

Sections match by sub-section prefix both ways, so `16(2)` meets `16(2)(c)`. Spaces and case are ignored.

Ties are broken by date (newest first), then citation. The limit is clamped to 1 to 100.

`loadAuthorities(sb, { issueCodes, sections, fy, text, limit })` calls this function. It strips a leading "Section" and normalises the FY, and returns `[]` on any error, so a draft is never blocked by the library.

## 4. What the drafts see, and the citation gate

`authoritiesForPrompt(list)` numbers the rows (A1, A2, …). Each row gets:
- its date and court;
- **partner verified** or **not yet verified**;
- SUPERSEDED / STAYED / OVERRULED words where they apply;
- its FY window;
- the holding, and the quoted paragraph when there is one.

`checkCitations(text, list)` returns `{ unknown }`, the citations in a draft that the library does not hold. It covers:
- circulars, notifications (Rate notifications kept apart), instructions, sections and rules, with spacing and leading zeros normalised;
- sections and rules as a prefix of a library citation or `sections` entry;
- cases written "X v. Y", which count as held when every distinctive word of one party appears in one judgment's citation and title.

The callers show unknown citations to the reviewer. They never remove them silently.

## 5. The seed

The migration seeds 71 authorities. Every one is `verified = false` with a `verify_note`, and each has a source address.

| Kind | Count |
|---|---|
| Section | 24 |
| Rule | 3 |
| Circular | 11 |
| Notification | 11 |
| Instruction | 1 |
| Judgment | 21 |

The seed is `INSERT … ON CONFLICT (citation) DO NOTHING`. A re-run never overwrites the firm's edits or sign-offs, and adds only citations not yet present.

`verify-law-library.mjs` checks each seeded row:
- no duplicate citations;
- known kinds, status and issue codes;
- a holding of at least 40 characters;
- an https source;
- a verify note;
- never `verified: true`;
- dates and years well formed;
- a court on every judgment.

Left out because no source could be read to confirm them. Add them by hand once checked:
- Valerius Industries (Gujarat HC): the page found was a different case.
- Circular 238/32/2024-GST: named only in a verify note.
- The Supreme Court's order in the Arise India appeal: reported but not read.
- The HCC-SEW-MEIL-AAG JV notice in the Supreme Court: named only in a verify note.
- A Gujarat High Court ruling on s.75(4): none was found. The seed uses Allahabad's Bharat Mint, an interim order.
- Rule 89(5) and Rule 36(4) as rules of their own.

## 6. Changing it

- A new authority is added on the screen, or for every firm through a new migration that uses the same `ON CONFLICT DO NOTHING` seed. Name no UUID, and set `verified` false.
- Never write a judgment's words into `holding`. Quote them only in `paragraph_text`, word for word, with the source.
- A new issue code in `reply_issue_types` is picked up by the verify script from the migrations and the baseline seed.
