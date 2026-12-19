import React from 'react';
import { cn } from '@/lib/utils';

export interface TableCardColumn<R> { key: string; header: string; cell: (r: R) => React.ReactNode; numeric?: boolean }

/**
 * A wide working grid on the phone, read-only: 3 or 4 key columns, scrolling
 * sideways with the first column frozen. Editing one record at a time goes to
 * its detail screen; bulk editing stays on the desktop.
 */
export function TableCard<R>({ title, columns, rows, rowKey, footer, className }: {
  title?: React.ReactNode; columns: TableCardColumn<R>[]; rows: R[]; rowKey: (r: R, i: number) => string; footer?: React.ReactNode; className?: string;
}) {
  return (
    <section className={cn('overflow-hidden rounded-2xl border border-border/60 bg-card shadow-sm', className)}>
      {title ? <h2 className="px-4 pb-1 pt-3 text-[15px] font-semibold">{title}</h2> : null}
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={c.key} scope="col" className={cn('h-9 whitespace-nowrap border-b border-border bg-muted px-3 text-xs font-medium text-muted-foreground',
                  c.numeric ? 'text-right' : 'text-left', i === 0 && 'sticky left-0 z-10 shadow-[inset_-1px_0_0_hsl(var(--border))]')}>{c.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={rowKey(r, ri)}>
                {columns.map((c, i) => (
                  <td key={c.key} className={cn('h-11 whitespace-nowrap border-b border-border/60 bg-card px-3',
                    c.numeric && 'text-right tabular-nums', i === 0 && 'sticky left-0 z-10 font-medium shadow-[inset_-1px_0_0_hsl(var(--border))]')}>{c.cell(r)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {footer ? <div className="px-4 py-2.5 text-xs text-muted-foreground">{footer}</div> : null}
    </section>
  );
}
