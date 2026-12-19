// Demands with no work recorded (notice_stale_demands, 20261027100000): one
// query behind both Home's tile and its side card (v3, 19 Dec 2026).
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

export interface Stale {
  id: string; client_name: string | null; form_code: string | null; reference_number: string | null; financial_year: string | null;
  amount_of_demand: number | null; effective_due: string | null; days_overdue: number | null; due_basis_note: string | null;
}

/** The list behind both the Home tile and the side card (one query, cached). */
export function useStaleDemands(enabled = true) {
  return useQuery({
    queryKey: ['notice-stale-demands'],
    staleTime: 5 * 60_000,
    enabled,
    queryFn: async (): Promise<Stale[]> => {
      const { data, error } = await supabase.rpc('notice_stale_demands');
      // Before 20261027100000: nothing to show.
      if (error) return [];
      return (data ?? []) as Stale[];
    },
  });
}

/** Count and amount at stake, for Home's tile. */
export const staleSummary = (rows: Stale[] | undefined) =>
  rows ? { count: rows.length, amount: rows.reduce((s, r) => s + Number(r.amount_of_demand ?? 0), 0) } : undefined;

