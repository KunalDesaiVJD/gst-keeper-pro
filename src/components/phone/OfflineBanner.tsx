import React, { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { cn } from '@/lib/utils';

const LAST_ONLINE_KEY = 'gstk_last_online_at';

function hhmm(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Whether the browser is online, and when it last was (kept for the banner). */
export function useOnline(): { online: boolean; lastOnlineAt: number | null } {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [lastOnlineAt, setLast] = useState<number | null>(() => {
    try { return Number(sessionStorage.getItem(LAST_ONLINE_KEY)) || null; } catch { return null; }
  });
  useEffect(() => {
    const mark = () => { const now = Date.now(); setLast(now); try { sessionStorage.setItem(LAST_ONLINE_KEY, String(now)); } catch { /* storage off */ } };
    if (navigator.onLine) mark();
    const up = () => { setOnline(true); mark(); };
    const down = () => setOnline(false);
    const beat = window.setInterval(() => { if (navigator.onLine) mark(); }, 60_000);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.clearInterval(beat); window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  return { online, lastOnlineAt };
}

/** "Offline · showing data from 10:42": shown only while offline. Nothing is saved until the connection is back. */
export const OfflineBanner: React.FC<{ className?: string }> = ({ className }) => {
  const { online, lastOnlineAt } = useOnline();
  if (online) return null;
  return (
    <div role="status" className={cn('flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[13px] text-foreground', className)}>
      <WifiOff className="h-4 w-4 flex-none" aria-hidden />
      <span><b className="font-semibold">Offline</b>{lastOnlineAt ? ` · showing data from ${hhmm(lastOnlineAt)}` : ''}. Changes wait until you are back online.</span>
    </div>
  );
};
