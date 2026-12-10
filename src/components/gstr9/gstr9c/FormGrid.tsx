import React, { useCallback, useMemo } from 'react';
import { Lock, RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import { GridColumn, GridFooterRow, SheetGrid } from '../grid/SheetGrid';
import { diffTone, SGST_LOCKED_TITLE } from '../grid/columns';
import { fmtMoney } from '../grid/money';
import { JustifyControl, useDiffLine } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import type { Formulas, Gstr9cDoc } from '@/lib/gstr9/types';
import { LOCKED_TITLE } from '@/lib/gstr9/sourceLock';
import { enterLine, Figures, FORM_HEAD_LABEL, FormHead, FormLine, fPath, fPaths, lineLink, lineValue } from './formLines';
import { FigLink } from '../figure/FigLink';
import { PIN_LAST_ROW } from '../gstr9form/helpers';
import { CellIsland } from '../grid/CellIsland';

/** The portal's equality check for a typed-over line (5Q, 9Q), shown only while it fails. */
const TieStatus: React.FC<{ tieKey: string; full?: boolean }> = ({ tieKey, full }) => {
  const d = useDiffLine(tieKey);
  return d?.open ? <JustifyControl lineKey={tieKey} compact={!full} /> : null;
};

/**
 * 5Q / 7F / 9Q / 12E / 14S: from the filed GSTR-9 on the portal, never typed (FiledG9Strip pulls it).
 * "Filed GSTR-9" once pulled; "Not pulled" with the open tie line's badge until then.
 */
export const G9SourceBadge: React.FC<{ filed: boolean; tieKey: string; formula?: string; title?: string }> = ({ filed, tieKey, formula, title }) => (
  <span className="inline-flex items-center gap-1">
    {!filed && tieKey && <TieStatus tieKey={tieKey} />}
    <Badge
      variant={filed ? 'success' : 'outline'}
      title={title ?? (filed
        ? `From the filed GSTR-9 pulled from the portal${formula ? ` (${formula})` : ''}; it cannot be typed.`
        : `The working's GSTR-9${formula ? ` (${formula})` : ''} until the filed GSTR-9 is pulled from the portal; it cannot be typed.`)}
      className={cn('gap-1 whitespace-nowrap text-[10px] font-normal', !filed && 'text-muted-foreground')}
    >
      <Lock className="h-2.5 w-2.5" aria-hidden="true" />
      {filed ? 'Filed GSTR-9' : 'Not pulled'}
    </Badge>
  </span>
);

const StatusCell: React.FC<{ line: FormLine; readOnly: boolean; locked: boolean; onReset: () => void }> = ({ line, readOnly, locked, onReset }) => {
  if (line.diffKey) {
    return (
      <CellIsland>
        <JustifyControl lineKey={line.diffKey} />
      </CellIsland>
    );
  }
  if (line.mode === 'override') {
    if (!line.stored) {
      if (line.tieKey) {
        // A cell to confirm from the filed return: its badge (and pop-over) until typed.
        return (
          <CellIsland>
            <TieStatus tieKey={line.tieKey} full />
          </CellIsland>
        );
      }
      return (
        <Badge variant="outline" title={[line.sourceTitle, locked ? LOCKED_TITLE.filled : ''].filter(Boolean).join(' — ') || undefined} className="gap-1 whitespace-nowrap text-[10px] font-normal text-muted-foreground">
          {locked && <Lock className="h-2.5 w-2.5" aria-label="Locked" />}
          {line.source ?? 'Computed'}
        </Badge>
      );
    }
    return (
      <CellIsland>
        {line.tieKey && <TieStatus tieKey={line.tieKey} />}
        <Badge variant="secondary" title={[line.sourceTitle ? `Typed over: ${line.sourceTitle}` : '', locked ? 'Typed by a Firm Admin — locked.' : ''].filter(Boolean).join(' ') || undefined} className="gap-1 text-[10px] font-normal">
          {locked && <Lock className="h-2.5 w-2.5" aria-label="Locked" />}
          Typed
        </Badge>
        {!readOnly && !locked && (
          <button
            type="button"
            onClick={onReset}
            aria-label={`Use computed value for ${line.code}`}
            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <RotateCcw className="h-3 w-3" /> Use computed
          </button>
        )}
      </CellIsland>
    );
  }
  if (line.g9) {
    return (
      <CellIsland>
        <G9SourceBadge filed={line.g9 === 'filed'} tieKey={line.tieKey ?? ''} title={line.sourceTitle} />
      </CellIsland>
    );
  }
  if (line.source) {
    return (
      <span className="text-[10px] text-muted-foreground" title={line.sourceTitle}>
        {line.source}
      </span>
    );
  }
  return null;
};

/**
 * A fixed-row GSTR-9C table on the shared SheetGrid: row letter, particulars,
 * the figure columns in the offline utility's order, and a status column
 * (computed source / typed + reset / difference status). Italic figures are
 * computed; only a Firm Admin can type over one (sourceLock.ts), and Delete
 * restores it. Typed "=a+b" expressions are remembered in the 9C doc's `f`
 * and shown again on edit.
 */
export const FormGrid: React.FC<{
  label: string;
  lines: FormLine[];
  heads: FormHead[];
  headLabels?: Partial<Record<FormHead, string>>;
  footer?: GridFooterRow[];
  labelWidth?: number;
  /** Scroll inside the grid beyond this height (any CSS length). */
  maxHeight?: string;
  /** Keep the last line (the result, e.g. 5R) pinned at the bottom of the scroll box. */
  pinLast?: boolean;
}> = ({ label, lines, heads, headLabels, footer, labelWidth = 360, maxHeight, pinLast }) => {
  const { update, readOnly, canEditSource, workings, docs } = useWorkspace();
  const tol = workings.tolerance;
  const showStatus = lines.some((l) => l.mode === 'override' || !!l.diffKey || !!l.source);

  const formulas: Formulas = useMemo(() => docs.gstr9c.f || {}, [docs.gstr9c.f]);
  /** A cell's remembered expression — only while the row holds a typed figure. */
  const formulaOf = useCallback(
    (l: FormLine, h: FormHead): string | undefined => {
      const p = fPath(l, h);
      if (!p || l.mode === 'computed' || (l.mode === 'override' && !l.stored)) return undefined;
      return formulas[p] || undefined;
    },
    [formulas],
  );

  const write = useCallback(
    (changed: Array<{ line: FormLine; v: Figures | null }>) => {
      const ws = changed.filter((c) => c.line.write);
      if (!ws.length) return;
      update('gstr9c', (d) => {
        let acc: Gstr9cDoc = d;
        const f: Formulas = { ...(d.f || {}) };
        let fTouched = false;
        const drop = (p: string) => { if (p in f) { delete f[p]; fTouched = true; } };
        ws.forEach(({ line, v }) => {
          acc = line.write!(acc, v);
          if (line.mode === 'override' && v === null) {
            // Back to the computation: nothing typed remains, so neither do its expressions.
            fPaths(line).forEach(drop);
            return;
          }
          Object.entries(line.fEdits || {}).forEach(([p, expr]) => {
            if (expr) { f[p] = expr; fTouched = true; } else drop(p);
          });
        });
        return fTouched ? { ...acc, f } : acc;
      });
    },
    [update],
  );

  const columns = useMemo<GridColumn<FormLine>[]>(() => {
    const cols: GridColumn<FormLine>[] = [
      {
        key: 'label',
        header: 'Particulars',
        type: 'display',
        width: labelWidth,
        sticky: true,
        align: 'left',
        value: (l) => `${l.code} ${l.label}`,
        render: (l) => (
          <span className={cn('flex gap-2 whitespace-normal py-1 leading-snug', l.emphasis && 'font-semibold')}>
            <span className={cn('w-9 shrink-0 font-medium', l.emphasis ? 'text-foreground' : 'text-muted-foreground')}>{l.code}</span>
            <span className="min-w-0">
              {l.label}
              {l.hint && <span className="ml-1 font-normal text-muted-foreground">{l.hint}</span>}
            </span>
          </span>
        ),
      },
    ];
    heads.forEach((h) => {
      cols.push({
        key: h,
        header: headLabels?.[h] ?? FORM_HEAD_LABEL[h],
        type: 'money',
        width: 118,
        value: (l) => lineValue(l, h),
        // A typed-over (override) figure is filled in from GSTR-9, the audit report or the books: the Firm Admin's (sourceLock.ts).
        // SGST (a column, or a State/UT row that follows the Central row) is locked: CGST carries it.
        editable: (l) => h !== 's' && !l.follows && l.mode !== 'computed' && !(l.mode === 'override' && !canEditSource) && l.heads.includes(h) && !!l.write,
        onEdit: (l, e) => {
          const p = fPath(l, h);
          const sp = h === 'c' && l.heads.includes('s') ? fPath(l, 's') : undefined;
          const fEdits = { ...(l.fEdits || {}), ...(p ? { [p]: e.formula ?? null } : {}), ...(sp ? { [sp]: null } : {}) };
          return { ...l, stored: enterLine(l, h, e.num), fEdits: p || sp ? fEdits : l.fEdits };
        },
        formula: (l) => formulaOf(l, h),
        tone: (l) => {
          const v = lineValue(l, h);
          if (v === null) return undefined;
          if (l.warn?.(h, v)) return 'warn';
          if (l.emphasis === 'diff') return diffTone(v, tol);
          return undefined;
        },
        title: (l) => {
          if (!l.heads.includes(h)) return undefined;
          const v = lineValue(l, h);
          const w = v === null ? null : l.warn?.(h, v);
          if (w) return w;
          if (h === 's' || l.follows) return SGST_LOCKED_TITLE;
          if (l.mode === 'override' && !canEditSource) return `${l.stored ? 'Typed over by a Firm Admin' : `Computed${l.sourceTitle ? ` — ${l.sourceTitle}` : ''}`}. ${LOCKED_TITLE.filled}`;
          if (l.mode === 'override' && !l.stored) return `Computed${l.sourceTitle ? ` — ${l.sourceTitle}` : ''}. Type to override (Firm Admin); Delete restores it.`;
          if (l.mode === 'override') return 'Typed over the computed figure. Delete restores the computed figure for this cell.';
          return undefined;
        },
        render: (l) => {
          if (!l.heads.includes(h)) return <span className="text-muted-foreground/60">—</span>;
          const v = lineValue(l, h);
          const to = lineLink(l, h);
          if (l.mode === 'override' && !l.stored) return <FigLink to={to}><span className="italic text-muted-foreground">{fmtMoney(v)}</span></FigLink>;
          const expr = formulaOf(l, h);
          return (
            <span className={cn('inline-flex items-center gap-1', l.emphasis && 'font-semibold')} title={expr}>
              {expr && <span className="text-[9px] font-semibold text-info" aria-label="entered as a formula">fx</span>}
              <FigLink to={to}>{fmtMoney(v)}</FigLink>
            </span>
          );
        },
      });
    });
    if (showStatus) cols.push({
      key: 'status',
      header: 'Source / status',
      type: 'display',
      width: 168,
      align: 'left',
      value: () => null,
      render: (l) => <StatusCell line={l} readOnly={!!readOnly} locked={!canEditSource} onReset={() => write([{ line: l, v: null }])} />,
    });
    return cols;
  }, [heads, headLabels, labelWidth, tol, readOnly, canEditSource, write, showStatus, formulaOf]);

  const onRowsChange = useCallback(
    (next: FormLine[]) => {
      const changed: Array<{ line: FormLine; v: Figures | null }> = [];
      next.forEach((l, i) => {
        if (l === lines[i]) return;
        // Clearing a cell that already follows the computation changes nothing — don't save.
        if (l.mode === 'override' && !l.stored && !lines[i]?.stored) return;
        changed.push({ line: l, v: l.stored ?? null });
        // A State/UT row that follows this row takes the same figure.
        lines
          .filter((f) => f.follows === l.id)
          .forEach((f) => changed.push({ line: { ...f, fEdits: Object.fromEntries(fPaths(f).map((p) => [p, null])) }, v: l.stored ?? null }));
      });
      write(changed);
    },
    [lines, write],
  );

  return (
    <SheetGrid<FormLine>
      label={label}
      rows={lines}
      columns={columns}
      getRowId={(l) => l.id}
      onRowsChange={onRowsChange}
      readOnly={readOnly}
      footer={footer}
      maxHeight={maxHeight}
      className={pinLast && maxHeight ? PIN_LAST_ROW : undefined}
    />
  );
};

export default FormGrid;
