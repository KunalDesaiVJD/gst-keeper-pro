import React from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { InfoBanner } from '@/components/page';
import { Button } from '@/components/ui/button';

/** Who changed the data a report was built from (no names: not known). */
export interface DataChanged { names: string[] }

const words = (names: string[]) => (names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and '));

/** Above a built report whose data changed since: the report stays as it is until Refresh. */
export const DataChangedLine: React.FC<{
  changed: DataChanged | null; onRefresh: () => void; refreshing: boolean; className?: string;
}> = ({ changed, onRefresh, refreshing, className }) => (changed || refreshing ? (
  <InfoBanner tone="info" className={className} action={(
    <Button type="button" size="sm" variant="outline" className="h-11 md:h-7 md:text-xs" onClick={onRefresh} disabled={refreshing}>
      {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden />} Refresh
    </Button>
  )}>
    <span>{refreshing ? 'Building the report again.' : `Data changed since this was built${changed?.names.length ? ` by ${words(changed.names)}` : ''}.`}</span>
  </InfoBanner>
) : null);
