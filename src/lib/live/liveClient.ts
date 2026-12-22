// The live updates engine wired to Supabase and this browser tab.
import { supabase } from '@/integrations/supabase/client';
import { TAB_ID } from '@/lib/changeLogHeaders';
import { LiveStore, type LiveAnswer } from './liveStore';
import { areaOf } from './tables';

export const liveStore = new LiveStore({
  ask: async (cursor) => {
    const { data, error } = await supabase.rpc('live_changes_since' as never, { p_cursor: cursor } as never);
    if (error) throw error;
    return data as unknown as LiveAnswer;
  },
  // The bell is a public topic: it carries the area of work and nothing else
  // (Realtime cannot see GST Keeper's sign-in), so what it says is never
  // trusted or shown; it only makes this tab ask the database.
  openBell: (onRing) => {
    let joined = false;
    const channel = supabase
      .channel('gst-live')
      .on('broadcast', { event: 'changed' }, (m) => {
        const area = (m as { payload?: { area?: unknown } }).payload?.area;
        onRing(typeof area === 'string' ? area : null);
      })
      .subscribe((status) => {
        // Joined again after a drop: ask what was missed.
        if (status === 'SUBSCRIBED') { if (joined) onRing(null); joined = true; }
      });
    return () => { void supabase.removeChannel(channel); };
  },
  areaOf,
  tab: TAB_ID,
  isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  onReturn: (cb) => {
    const back = () => { if (document.visibilityState !== 'hidden') cb(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    window.addEventListener('online', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      window.removeEventListener('online', back);
    };
  },
  now: () => Date.now(),
  random: Math.random,
});
