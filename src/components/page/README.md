# Desktop page kit (redesign v3, 19 Dec 2026)

The owner approved redesign v3 on 19 Dec 2026 ("build and merge"). v3 keeps
the app's own look (navy rail, tinted icon header "Title · subtitle", tone KPI
tiles, navy segmented tabs, navy primary buttons, Client/Month pickers, amber
filed banners, GST Assistant pill, Inter) and polishes structure. The approved
mockups (101 boards, one per screen, with the route in each board title):
https://claude.ai/artifact/68b3Ak1tYM7GWBz3npN8xc (sources in project files
`design-audit/canvas-v3/frag/<Board>.html`). Build each screen to its board.

## Rules (every desktop page)

- **One header row**: `PageHeader compact` with icon, title, short subtitle,
  the page's own tabs (`tabs`) and its actions. No second title under the tabs.
- **One primary** (`Button` default variant) per page: its real next action.
  At most two other buttons; the rest in `MoreMenu`. Destructive items
  (Delete, Clear data, Delete 2B, Close for good) only in a menu, last, red;
  `MoreMenu` / `RowMenu` put them last whatever order they are given.
- **Tiles**: `KpiStrip` on one row; when they count rows of the table below,
  pass `activeKey` / `onSelect` so a tile filters the table. Never duplicate tabs.
- **Context**: one `ContextBar` (Client / Month or FY pickers, status chips,
  `SaveStamp`, actions) in place of repeated picker cards.
- **Tables**: `TableCard` with search and filters in its header; frozen first
  column on wide tables; two-line cells; GSTINs in mono; figures right-aligned
  in Indian grouping; status as a badge with words; row actions as icon
  buttons plus `RowMenu` (no inline red delete, nothing hover-only); totals in
  `tfoot`.
- **Banners**: `InfoBanner`, one line with a bold lead and at most one link.
  Long help goes behind an (i) or the link.
- **Flow**: `NextStepCard` where the work continues on another screen.
- **Icons**: pull = `CloudDownload`, import file = `Upload`, export = `Download`,
  push = `Send`, history = `History`, sync = `RefreshCw`.
- **Exports** stay in the Big4 working-paper style (`src/lib/reportExport/`).
- **Phone**: every change keeps the screen's phone view to the phone kit's
  standard (`src/components/phone/README.md`); portal pulls and pushes never
  start on the phone.
- Duties, not roles: an action shows to a holder of its duty.
