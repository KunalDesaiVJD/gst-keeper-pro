// v3 (19 Dec 2026, board NtAll): how many notices each Show tile would list,
// under every other filter in force. Read-only head counts through the list's
// own filter (applyListFilters), so a tile's figure is the list's total once
// it is picked.
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { applyListFilters, listSearch, type ListFilter, type NoticeListParams } from '@/lib/noticeQueries';

export const SHOW_TILES = ['open', 'overdue', 'due7', 'unassigned', 'exposure'] as const satisfies readonly ListFilter[];
export type ShowTile = typeof SHOW_TILES[number];

export function useNoticeShowCounts(params: NoticeListParams, meId: string | null) {
  const base: NoticeListParams = { ...params, filter: 'all', page: 1, sort: undefined, dir: undefined };
  return useQuery({
    queryKey: ['notice-list', 'show-counts', listSearch(base), meId],
    staleTime: 60_000,
    queryFn: async (): Promise<Record<ShowTile, number>> => {
      const res = await Promise.all(SHOW_TILES.map(async (f) => {
        const { count, error } = await applyListFilters(
          supabase.from('notice_facts').select('id', { count: 'exact', head: true }), { ...base, filter: f }, meId);
        if (error) throw error;
        return [f, count ?? 0] as const;
      }));
      return Object.fromEntries(res) as Record<ShowTile, number>;
    },
  });
}
