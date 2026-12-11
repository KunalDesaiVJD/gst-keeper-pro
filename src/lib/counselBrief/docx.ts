// The counsel brief as a Word file (docxKit): the letterhead, the cover table,
// the synopsis in numbered paragraphs, the points for counsel, and each
// section's table, with the privileged footer and "Page x of y". The same
// model and the same tables as the PDF and the Excel.
import { fileBase } from '@/lib/reportExport/layout';
import { docxKit, saveBlob } from '@/lib/docxKit';
import { fmtD, type CounselBrief } from './model';
import { briefTables, PRIVILEGED_FOOTER } from './tables';

const money = (n: number | string) => (typeof n === 'number' ? Math.round(n).toLocaleString('en-IN') : n);
const date = (v: string | number) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? fmtD(v) : String(v));

export async function counselBriefDocx(b: CounselBrief): Promise<Blob> {
  const k = await docxKit();
  const t = briefTables(b);
  const client = b.identification.find((f) => f.label === 'Client')?.value ?? '';
  const caseId = b.identification.find((f) => f.label === 'Case ID')?.value ?? '';
  let list = 0;
  const synList = ++list;
  const pointList = ++list;
  const children = [
    ...k.letterhead(),
    ...k.title('Counsel brief', `${client}${caseId ? `  ·  Case ${caseId}` : ''}  ·  Prepared ${b.preparedOn}`),
    k.para(PRIVILEGED_FOOTER, { italic: true, muted: true }),

    k.heading('1. Cover and identification'),
    k.kv(t.cover.rows.map((r) => [String(r[0]), String(r[1])])),
    k.spacer(),
    k.table(b.kpis.map((x) => x.label), [b.kpis.map((x) => `${typeof x.value === 'number' && /demand|deposit/i.test(x.label) ? `Rs. ${money(x.value)}` : x.value}${x.note ? `\n${x.note}` : ''}`)], b.kpis.map(() => 1)),

    k.heading('2. Brief and synopsis'),
    k.numbered(b.synopsis.subject || 'Nothing has been read from the case yet.', synList),
    ...b.synopsis.summaries.map((s) => k.numbered(`${s.date ? `${fmtD(s.date)}, ` : ''}${s.title}: ${s.text}`, synList)),
    k.heading('Points for counsel', 2),
    ...(b.points.length
      ? b.points.flatMap((p) => [k.numbered(p.title, pointList, { bold: true, justify: false }), k.para(p.text, { justify: true })])
      : [k.para('None of the fixed points (limitation extension, s.75(4) hearing, s.128A waiver) applies on the papers on record.', { muted: true })]),
    k.heading('Legal provisions invoked', 2),
    k.table(t.provisions.headers, t.provisions.rows, [36, 12, 52]),
    k.heading('Demand: show cause notice and order', 2),
    k.para(t.compare.notes?.[0] ?? '', { muted: true, size: 8.5 }),
    k.table(t.compare.headers, t.compare.rows.map((r) => r.map((v, i) => (i >= 2 ? money(v) : v))), [20, 16, 20, 20, 24], { align: ['left', 'left', 'right', 'right', 'right'] }),

    k.heading('3. List of dates'),
    k.table(t.dates.headers, t.dates.rows.map((r) => [date(r[0]), ...r.slice(1)]), [12, 9, 17, 13, 38, 11]),
    ...(b.undated.length ? [k.heading('Undated papers', 2), k.table(t.undated.headers, t.undated.rows, [10, 18, 13, 48, 11])] : []),

    k.heading('4. Statutory time limits'),
    k.table(t.limits.headers, t.limits.rows.map((r) => [date(r[0]), ...r.slice(1)]), [13, 24, 12, 11, 10, 30]),

    k.heading('5. Demand, payments and pre-deposit'),
    k.table(t.demand.headers, t.demand.rows.map((r) => r.map((v, i) => (i >= 2 ? money(v) : v))), [30, 14, 14, 14, 14, 14], { align: ['left', 'left', 'right', 'right', 'right', 'right'] }),
    k.spacer(),
    k.table(t.money.headers, t.money.rows.map((r) => [date(r[0]), r[1], r[2], money(r[3]), r[4]]), [13, 13, 22, 14, 38], { align: ['left', 'left', 'left', 'right', 'left'] }),

    k.heading('6. Linked proceedings'),
    k.table(t.chain.headers, t.chain.rows.map((r) => r.map((v, i) => (i === 6 ? money(v) : v))), [15, 14, 27, 10, 16, 8, 10]),

    k.heading('7. Grounds and issues'),
    k.table(t.grounds.headers, t.grounds.rows, [5, 18, 63, 14]),

    k.heading('8. Papers not read or not downloaded'),
    k.table(t.gaps.headers, t.gaps.rows.map((r) => [r[0], date(r[1]), r[2]]), [40, 13, 47]),

    k.heading('9. Annexure index'),
    k.table(t.annexures.headers, t.annexures.rows.map((r) => [r[0], date(r[1]), r[2], r[3]]), [8, 13, 49, 30]),
    k.para(t.annexures.notes?.[0] ?? '', { muted: true, size: 8 }),

    ...(b.appealDrafts.length ? [
      k.pageBreak(),
      k.heading('Appeal drafts'),
      ...b.appealDrafts.flatMap((d) => {
        list += 1;
        return [
          k.heading(`${d.label}, version ${d.version}${d.status === 'final' ? ' (final)' : ' (draft)'}`, 2),
          ...d.body.replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => k.numbered(p, list)),
        ];
      }),
    ] : []),

    k.heading('Sign-off'),
    k.table(t.signoff.headers, t.signoff.rows, [20, 30, 30, 20]),
  ];
  return k.build({ title: b.title, footer: PRIVILEGED_FOOTER, runningHead: `Counsel brief  ·  ${client}`, children });
}

export async function downloadCounselBriefDocx(b: CounselBrief): Promise<void> {
  saveBlob(await counselBriefDocx(b), `${fileBase(b.fileBase)}.docx`);
}
