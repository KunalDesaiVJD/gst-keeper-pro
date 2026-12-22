import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Link, Outlet, Navigate, useLocation } from 'react-router-dom';
import { ErrorBoundary } from './ErrorBoundary';
import { lazyWithReload } from '@/lib/chunkReload';
import { useAuth } from '@/contexts/AuthContext';
import { liveStore } from '@/lib/live/liveClient';
import Sidebar, { SidebarContents } from './Sidebar';
import NotificationBell from '@/components/notices/NotificationBell';
import SearchPalette from '@/components/notices/SearchPalette';
import AutopilotBadge from '@/components/notices/autopilot/AutopilotBadge';
import { Loader2, Lock, LogOut, Menu } from 'lucide-react';
import { PERMISSION_LABEL, moduleForPath, type ModuleKey } from '@/lib/permissionCatalog';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { PageLoading } from './PageLoading';
import { FirmLogo } from '@/components/brand/FirmLogo';
import { checkForNewBuild, installBuildWatcher, newBuildAvailable } from '@/lib/buildVersion';
import { LicenceBanner } from './LicenceBanner';
import { HelperUpdateGate } from './HelperUpdateGate';
import { licenceAllowsModule, useLicence } from '@/lib/licence';
import { useDevice, portalAllowed } from '@/lib/device';
import { reloadToNewBuild } from '@/lib/pwa/swUpdate';
import { PhoneShell } from '@/components/phone/shell/PhoneShell';

// A client login opens only its own screens (the client menu, Sidebar's
// CLIENT_NAV_ITEMS); any other address goes back to its Dashboard. The
// database refuses staff functions to a client session as well
// (gst_client_rpc_allow, 20261217100000).
const CLIENT_PATHS = ['/dashboard', '/2b-and-rcm', '/itc-summary', '/gstr1-data', '/client-documents', '/settings', '/more'];

// The GST Assistant, loaded once a staff page is up.
// The assistant never takes the screen down with it: its own chunk reloads
// like a page's after a deploy, and an error in it hides only the panel.
const AssistantPanel = lazyWithReload(() => import('@/components/assistant/AssistantPanel'));
class AssistantBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error('[GST Assistant]', error); }
  render() { return this.state.failed ? null : this.props.children; }
}

/** A screen the employee's role (User Control → Roles) or the firm's licence does not open. */
const NoScreenAccess: React.FC<{ module: ModuleKey | null }> = ({ module }) => {
  const licence = useLicence();
  const notLicensed = !!module && !licenceAllowsModule(module, licence);
  const name = module ? <b>{PERMISSION_LABEL[module]?.replace(/^Open /, '')}</b> : 'this screen';
  return (
  <div className="mx-auto mt-16 max-w-md rounded-lg border bg-card p-6 text-center shadow-sm">
    <Lock className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
    <h1 className="text-base font-semibold">{notLicensed ? 'This screen is not in your plan' : 'This screen is not in your role'}</h1>
    <p className="mt-1 text-sm text-muted-foreground">
      {notLicensed
        ? <>The firm's licence does not include {name}. Ask your Firm Admin about adding it to the plan.</>
        : <>Your role does not include {name}. Ask a GST Manager to add it to your role, or to give it to you as an extra.</>}
    </p>
    <Button asChild size="sm" className="mt-4"><Link to="/dashboard">Go to Dashboard</Link></Button>
  </div>
  );
};

const MainLayout: React.FC = () => {
  const { isAuthenticated, isLoading, isStaffRole, canOpenPath, canOpenModule, user, logout } = useAuth();
  const location = useLocation();
  const [isSidebarMinimized, setIsSidebarMinimized] = useState(true);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  // Below 768 px: the phone shell (tab bar) in place of the sidebar (PWA, 19 Dec 2026).
  const { isPhoneLayout } = useDevice();

  // A newer build was deployed while this tab was open: its old page files are
  // gone, so the next page change loads the new build in full (buildVersion.ts).
  useEffect(() => { installBuildWatcher(); }, []);
  // Live updates: listens while someone is signed in (never for the seller's login, which holds no client data).
  const liveFor = user && user.role !== 'superadmin' ? user.id : null;
  useEffect(() => (liveFor ? liveStore.start() : undefined), [liveFor]);
  const firstPath = useRef(true);
  useEffect(() => {
    if (firstPath.current) { firstPath.current = false; return; }
    // Through the service worker (PWA) when there is one: a plain reload would bring the old build back.
    if (newBuildAvailable()) void reloadToNewBuild();
    else void checkForNewBuild();
  }, [location.pathname]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  // The superadmin is the seller's login (6 Dec 2026): subscriptions and
  // Firm Admins only, none of the firm's screens.
  if (user?.role === 'superadmin') {
    if (location.pathname !== '/subscriptions') return <Navigate to="/subscriptions" replace />;
    return (
      <div className="min-h-screen bg-background">
        <header className="sticky top-0 z-40 flex items-center gap-3 border-b border-border bg-card px-4 py-2 shadow-sm">
          <FirmLogo className="h-7 w-auto object-contain" textClassName="text-base" />
          <span className="text-sm font-medium text-muted-foreground">Superadmin · Subscriptions</span>
          <Button variant="ghost" size="sm" className="ml-auto gap-1" onClick={() => void logout()}>
            <LogOut className="h-4 w-4" />Log out
          </Button>
        </header>
        <main className="mx-auto max-w-7xl px-4 pb-16 pt-4 md:px-6 md:pt-6">
          <ErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<PageLoading />}><Outlet /></Suspense>
          </ErrorBoundary>
        </main>
      </div>
    );
  }

  // The page itself, the same in both shells.
  const page = (
    <ErrorBoundary resetKey={location.pathname}>
      {isStaffRole() && !canOpenPath(location.pathname)
        ? <NoScreenAccess module={moduleForPath(location.pathname)} />
        : user && !isStaffRole() && !CLIENT_PATHS.some(cp => location.pathname === cp || location.pathname.startsWith(cp + '/'))
        ? <Navigate to="/dashboard" replace />
        : <Suspense fallback={<PageLoading />}><Outlet /></Suspense>}
    </ErrorBoundary>
  );
  const assistant = isStaffRole() && canOpenModule('module_assistant')
    ? <AssistantBoundary><Suspense fallback={null}><AssistantPanel /></Suspense></AssistantBoundary>
    : null;

  if (isPhoneLayout) {
    return (
      <>
        <PhoneShell>
          {/* CAPTCHAs for the office agent are portal work: desktop only. */}
          {isStaffRole() && portalAllowed() && <AutopilotBadge />}
          {isStaffRole() && <LicenceBanner />}
          {page}
        </PhoneShell>
        {assistant}
        {isStaffRole() && <SearchPalette />}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Desktop fixed rail (hidden below md) */}
      <Sidebar
        isMinimized={isSidebarMinimized}
        onToggleMinimize={() => setIsSidebarMinimized(!isSidebarMinimized)}
      />

      {/* Mobile drawer holding the exact same nav */}
      <Sheet open={isMobileNavOpen} onOpenChange={setIsMobileNavOpen}>
        <SheetContent
          side="left"
          className="w-72 p-0 bg-sidebar text-sidebar-foreground border-sidebar-border flex flex-col md:hidden [&>button]:right-3 [&>button]:top-6 [&>button]:p-1 [&>button]:text-sidebar-foreground [&>button]:opacity-100"
        >
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarContents inDrawer onNavigate={() => setIsMobileNavOpen(false)} />
        </SheetContent>
      </Sheet>

      <div className={cn('transition-all duration-300', isSidebarMinimized ? 'md:ml-14' : 'md:ml-64')}>
        {/* Mobile top bar with hamburger (hidden at md and up) */}
        <header className="md:hidden sticky top-0 z-40 flex items-center gap-3 border-b border-border bg-card px-4 py-2 shadow-sm">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Open navigation menu"
            onClick={() => setIsMobileNavOpen(true)}
          >
            <Menu className="h-5 w-5" />
          </Button>
          <FirmLogo className="h-7 w-auto object-contain" textClassName="text-base" />
          <div className="ml-auto">{isStaffRole() && <NotificationBell />}</div>
        </header>

        {/* Desktop notification bell */}
        <div className="hidden md:fixed md:top-4 md:right-4 md:z-40 md:block">
          {isStaffRole() && <NotificationBell />}
        </div>

        <main className="min-h-screen px-4 pb-24 pt-4 md:px-6 md:pb-24 md:pt-6">
          {/* CAPTCHAs waiting for a person (portal autopilot), on every staff page (never on a phone: portal work). */}
          {isStaffRole() && portalAllowed() && <AutopilotBadge />}
          {/* The licence: grace, read-only or suspended (none on the seller's own database). */}
          {isStaffRole() && <LicenceBanner />}
          {isStaffRole() && <HelperUpdateGate />}
          {/* The sidebar stays while the next page's code loads. */}
          {/* A page that fails shows a message here; the sidebar stays (never a blank screen). */}
          {page}
        </main>
        {assistant}
      </div>

      {/* Ctrl K / ⌘K search over clients and notices - only for staff */}
      {isStaffRole() && <SearchPalette />}

      {/* Quick actions floating button - only for staff */}
    </div>
  );
};

export default MainLayout;
