// Where every screen stands on the phone (the PWA, from 19 Dec 2026).
//
// One entry for EVERY <Route path> in src/App.tsx, with the phase that brings
// its phone view and where it stands now:
// - 'phone':      built for the phone (the phone kit, src/components/phone/).
// - 'responsive': works on a phone as it is (public pages, simple forms).
// - 'pending':    opens inside the phone shell, but its own phone view comes in `phase`.
// Phases: 0 foundations (shell, More, sign-in, public pages); 1 Home, My work,
// Clients, Approvals and the client login; 2 Notices & Litigation; 3 the
// monthly GST working and returns; 4 Annual return and Builder; 5 Reports,
// Settings and the administrator's screens.
//
// scripts/verify-phone-coverage.mjs (in npm run typecheck) fails when a route
// is added to App.tsx without an entry here, or an entry names a route that is
// gone. The title is the phone shell's top bar title for the route.

export type PhoneStatus = 'responsive' | 'pending' | 'phone';
export interface PhoneCoverage { phase: 0 | 1 | 2 | 3 | 4 | 5; status: PhoneStatus; title: string }

export const PHONE_COVERAGE: Record<string, PhoneCoverage> = {
  // Public pages: never inside the shell.
  '/login': { phase: 0, status: 'responsive', title: 'Sign in' },
  '/agreement-confirm/:token': { phase: 0, status: 'responsive', title: 'Confirm agreement value' },
  '/reset-password': { phase: 0, status: 'responsive', title: 'Reset password' },
  '/d/:id': { phase: 0, status: 'responsive', title: 'Document' },
  '/engagement/:token': { phase: 0, status: 'responsive', title: 'Engagement letter' },
  '/': { phase: 0, status: 'responsive', title: 'GST Keeper' },
  '*': { phase: 0, status: 'responsive', title: 'Not found' },
  // The shell's own screens.
  '/more': { phase: 0, status: 'phone', title: 'More' },
  // Home, My work, Clients, Approvals, the client login.
  '/dashboard': { phase: 1, status: 'phone', title: 'Home' },
  '/my-work': { phase: 1, status: 'phone', title: 'My work' },
  '/client-documents': { phase: 1, status: 'phone', title: 'Documents' },
  '/add-client': { phase: 1, status: 'phone', title: 'Add client' },
  '/edit-client/:clientId': { phase: 1, status: 'phone', title: 'Edit client' },
  '/clients': { phase: 1, status: 'phone', title: 'Clients' },
  '/approvals': { phase: 1, status: 'phone', title: 'Approvals' },
  // Notices & Litigation.
  '/notices-dashboard': { phase: 2, status: 'pending', title: 'Notices' },
  '/notices-company-list': { phase: 2, status: 'pending', title: 'Notices by GSTIN' },
  '/notices-portal-sync': { phase: 2, status: 'pending', title: 'Portal sync' },
  '/notices-company/:clientId': { phase: 2, status: 'pending', title: 'Client notices' },
  '/notices-report': { phase: 2, status: 'pending', title: 'Notice report' },
  '/notices-gstin-wise-count': { phase: 2, status: 'pending', title: 'Notices' },
  '/notices-case-folder/:clientId/:caseId': { phase: 2, status: 'pending', title: 'Case' },
  '/notices-all': { phase: 2, status: 'pending', title: 'All notices' },
  '/notices/:id': { phase: 2, status: 'pending', title: 'Notice' },
  '/notices-queue': { phase: 2, status: 'pending', title: 'Notices' },
  '/notices-hearings': { phase: 2, status: 'pending', title: 'Notices' },
  '/notices-calendar': { phase: 2, status: 'pending', title: 'Calendar' },
  '/notices-autopilot': { phase: 2, status: 'pending', title: 'Portal autopilot' },
  '/notices-reply-factory': { phase: 2, status: 'pending', title: 'Reply factory' },
  '/notices-settings': { phase: 2, status: 'pending', title: 'Notices settings' },
  '/notices-cases': { phase: 2, status: 'pending', title: 'Cases' },
  '/notices-case/:clientId/:caseKey': { phase: 2, status: 'pending', title: 'Case' },
  '/notices-open/:id': { phase: 2, status: 'pending', title: 'Case' },
  '/litigation': { phase: 2, status: 'pending', title: 'Litigation' },
  '/litigation/:id': { phase: 2, status: 'pending', title: 'Matter' },
  '/litigation-mis': { phase: 2, status: 'pending', title: 'Litigation MIS' },
  '/refunds-all': { phase: 2, status: 'pending', title: 'Refunds' },
  '/refunds/:clientId/:arn': { phase: 2, status: 'pending', title: 'Refund' },
  '/drc03-all': { phase: 2, status: 'pending', title: 'DRC-03' },
  // The monthly GST working and returns.
  '/2b-reconciliation': { phase: 3, status: 'pending', title: '2B Reconciliation' },
  '/2b-and-rcm': { phase: 3, status: 'pending', title: '2B Reconciliation' },
  '/suspended-reco': { phase: 3, status: 'pending', title: 'Suspended reco' },
  '/itc-summary': { phase: 3, status: 'pending', title: 'ITC Summary' },
  '/rcm-summary': { phase: 3, status: 'pending', title: 'RCM Summary' },
  '/filing-status': { phase: 3, status: 'pending', title: 'Filing status' },
  '/reminders': { phase: 3, status: 'pending', title: 'GST reminders' },
  '/gst-running-update': { phase: 3, status: 'pending', title: 'GST update sheet' },
  '/gstr1-data': { phase: 3, status: 'pending', title: 'GSTR-1' },
  '/gstr3b': { phase: 3, status: 'pending', title: 'GSTR-3B' },
  '/gstr3b-adjustments': { phase: 3, status: 'pending', title: 'GSTR-3B adjustments' },
  '/advances': { phase: 3, status: 'pending', title: 'Advances' },
  // Annual return and Builder.
  '/annual-return': { phase: 4, status: 'pending', title: 'Annual return' },
  '/builder': { phase: 4, status: 'pending', title: 'Builder' },
  '/builder-setup': { phase: 4, status: 'pending', title: 'Builder setup' },
  '/builder-projects': { phase: 4, status: 'pending', title: 'Projects' },
  '/builder-projects/:projectId': { phase: 4, status: 'pending', title: 'Project' },
  '/builder-projects/:projectId/bookings': { phase: 4, status: 'pending', title: 'Bookings' },
  '/builder-projects/:projectId/bu-events': { phase: 4, status: 'pending', title: 'BU events' },
  '/builder-projects/:projectId/adjustments': { phase: 4, status: 'pending', title: 'Adjustments' },
  '/builder-projects/:projectId/fsi': { phase: 4, status: 'pending', title: 'FSI' },
  '/builder-returns': { phase: 4, status: 'pending', title: 'Builder return' },
  '/builder-dastavej': { phase: 4, status: 'pending', title: 'Builder' },
  '/builder-reports': { phase: 4, status: 'pending', title: 'Builder reports' },
  // Reports, Settings and the administrator's screens.
  '/reports': { phase: 5, status: 'pending', title: 'Reports' },
  '/manage-masters': { phase: 5, status: 'pending', title: 'Masters' },
  '/manage-employees': { phase: 5, status: 'pending', title: 'Employees' },
  '/user-control': { phase: 5, status: 'pending', title: 'User control' },
  '/subscriptions': { phase: 5, status: 'pending', title: 'Subscriptions' },
  '/settings': { phase: 5, status: 'pending', title: 'Settings' },
  '/change-history': { phase: 5, status: 'pending', title: 'Change history' },
  '/controls': { phase: 5, status: 'pending', title: 'Controls' },
};

/** The registry's entry for an address (its route pattern matched), or null. */
export function phoneCoverageFor(pathname: string): PhoneCoverage | null {
  if (PHONE_COVERAGE[pathname]) return PHONE_COVERAGE[pathname];
  const parts = pathname.split('/').filter(Boolean);
  for (const [pattern, entry] of Object.entries(PHONE_COVERAGE)) {
    if (pattern === '*' || !pattern.includes(':')) continue;
    const pp = pattern.split('/').filter(Boolean);
    if (pp.length !== parts.length) continue;
    if (pp.every((seg, i) => seg.startsWith(':') || seg === parts[i])) return entry;
  }
  return null;
}
