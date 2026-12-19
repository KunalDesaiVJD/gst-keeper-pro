// What kind of device this is, for the phone app (PWA, Phase 0, 19 Dec 2026).
//
// Two separate questions:
// - deviceClass: is this a phone (or tablet) at all? iPhone, iPad (iPadOS
//   says "Macintosh" but has a touch screen) and Android are 'phone'; every
//   other browser is 'desktop'. The sign-in sends it to auth-session (one
//   phone session and one desktop session per person, the duty use_phone_app),
//   and portal work (pulls and pushes through the GST Keeper Helper) never
//   starts on a 'phone' (portalAllowed).
// - isPhoneLayout: is the window narrow (< 768 px)? Then MainLayout shows the
//   phone shell (tab bar) instead of the sidebar. A narrow desktop window gets
//   the phone layout too, but stays a desktop for sign-in and the portal.
import { useEffect, useState } from 'react';

export type DeviceClass = 'phone' | 'desktop';

/** Below this width the phone shell replaces the sidebar (Tailwind's md). */
export const PHONE_LAYOUT_MAX = 767;

let cached: DeviceClass | null = null;

/** 'phone' for iOS, iPadOS and Android touch devices; 'desktop' otherwise. Fixed for the page's life. */
export function detectDeviceClass(): DeviceClass {
  if (cached) return cached;
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  const touch = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0;
  const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean; platform?: string } }).userAgentData;
  let phone = false;
  if (/iPhone|iPad|iPod/i.test(ua)) phone = true;
  // iPadOS 13+ asks for the desktop site and reports a Mac; a Mac has no touch screen.
  else if (/Macintosh/i.test(ua) && touch > 1) phone = true;
  else if (/Android/i.test(ua) || uaData?.platform === 'Android') phone = true;
  else if (uaData?.mobile === true) phone = true;
  cached = phone ? 'phone' : 'desktop';
  return cached;
}

/** True when the app runs installed (home-screen icon), not in a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosStandalone || (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
}

/**
 * Portal work (pulls from and pushes to the GST portal or the IRP) runs only
 * on a desktop with the GST Keeper Helper (the owner, 19 Dec 2026). Never on
 * a phone, whatever the window's width.
 */
export function portalAllowed(): boolean {
  return detectDeviceClass() !== 'phone';
}

/** "phone" or "computer", for messages about the other sign-in. */
export function deviceWord(cls: DeviceClass = detectDeviceClass()): 'phone' | 'computer' {
  return cls === 'phone' ? 'phone' : 'computer';
}

function narrow(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth <= PHONE_LAYOUT_MAX;
}

export interface DeviceInfo {
  deviceClass: DeviceClass;
  /** The window is narrower than 768 px: the phone shell. */
  isPhoneLayout: boolean;
  /** Installed to the home screen. */
  standalone: boolean;
}

export function useDevice(): DeviceInfo {
  const [isPhoneLayout, setPhoneLayout] = useState(narrow);
  const [standalone, setStandalone] = useState(isStandalone);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(`(max-width: ${PHONE_LAYOUT_MAX}px)`);
    const sa = window.matchMedia('(display-mode: standalone)');
    const onWidth = () => setPhoneLayout(mql.matches);
    const onMode = () => setStandalone(isStandalone());
    onWidth();
    mql.addEventListener('change', onWidth);
    sa.addEventListener('change', onMode);
    return () => {
      mql.removeEventListener('change', onWidth);
      sa.removeEventListener('change', onMode);
    };
  }, []);
  return { deviceClass: detectDeviceClass(), isPhoneLayout, standalone };
}
