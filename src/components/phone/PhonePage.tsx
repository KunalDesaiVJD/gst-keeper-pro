import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * A phone screen's frame. Top-level screens (tabs, More) take a large title;
 * a drill-down takes `back` and gets the compact centred bar with a back
 * chevron left and at most one action right (`action`). Everything else goes
 * in the screen's "..." action sheet.
 */
export interface PhonePageProps {
  title: string;
  /** A drill-down: compact bar with a back button (a path, or true for history back). */
  back?: string | true;
  /** One icon button on the right of the bar (e.g. the "..." that opens an ActionSheet). */
  action?: React.ReactNode;
  /** A line under the large title (date, client and period). */
  subtitle?: React.ReactNode;
  /** A sticky bottom ActionBar; the page leaves room for it. */
  actionBar?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

export const PhonePage: React.FC<PhonePageProps> = ({ title, back, action, subtitle, actionBar, children, className }) => {
  const navigate = useNavigate();
  const goBack = () => (back === true ? navigate(-1) : back ? navigate(back) : undefined);
  return (
    <div className={cn('flex min-h-full flex-col', className)}>
      {back ? (
        <header className="sticky top-0 z-20 -mx-4 flex h-11 items-center gap-2 border-b border-border bg-card/95 px-1 backdrop-blur">
          <button type="button" onClick={goBack} aria-label="Back" className="flex h-11 w-11 items-center justify-center rounded-full text-primary">
            <ChevronLeft className="h-6 w-6" aria-hidden />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-center text-[17px] font-semibold leading-[22px]">{title}</h1>
          <div className="flex h-11 w-11 items-center justify-center">{action}</div>
        </header>
      ) : (
        <header className="flex flex-col gap-1 pb-3 pt-1.5">
          <div className="flex min-h-9 items-center gap-2">
            <h1 className="min-w-0 flex-1 truncate font-heading text-[30px] font-semibold leading-9 tracking-tight">{title}</h1>
            {action}
          </div>
          {subtitle ? <p className="text-[13px] text-muted-foreground">{subtitle}</p> : null}
        </header>
      )}
      <div className={cn('flex flex-1 flex-col gap-3', back && 'pt-3', actionBar && 'pb-24')}>{children}</div>
      {actionBar}
    </div>
  );
};
