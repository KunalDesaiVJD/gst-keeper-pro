// Annual return › Portal data on the phone: what last year's GSTR-9 / 9C brought in (docs/GSTR9_9C_WORKINGS.md §90).
// A frozen figure is changed by duty here as on the desktop; no pull starts here.
import React from 'react';
import { ListGroup, ListRow } from '@/components/phone';
import { LastYearChange } from '@/components/gstr9/lastyear/LastYearChange';
import { useLastYear } from '@/components/gstr9/lastyear/lastYearContext';
import { STATE_WORDS, valueWords, type LastYearState } from '@/lib/gstr9/lastYear';
import { ToneBadge } from '../phase4Ui';

const TONE: Record<LastYearState, 'ok' | 'warn' | 'muted' | 'info'> = { fill: 'info', filled: 'ok', changed: 'warn', differs: 'warn', ask: 'warn', nil: 'muted', none: 'muted', off: 'muted' };

export const AnnualLastYearPhone: React.FC = () => {
  const ly = useLastYear();
  if (!ly) return null;
  const shown = ly.items.filter((i) => i.state !== 'off');
  if (ly.error) return <ListGroup label="From last year"><ListRow title="Last year's return could not be read" sub={ly.error} /></ListGroup>;
  if (!shown.length) return null;
  return (
    <>
      <ListGroup label={`From last year's GSTR-9 and 9C${ly.sources ? `, FY ${ly.sources.lastFy}` : ''}`}>
        {shown.map((i) => (
          <ListRow
            key={i.key}
            title={i.place.label}
            sub={<span className="whitespace-normal">{i.last !== null || i.row ? `${i.place.from}: ${valueWords(i.last ?? i.row!.value)}. ` : ''}{i.state === 'differs' ? `Here: ${valueWords(i.here)}. ` : ''}{i.why}{i.state === 'fill' && ly.waits ? ` ${ly.waits}` : ''}{i.row && <span className="mt-1.5 block"><LastYearChange item={i} /></span>}</span>}
            trailing={<ToneBadge tone={TONE[i.state]}>{STATE_WORDS[i.state]}</ToneBadge>}
          />
        ))}
      </ListGroup>
      {ly.pointers.length > 0 && (
        <ListGroup label="To look at, nothing is filled">
          {ly.pointers.map((p) => <ListRow key={p.id} title={<span className="whitespace-normal text-[13px] font-normal">{p.text}</span>} />)}
        </ListGroup>
      )}
    </>
  );
};
