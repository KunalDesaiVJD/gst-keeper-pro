// Settings > Firm profile (white-label Phase 1, 14 Dec 2026): the firm's name,
// FRN, address, partner, e-mail domains and logo, printed on every working
// paper, export and e-mail. Saved only through firm_profile_save (Firm Admin,
// session token); every save is logged (firm_profile_history).
import React, { useEffect, useMemo, useState } from 'react';
import { Check, Loader2, Upload, Trash2, History } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SectionCard } from '@/components/gstr9/ui';
import { getSessionToken } from '@/lib/authSession';
import { brandFromRow, setFirmBrand } from '@/lib/firmBrand';
import { FIRM_PROFILE_COLUMNS } from '@/lib/firmBrandLoad';

type Row = Record<string, unknown>;

type FieldGroup = 'identity' | 'contact' | 'signing' | 'product';

const TEXT_FIELDS: { key: string; label: string; required?: boolean; hint?: string; wide?: boolean; group: FieldGroup }[] = [
  { key: 'name', label: 'Firm name', required: true, hint: 'As printed on working papers, e.g. "ABC & Co. LLP".', group: 'identity' },
  { key: 'short_name', label: 'Short name', hint: 'Used in e-mail signatures, e.g. "ABC & Co." (GST Team).', group: 'identity' },
  { key: 'designation', label: 'Designation', required: true, group: 'identity' },
  { key: 'frn', label: 'Firm registration no. (FRN)', required: true, group: 'identity' },
  { key: 'address', label: 'Address', required: true, wide: true, group: 'contact' },
  { key: 'city', label: 'City', required: true, group: 'contact' },
  { key: 'email', label: 'Firm e-mail', required: true, hint: 'Shown on e-mails and exports.', group: 'contact' },
  { key: 'phone', label: 'Phone', group: 'contact' },
  { key: 'website', label: 'Website', group: 'contact' },
  { key: 'partner_name', label: 'Signing partner', required: true, group: 'signing' },
  { key: 'partner_membership_no', label: 'Membership no.', required: true, group: 'signing' },
  { key: 'grievance_name', label: 'Grievance officer', group: 'signing' },
  { key: 'grievance_email', label: 'Grievance officer e-mail', group: 'signing' },
  { key: 'product_name', label: 'Product name on screens', required: true, hint: 'Shown on the login page and browser tab.', group: 'product' },
];

const GROUPS: { key: FieldGroup; label: string }[] = [
  { key: 'identity', label: 'Identity' },
  { key: 'contact', label: 'Address and contact' },
  { key: 'signing', label: 'Signing and grievance' },
  { key: 'product', label: 'Product and domains' },
];

/** The small "Edited" mark beside a changed field's label. */
const EditedMark: React.FC = () => (
  <span className="ml-1.5 rounded bg-warning/20 px-1.5 py-px text-[10px] font-semibold text-foreground">Edited</span>
);

const MAX_LOGO_BYTES = 500 * 1024;
const MAX_ICON_BYTES = 140 * 1024;

/** Reads an image file into a data URL with its pixel size. */
const readImage = (file: File): Promise<{ data: string; width: number; height: number }> =>
  new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg)$/.test(file.type)) return reject(new Error('Use a PNG or JPEG image.'));
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('Could not read the file.'));
    fr.onload = () => {
      const data = String(fr.result);
      const img = new Image();
      img.onload = () => resolve({ data, width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error('That file is not an image we can read.'));
      img.src = data;
    };
    fr.readAsDataURL(file);
  });

const FirmProfileSettings: React.FC = () => {
  const [loaded, setLoaded] = useState<Row | null>(null);
  const [form, setForm] = useState<Row>({});
  const [domains, setDomains] = useState('');
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<{ at: string; user_name: string | null; changed: string[] }[] | null>(null);

  const load = async () => {
    const { data, error } = await supabase.from('firm_profile' as never).select(FIRM_PROFILE_COLUMNS).maybeSingle();
    if (error) {
      toast.error(`Could not read the firm profile: ${error.message}`);
      return;
    }
    const row = (data ?? {}) as Row;
    setLoaded(row);
    setForm(row);
    setDomains(((row.email_domains as string[] | null) ?? []).join(', '));
  };
  useEffect(() => { void load(); }, []);

  const patch = useMemo(() => {
    if (!loaded) return {};
    const p: Row = {};
    for (const f of TEXT_FIELDS) {
      const now = String(form[f.key] ?? '').trim();
      if (now !== String(loaded[f.key] ?? '').trim()) p[f.key] = now;
    }
    for (const k of ['logo_data', 'logo_width', 'logo_height', 'icon_data']) {
      if ((form[k] ?? null) !== (loaded[k] ?? null)) p[k] = form[k] ?? null;
    }
    const d = domains.split(/[\s,;]+/).map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
    if (d.join(',') !== ((loaded.email_domains as string[] | null) ?? []).join(',')) p.email_domains = d;
    return p;
  }, [form, loaded, domains]);
  const dirty = Object.keys(patch).length > 0;
  // The logo's three columns count as one change.
  const changedCount = Object.keys(patch).filter((k) => k !== 'logo_width' && k !== 'logo_height').length;

  const pickLogo = async (file: File | undefined, kind: 'logo' | 'icon') => {
    if (!file) return;
    const max = kind === 'logo' ? MAX_LOGO_BYTES : MAX_ICON_BYTES;
    if (file.size > max) {
      toast.error(`Keep the ${kind} under ${Math.round(max / 1024)} KB.`);
      return;
    }
    try {
      const img = await readImage(file);
      if (kind === 'logo') setForm((f) => ({ ...f, logo_data: img.data, logo_width: img.width, logo_height: img.height }));
      else setForm((f) => ({ ...f, icon_data: img.data }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const { error } = await supabase.rpc('firm_profile_save' as never, { p_token: getSessionToken(), p_patch: patch } as never);
      if (error) throw new Error(error.message);
      toast.success('Firm profile saved. Every new paper, export and e-mail uses it.');
      const { data } = await supabase.from('firm_profile' as never).select(FIRM_PROFILE_COLUMNS).maybeSingle();
      if (data) setFirmBrand(brandFromRow(data));
      await load();
      setHistory(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const showHistory = async () => {
    const { data, error } = await supabase.rpc('firm_profile_history' as never, { p_token: getSessionToken(), p_limit: 20 } as never);
    if (error) toast.error(error.message);
    else setHistory((data ?? []) as never);
  };

  if (!loaded) {
    return <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Reading the firm profile…</div>;
  }

  const logo = form.logo_data as string | null;
  const icon = form.icon_data as string | null;

  return (
    <div className="space-y-3">
      <SectionCard
        title="Logo"
        description="Shown on the sidebar, the login page and every PDF working paper. PNG or JPEG; a wide logo on a white or clear background prints best."
      >
        <div className="grid gap-4 md:grid-cols-[2fr_1fr]">
          <div className="space-y-2">
            <Label>Logo (wide){'logo_data' in patch && <EditedMark />}</Label>
            <div className="flex h-28 items-center justify-center rounded-lg border border-dashed bg-white p-3">
              {logo ? <img src={logo} alt="Firm logo" className="max-h-full max-w-full object-contain" /> : <span className="text-sm text-muted-foreground">No logo: the firm name is printed instead</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <label className="cursor-pointer"><Upload className="mr-1 h-4 w-4" /> {logo ? 'Replace' : 'Upload'}<input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => void pickLogo(e.target.files?.[0], 'logo')} /></label>
              </Button>
              {logo && (
                <Button variant="ghost" size="sm" onClick={() => setForm((f) => ({ ...f, logo_data: null, logo_width: null, logo_height: null }))}>
                  <Trash2 className="mr-1 h-4 w-4" /> Remove
                </Button>
              )}
              {logo && <span className="ml-auto text-xs text-muted-foreground">{String(form.logo_width)} × {String(form.logo_height)} px</span>}
            </div>
          </div>
          <div className="space-y-2">
            <Label>Icon (square){'icon_data' in patch && <EditedMark />}</Label>
            <div className="flex h-28 items-center justify-center rounded-lg border border-dashed bg-white p-3">
              {icon ? <img src={icon} alt="Firm icon" className="h-16 w-16 object-contain" /> : <span className="text-sm text-muted-foreground">No icon: the firm's initials are shown</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <label className="cursor-pointer"><Upload className="mr-1 h-4 w-4" /> {icon ? 'Replace' : 'Upload'}<input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => void pickLogo(e.target.files?.[0], 'icon')} /></label>
              </Button>
              {icon && (
                <Button variant="ghost" size="sm" onClick={() => setForm((f) => ({ ...f, icon_data: null }))}>
                  <Trash2 className="mr-1 h-4 w-4" /> Remove
                </Button>
              )}
              <span className="text-xs text-muted-foreground">Collapsed sidebar and browser tab</span>
            </div>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="Firm details"
        description="Printed on every working paper, report export and client e-mail."
        actions={(
          <Button variant="ghost" size="sm" onClick={() => void showHistory()}>
            <History className="mr-1 h-4 w-4" /> Change history
          </Button>
        )}
      >
        <div className="space-y-4">
          {GROUPS.map((g) => (
            <fieldset key={g.key} className="space-y-2">
              <legend className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</legend>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {TEXT_FIELDS.filter((f) => f.group === g.key).map((f) => (
                  <div key={f.key} className={f.wide ? 'space-y-1 sm:col-span-2 lg:col-span-4' : 'space-y-1'}>
                    <Label htmlFor={`fp-${f.key}`}>{f.label}{f.required ? ' *' : ''}{f.key in patch && <EditedMark />}</Label>
                    <Input id={`fp-${f.key}`} value={String(form[f.key] ?? '')} onChange={(e) => setForm((x) => ({ ...x, [f.key]: e.target.value }))} />
                    {f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>}
                  </div>
                ))}
                {g.key === 'product' && (
                  <div className="space-y-1 sm:col-span-2 lg:col-span-3">
                    <Label htmlFor="fp-domains">The firm's e-mail domains{'email_domains' in patch && <EditedMark />}</Label>
                    <Input id="fp-domains" value={domains} placeholder="abcandco.com" onChange={(e) => setDomains(e.target.value)} />
                    <p className="text-xs text-muted-foreground">Staff addresses on these domains may be copied on client confirmations but can never answer them. Separate several with commas. Left empty, the firm e-mail's domain is used.</p>
                  </div>
                )}
              </div>
            </fieldset>
          ))}
        </div>
      </SectionCard>

      {/* Save bar: stays at the foot of the screen while the profile scrolls. */}
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-card/95 px-4 py-2.5 shadow-md backdrop-blur">
        <span className="mr-auto text-xs text-muted-foreground">
          {dirty
            ? <span className="font-medium text-foreground">{changedCount} unsaved change{changedCount === 1 ? '' : 's'}</span>
            : 'No unsaved changes'}
          {loaded.updated_by ? <> · Last saved by {String(loaded.updated_by)}</> : null}
        </span>
        <Button variant="outline" disabled={!dirty || saving} onClick={() => { setForm(loaded); setDomains(((loaded.email_domains as string[] | null) ?? []).join(', ')); }}>
          Discard changes
        </Button>
        <Button onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />} Save firm profile
        </Button>
      </div>

      {history && (
        <SectionCard title="Change history" description="The last 20 saves of the firm profile.">
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No saves yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-muted-foreground"><th className="py-1">When</th><th>Who</th><th>Changed</th></tr></thead>
              <tbody>
                {history.map((h, i) => (
                  <tr key={i} className="border-t">
                    <td className="py-1">{new Date(h.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
                    <td>{h.user_name ?? '—'}</td>
                    <td>{h.changed.map((c) => c.replace(/_/g, ' ')).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SectionCard>
      )}
    </div>
  );
};

export default FirmProfileSettings;
