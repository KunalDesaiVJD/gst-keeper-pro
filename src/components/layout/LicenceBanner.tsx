// The licence's state across the top of every staff page (white-label Phase 4).
// Nothing shows on the seller's own database (no licence) or while it is active,
// except to the Firm Admin in its last 30 days.
import React, { useEffect } from 'react';
import { AlertTriangle, Lock } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { licenceNotice, loadLicence, useLicence } from '@/lib/licence';
import { cn } from '@/lib/utils';

export const LicenceBanner: React.FC = () => {
  const { can } = useAuth();
  const licence = useLicence();
  useEffect(() => {
    void loadLicence();
    const t = window.setInterval(() => { void loadLicence(); }, 10 * 60_000);
    return () => window.clearInterval(t);
  }, []);
  // The renewal warning goes to whoever holds the firm-settings duty (Roles & Responsibilities).
  const notice = licenceNotice(licence, can('manage_firm_settings'));
  if (!notice) return null;
  const Icon = notice.tone === 'stop' ? Lock : AlertTriangle;
  return (
    <div
      role="status"
      className={cn(
        'mb-4 flex items-start gap-2 rounded-md border px-3 py-2 text-sm',
        notice.tone === 'stop' ? 'border-destructive/40 bg-destructive/5 text-destructive' : 'border-amber-300 bg-amber-50 text-amber-900',
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{notice.text}</span>
    </div>
  );
};

export default LicenceBanner;
