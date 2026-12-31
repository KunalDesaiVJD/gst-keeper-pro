import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/gstr9/badge';
import { InfoBanner } from '@/components/page';
import { importWords, t13ImportProblem } from '@/lib/gstr9/table8Imports';
import { itcNextYear } from '../figure/targetsFinish';
import { itcEntry8 } from '../gstr9form/sourceTargets';
import { StepNotice } from '../notices/StepNotices';
import { SectionCard } from '../ui';
import { FigureTable } from './FigureTable';
import { typedAmount, useT13Import } from './useT13Import';

/** Checked before the rule: said once on the step, and nothing is held by it. */
export const T13ImportNotice: React.FC = () => {
  const { m } = useT13Import();
  const problem = m.kept ? t13ImportProblem(m) : null;
  if (!problem) return null;
  return <StepNotice id="t13import" level="todo" short="Import of goods may be in 8C">{problem} This working was signed off before the app asked it. If GSTR-9 is not filed yet, reopen it and correct 8C, 8G and 8H1 first.</StepNotice>;
};

/** How much of Table 13 is import of goods: that part is 8H1 and 8G, never 8C (docs §76). */
export const T13ImportPart: React.FC = () => {
  const { m, asked, problem, readOnly, saveAll, saveNone, save } = useT13Import();
  const [i, setI] = useState('');
  const [x, setX] = useState('');
  useEffect(() => { setI(m.h1.i ? String(m.h1.i) : ''); setX(m.h1.x ? String(m.h1.x) : ''); }, [m.h1.i, m.h1.x]);
  if (!asked) return null;
  const given = Math.abs(m.h1.i) > 0.004 || Math.abs(m.h1.x) > 0.004;
  const amount = { i: typedAmount(i), x: typedAmount(x) };
  const bad = amount.i === null || amount.x === null;
  const same = amount.i === m.h1.i && amount.x === m.h1.x;
  const done = (text: string) => toast.success(text);
  return (
    <SectionCard
      title="Table 13: how much of it is import of goods?"
      description="Import IGST claimed next year goes to 8G and 8H1, never to 8C. Table 13 itself stays whole."
      excelRef="GSTR-9 Tables 8C, 8G, 8H1 and 13"
      actions={problem && !m.kept ? <Badge variant="destructive">Answer needed</Badge> : given || m.none ? <Badge variant="info">{given ? `Import: ${importWords(m.h1)}` : 'None of it is import'}</Badge> : undefined}
    >
      <FigureTable
        label="Import of goods in Table 13"
        columns={[{ key: 'i', header: 'IGST' }, { key: 'x', header: 'Cess' }]}
        rows={[
          { key: 't13', code: '13', label: 'Claimed next year (Table 13)', values: { ...m.t13 }, links: { i: itcNextYear('t13', 'i'), x: itcNextYear('t13', 'x') } },
          { key: 'h1', code: '8H1', label: 'Of it, import of goods (also in 8G)', values: { ...m.h1 }, links: { i: itcEntry8('8H1')('i'), x: itcEntry8('8H1')('x') } },
          { key: 'c', code: '8C', label: 'The rest, for 8C', kind: 'total', values: { ...m.rest } },
        ]}
      />
      {problem && <InfoBanner tone="warn" className="py-1.5 text-xs">{problem}</InfoBanner>}
      {!readOnly && (
        <div className="flex flex-wrap items-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => { saveAll(); done('All of the IGST is import: 8H1 and 8G filled'); }}>All of it is import</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => { saveNone(); done('None of it is import: it stays in 8C'); }}>None of it is import</Button>
          <span className="pb-2 text-xs text-muted-foreground">or a part:</span>
          <label className="text-xs text-muted-foreground">Import IGST
            <Input className="mt-0.5 h-8 w-36 text-right tabular-nums" inputMode="decimal" value={i} onChange={(e) => setI(e.target.value)} />
          </label>
          <label className="text-xs text-muted-foreground">Import cess
            <Input className="mt-0.5 h-8 w-28 text-right tabular-nums" inputMode="decimal" value={x} onChange={(e) => setX(e.target.value)} />
          </label>
          <Button type="button" size="sm" disabled={bad || same} title={bad ? 'Type an amount, nil or more' : undefined} onClick={() => { if (!bad) { save({ i: amount.i!, x: amount.x! }); done('Import part saved in 8H1'); } }}>Save part</Button>
        </div>
      )}
    </SectionCard>
  );
};
