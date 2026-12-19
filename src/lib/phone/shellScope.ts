// Which screens the phone shell scopes to one client and one period (Phase 1,
// 19 Dec 2026). On these the shell's top bar carries the client and period
// chips (PhoneShell, ClientPeriodSheet), which set the same ClientContext /
// MonthContext the page reads; the page's own client / period selector is
// then a duplicate on the phone and should be hidden there:
//
//   const hideOwnPicker = useShellPicksClientPeriod();
//   {hideOwnPicker ? null : <ClientSelect ... />}
//
// or, for markup only, the CSS class `phone-hide` (src/index.css).
import { useLocation } from 'react-router-dom';
import { useDevice } from '@/lib/device';

/** Screens that work on one client and one period: the shell's chips open the switcher. */
export const SHELL_SCOPED_PATHS = [
  '/2b-and-rcm', '/2b-reconciliation', '/suspended-reco', '/itc-summary', '/rcm-summary',
  '/gstr1-data', '/gstr3b', '/gstr3b-adjustments', '/advances',
];

const onPath = (pathname: string, p: string) => pathname === p || pathname.startsWith(`${p}/`);

/** True when the shell shows its client and period chips on this path. */
export function shellShowsClientPeriod(pathname: string): boolean {
  return SHELL_SCOPED_PATHS.some((p) => onPath(pathname, p));
}

/**
 * True when the phone shell is up AND its chips choose the client and period
 * for this screen: hide the page's own selector then. False on the desktop.
 */
export function useShellPicksClientPeriod(): boolean {
  const { isPhoneLayout } = useDevice();
  const { pathname } = useLocation();
  return isPhoneLayout && shellShowsClientPeriod(pathname);
}
