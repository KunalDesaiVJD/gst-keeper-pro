# Phone kit (GST Keeper as a phone app, PWA)

GST Keeper installs on iPhone and Android as a PWA. Below 768 px wide,
`MainLayout` shows `PhoneShell` (top bar, content, bottom tab bar) in place of
the sidebar. The approved phone design (BRIEF3, the PSystem board) is the
standard every change follows; these components are its building blocks.
Any change to a screen must keep its phone view to the same standard: a new
feature is not done until it works, and looks right, on the phone too.

## Rules

- **One primary action per screen**, in the bottom `ActionBar` (thumb reach),
  a secondary beside it at most. Everything else goes in the "..." `ActionSheet`
  (grouped; destructive items last, in red).
- **Sheets, not dialogs**: choices, filters, sort, confirmations
  (`DecisionSheet`) and the client / period switchers open as bottom sheets.
- **Top-level screens** (the tabs, More) take a large title (`PhonePage`);
  drill-downs take `back` (compact centred bar, back left, one action right).
- **Facts as key/value** (`KeyValueCard`), lists as `ListRow`s in a `ListGroup`,
  filters as a `ChipRow` (first chip "All N"), views as `Segmented`, the one
  number that matters as a `KpiTile`. Status is a word plus a tone, never colour alone.
- **Wide grids** become a read-only `TableCard` (first column frozen) plus a
  one-record detail screen; bulk editing stays on the desktop.
- **44 px** minimum tap targets; primary buttons 48 px; 16 px side margins;
  ₹ with Indian grouping and tabular figures.
- **States**: `SkeletonList` while loading, `EmptyState` when there is nothing,
  `OfflineBanner` when offline.
- **Portal rule (the owner, 19 Dec 2026)**: pulls from and pushes to the GST
  portal (or the IRP) never start on the phone. Show `<DeskOnlyNote kind="pull" />`
  or `kind="push"` in place of the button, never a dead button. Watching a job
  started on the desktop is fine (read-only, no Retry / Re-pull). The app
  refuses anyway at its chokepoints (`src/lib/helperBridge.ts`'s phone guard
  on every `window.postMessage` to the Helper, `requirePortalDevice()` in
  `src/lib/phone/deskOnly.ts`, `enqueueJobs` / `retryJob` in `src/lib/autopilot.ts`),
  and `scripts/verify-phone-portal.mjs` keeps new senders going through them.
- **Duties, not roles**: an action shows only to a holder of its duty
  (`can('<duty>')`); where useful, a locked line "Needs the duty: …".
- **Coverage**: every route is listed in `src/lib/phone/coverage.ts` with its
  phase and status; `scripts/verify-phone-coverage.mjs` fails when a route is
  added to `src/App.tsx` without it.
- **Face ID (Phase 6)**: a sign-off or approval sheet confirms with Face ID /
  fingerprint by giving `DecisionSheet` a `confirmIdentity` (what is
  confirmed); elsewhere use `useIdentityConfirm()` from
  `src/components/auth/IdentityConfirm.tsx`. The password is always the
  fallback. Phone notifications: `PushToggle` (on More). See §11 and §12 of
  `docs/LOGIN_SECURITY.md`.
