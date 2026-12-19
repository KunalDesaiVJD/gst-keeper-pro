// The phone shell (PWA, Phase 0, 19 Dec 2026; PSystem and PShNav boards):
// below 768 px MainLayout renders this instead of the sidebar. A compact top
// bar (the route's title, the client and period chips on client-scoped
// screens, the bell), the screen with safe-area padding, and the bottom tab
// bar: staff Home, My work, Clients, Notices, More; a client login Home,
// Documents, Returns, Profile. A tab the person's role does not open is left out.
import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronDown, FileCheck2, FileText, Home, Inbox, Menu, Scale, User, Users } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import NotificationBell from '@/components/notices/NotificationBell';
import { NOTICES_PATHS, onPath } from '@/components/layout/Sidebar';
import { phoneCoverageFor } from '@/lib/phone/coverage';
import { cn } from '@/lib/utils';
import { OfflineBanner } from '../OfflineBanner';
import { ClientPeriodSheet, periodLabel, useShellClients } from './ClientPeriodSheet';

interface Tab { key: string; label: string; to: string; icon: React.ReactNode; active: (p: string) => boolean }

const ic = 'h-6 w-6';
// Screens of More: every path a staff tab does not own (More stays marked on them).
const STAFF_TABS: Tab[] = [
  { key: 'home', label: 'Home', to: '/dashboard', icon: <Home className={ic} />, active: (p) => onPath(p, '/dashboard') },
  // TODO(Phase 1): a real My work screen (tasks allotted to me, reviews, the
  // desktop Helper jobs I watch). Until then Approvals (what I decide and what
  // I asked for) stands in.
  { key: 'work', label: 'My work', to: '/approvals', icon: <Inbox className={ic} />, active: (p) => onPath(p, '/approvals') },
  { key: 'clients', label: 'Clients', to: '/clients', icon: <Users className={ic} />,
    active: (p) => ['/clients', '/add-client', '/edit-client'].some((x) => onPath(p, x)) },
  { key: 'notices', label: 'Notices', to: '/notices-dashboard', icon: <Scale className={ic} />, active: (p) => NOTICES_PATHS.some((x) => onPath(p, x)) },
];
const CLIENT_TABS: Tab[] = [
  { key: 'home', label: 'Home', to: '/dashboard', icon: <Home className={ic} />, active: (p) => onPath(p, '/dashboard') },
  { key: 'docs', label: 'Documents', to: '/client-documents', icon: <FileText className={ic} />, active: (p) => onPath(p, '/client-documents') },
  { key: 'returns', label: 'Returns', to: '/gstr1-data', icon: <FileCheck2 className={ic} />, active: (p) => onPath(p, '/gstr1-data') },
];

/** Screens that work on one client and one period: the chips open the switcher. */
const CLIENT_SCOPED = ['/2b-and-rcm', '/2b-reconciliation', '/suspended-reco', '/itc-summary', '/rcm-summary', '/gstr1-data', '/gstr3b', '/gstr3b-adjustments', '/advances'];

export const PhoneShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isStaffRole, canOpenPath } = useAuth();
  const staff = isStaffRole();
  const { pathname } = useLocation();
  const { selectedClientId } = useClient();
  const { selectedMonth } = useMonth();
  const [sheet, setSheet] = useState(false);
  const scoped = staff && CLIENT_SCOPED.some((p) => onPath(pathname, p));
  const { clients } = useShellClients(scoped);
  const client = clients?.find((c) => c.id === selectedClientId) ?? null;

  const base = staff ? STAFF_TABS.filter((t) => canOpenPath(t.to)) : CLIENT_TABS;
  const owned = base.some((t) => t.active(pathname));
  const moreTab: Tab = staff
    ? { key: 'more', label: 'More', to: '/more', icon: <Menu className={ic} />, active: (p) => onPath(p, '/more') || !owned }
    : { key: 'profile', label: 'Profile', to: '/more', icon: <User className={ic} />, active: (p) => onPath(p, '/more') || onPath(p, '/settings') || !owned };
  const tabs = [...base, moreTab];

  const cover = phoneCoverageFor(pathname);
  // A screen built for the phone carries its own large title (PhonePage): the bar shows none.
  const ownTitle = cover?.status === 'phone';
  const title = !staff && onPath(pathname, '/settings') ? 'Profile'
    : !staff && onPath(pathname, '/gstr1-data') ? 'Returns'
    : cover?.title ?? 'GST Keeper';

  return (
    <div className="min-h-[100dvh] bg-background">
      <header className="sticky top-0 z-40 border-b border-border bg-card/95 pt-[env(safe-area-inset-top)] backdrop-blur">
        <div className="flex h-12 items-center gap-2 pl-4 pr-2">
          <h1 className={cn('min-w-0 flex-1 truncate font-heading text-[17px] font-semibold', ownTitle && 'sr-only')}>{title}</h1>
          {ownTitle ? <span className="flex-1" aria-hidden /> : null}
          {staff ? <NotificationBell /> : null}
        </div>
        {scoped ? (
          <div className="flex gap-2 px-4 pb-2">
            <button type="button" onClick={() => setSheet(true)} aria-label="Change client"
              className="flex h-9 min-w-0 flex-1 items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-[13px] font-medium">
              <span className="truncate">{client?.name ?? 'Choose client'}</span><ChevronDown className="h-3.5 w-3.5 flex-none" aria-hidden />
            </button>
            <button type="button" onClick={() => setSheet(true)} aria-label="Change period"
              className="flex h-9 flex-none items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-[13px] font-medium">
              {periodLabel(selectedMonth)}<ChevronDown className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        ) : null}
      </header>

      <main className="px-4 pb-[calc(var(--phone-tabbar-h)+24px)] pt-3">
        <OfflineBanner className="mb-3" />
        {children}
      </main>

      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 flex h-[var(--phone-tabbar-h)] justify-around border-t border-border bg-card/95 px-2 pb-[env(safe-area-inset-bottom)] pt-1.5 backdrop-blur">
        {tabs.map((t) => {
          const on = t.active(pathname);
          return (
            <Link key={t.key} to={t.to} aria-current={on ? 'page' : undefined}
              className={cn('flex min-h-[44px] w-[68px] flex-col items-center gap-0.5 text-[11px] font-medium', on ? 'text-primary' : 'text-muted-foreground')}>
              {t.icon}<span>{t.label}</span>
            </Link>
          );
        })}
      </nav>

      {scoped ? <ClientPeriodSheet open={sheet} onOpenChange={setSheet} clients={clients} /> : null}
    </div>
  );
};
