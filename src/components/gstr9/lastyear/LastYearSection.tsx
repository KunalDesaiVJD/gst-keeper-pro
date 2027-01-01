import React from 'react';
import { Lock } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { needsDecision, SOURCE_WORDS, STATE_WORDS, valueWords, type LastYearState } from '@/lib/gstr9/lastYear';
import type { StepKey } from '@/lib/gstr9/engine';
import { docHref } from '@/lib/docLinks';
import { SectionCard } from '../ui';
import { StepNotice } from '../notices/StepNotices';
import { StepLink } from '../annexures/StepLink';
import { AnnualPullButton } from '../portal/AnnualPullDialog';
import { LastYearChange } from './LastYearChange';
import { useLastYear } from './lastYearContext';

const TONE: Record<LastYearState, 'success' | 'warning' | 'secondary' | 'outline'> = {
  fill: 'secondary', filled: 'success', changed: 'warning', differs: 'warning', ask: 'warning', nil: 'outline', none: 'outline', off: 'outline',
};
const th = 'border-b px-2 py-1.5 font-semibold';
const td = 'border-b px-2 py-1.5 align-top';

/** Portal data, Last year: what last year's GSTR-9 / 9C brings into this working, and what to look at (docs §90). */
export const LastYearSection: React.FC = () => {
  const ly = useLastYear();
  if (!ly) return null;
  const { sources: s, items, pointers, error, loading, waits } = ly;
  const shown = items.filter((i) => i.state !== 'off');
  const open = shown.filter(needsDecision).length;
  return (
    <SectionCard
      title={`From last year's GSTR-9 and GSTR-9C${s ? `, FY ${s.lastFy}` : ''}`}
      description="The return filed on the portal is used; where it cannot be read, our own locked working of that year. A figure brought in is frozen."
      actions={<AnnualPullButton keys={['lastFiled', 'lastPdf']} variant="outline" className="h-8">Pull last year&apos;s return</AnnualPullButton>}
    >
      {error && <p className="text-sm text-destructive-strong">Last year&apos;s return could not be read: {error}</p>}
      {!error && loading && !s && <p className="text-sm text-muted-foreground">Reading last year&apos;s return…</p>}
      {open > 0 && <StepNotice id="last-year" level="todo" short={`${open} figure${open === 1 ? '' : 's'} from last year to decide`}>{shown.filter(needsDecision).map((i) => `${i.place.label}: ${i.why}`).join(' ')}</StepNotice>}
      {s && (
        <>
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <div><dt className="inline text-muted-foreground">GSTR-9: </dt><dd className="inline">{s.g9 ? `Filed return read${s.g9.arn ? `, ARN ${s.g9.arn}` : ''}` : s.g9Why}</dd></div>
            <div>
              <dt className="inline text-muted-foreground">GSTR-9C: </dt>
              <dd className="inline">
                {s.c9 ? `Filed return read${s.c9.arn ? `, ARN ${s.c9.arn}` : ''}` : s.c9Why}
                {s.c9PdfUrl && <> <a className="text-primary underline-offset-2 hover:underline" href={docHref(s.c9PdfUrl)} target="_blank" rel="noreferrer">Open the PDF</a></>}
              </dd>
            </div>
          </dl>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-sm" aria-label="Figures brought from last year">
              <thead className="bg-muted text-left text-muted-foreground">
                <tr><th className={th}>This year</th><th className={th}>From last year</th><th className={`${th} text-right`}>Last year&apos;s figure</th><th className={`${th} text-right`}>Here now</th><th className={th}>Status</th><th className={th} /></tr>
              </thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i.key}>
                    <td className={td}><StepLink step={i.place.step as StepKey} className="text-left font-normal">{i.place.label}</StepLink></td>
                    <td className={td}>{i.place.from}{i.source && <span className="block text-xs text-muted-foreground">{SOURCE_WORDS[i.source]}{i.arn ? `, ARN ${i.arn}` : ''}</span>}</td>
                    <td className={`${td} text-right tabular-nums`}>{valueWords(i.last ?? i.row?.value ?? null)}</td>
                    <td className={`${td} text-right tabular-nums`}>{valueWords(i.here)}</td>
                    <td className={td}>
                      <Badge variant={TONE[i.state]} className="gap-1 whitespace-nowrap text-[11px] font-normal">{(i.state === 'filled' || i.state === 'changed') && <Lock className="h-2.5 w-2.5" aria-hidden />}{STATE_WORDS[i.state]}</Badge>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{i.state === 'none' && !s.working ? '' : i.why}{i.state === 'fill' && waits ? ` ${waits}` : ''}</span>
                    </td>
                    <td className={td}><LastYearChange item={i} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pointers.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-sm font-semibold">To look at, nothing is filled</h4>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {pointers.map((p) => <li key={p.id}>{p.text} <StepLink step={p.step as StepKey}>Open</StepLink></li>)}
              </ul>
            </div>
          )}
        </>
      )}
    </SectionCard>
  );
};
