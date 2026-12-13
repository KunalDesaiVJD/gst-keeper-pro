// The firm's logo on screen (white-label Phase 1). Reads firm_profile through
// useFirmBrand; a firm with no logo shows its name in the logo's place.
import { cn } from '@/lib/utils';
import { useFirmBrand } from '@/lib/firmBrandLoad';

interface Props {
  /** 'full' = the wide logo; 'icon' = the square mark (falls back to initials). */
  variant?: 'full' | 'icon';
  className?: string;
  /** Classes for the text shown when there is no logo. */
  textClassName?: string;
}

export function FirmLogo({ variant = 'full', className, textClassName }: Props) {
  const b = useFirmBrand();
  if (variant === 'icon') {
    if (b.icon) return <img src={b.icon} alt={b.shortName} className={cn('object-contain', className)} />;
    const initials = b.shortName.replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
    return (
      <span className={cn('inline-flex items-center justify-center rounded-md bg-primary font-semibold text-primary-foreground', className, textClassName)} aria-label={b.shortName}>
        {initials || 'GK'}
      </span>
    );
  }
  if (b.logo) return <img src={b.logo} alt={b.name} className={cn('object-contain', className)} />;
  return <span className={cn('font-semibold tracking-tight text-foreground', textClassName)}>{b.name}</span>;
}

export default FirmLogo;
