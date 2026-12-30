// The Annual Return home's "Pull filed status" asks first (as every Reports Hub
// Pull does since 30 Nov 2026): client by client what the portal last said
// about GSTR-9 and GSTR-9C, when it was read (IST), and what this pull will
// fetch, with the choice of only what is not yet filed or never pulled, every
// client again, or picked clients. Nothing is sent until Start pull.
import React from 'react';
import { AlertTriangle, CloudDownload, Info, Loader2, Lock } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { formatPulledAt } from '@/lib/pullStamp';
import { compareVersions } from '@/lib/extensionVersion';
import { ANNUAL_PDF_PULL_VERSION, ANNUAL_STATUS_PULL_VERSION, type FilingVerdict, type PortalFiling } from '@/lib/gstr9/filedStatus';
import { FilingStatusCell, filingTitle } from './FilingStatusCell';

export interface FilingPullRow {
  id: string;
  name: string;
  gstin: string | null;
  g9: PortalFiling | null;
  g9c: PortalFiling | null;
  v9: FilingVerdict;
  v9c: FilingVerdict;
  /** Files GSTR-9C (else only GSTR-9 is of interest). */
  files9c: boolean;
  /** Why the extension cannot log this client in (no saved credentials, a refused password); null = it can. */
  blocked: string | null;
  /** Its working is Reviewed & locked: only then is the filed PDF downloaded too. */
  locked?: boolean;
}

type Kind = 'missing' | 'all' | 'pick';

/** Needs a pull: not yet filed on the portal (either return it files), or never read. */
export const needsPull = (r: FilingPullRow): boolean =>
  r.g9?.state !== 'filed' || (r.files9c && r.g9c?.state !== 'filed');

export const FilingPullDialog: React.FC<{
  open: boolean;
  loading: boolean;
  financialYear: string;
  rows: FilingPullRow[];
  /** One client (a row's or a working's button): pulled whatever the portal last said, no choice to make. */
  single?: boolean;
  /** This client's filed PDF is downloaded too (extension 0.20.3 or later, working locked). */
  pdfCapable?: boolean;
  extReady: boolean;
  extVersion: string | null;
  onCancel: () => void;
  onConfirm: (clientIds: string[]) => void;
}> = ({ open, loading, financialYear, rows, single, pdfCapable, extReady, extVersion, onCancel, onConfirm }) => {
  const [kind, setKind] = React.useState<Kind>('missing');
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const can = rows.filter((r) => !r.blocked);
  React.useEffect(() => {
    if (!open) return;
    setKind(single ? 'all' : 'missing');
    setPicked(new Set(rows.filter((r) => !r.blocked && needsPull(r)).map((r) => r.id)));
  }, [open, rows, single]);

  const chosen = kind === 'all' ? can : kind === 'missing' ? can.filter(needsPull) : can.filter((r) => picked.has(r.id));
  const chosenIds = new Set(chosen.map((r) => r.id));
  const missingN = can.filter(needsPull).length;
  const blockedN = rows.length - can.length;
  const oldExt = !!extVersion && compareVersions(extVersion, ANNUAL_STATUS_PULL_VERSION) < 0;
  const why = !extReady
    ? 'No GST Keeper browser extension answered this page: install or enable it, reload this page and pull again.'
    : oldExt ? `Extension ${extVersion} cannot read the GSTR-9 / 9C filed status: update it to ${ANNUAL_STATUS_PULL_VERSION} or later.` : null;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col gap-3 overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <CloudDownload className="h-4 w-4 text-primary" />
            Pull GSTR-9 / 9C filed status from the GST portal
          </DialogTitle>
          <DialogDescription className="text-xs">
            {single && rows[0] ? <><span className="font-medium text-foreground">{rows[0].name}</span> · </> : null}
            FY <span className="font-medium text-foreground">{financialYear}</span>{single ? '' : <> · {rows.length} client{rows.length === 1 ? '' : 's'} that file</>}
            {blockedN ? <> · {blockedN} cannot be pulled (see the list)</> : null}
            <span className="mt-1 flex items-center gap-1 text-muted-foreground">
              <Lock className="h-3 w-3 shrink-0" aria-hidden />
              The filed status is read for every client. The filed PDF and figures wait until the working is reviewed and locked.
            </span>
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Reading what is already pulled…</div>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="sticky top-0 z-10 bg-muted/80 backdrop-blur">
                  <tr className="text-left">
                    {kind === 'pick' && <th className="w-8 px-2 py-1.5" />}
                    <th className="px-2 py-1.5 font-semibold">Client</th>
                    <th className="px-2 py-1.5 font-semibold">GSTR-9</th>
                    <th className="px-2 py-1.5 font-semibold">GSTR-9C</th>
                    <th className="px-2 py-1.5 font-semibold">Portal last read (IST)</th>
                    <th className="px-2 py-1.5 font-semibold">This pull</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const last = [r.g9?.pulledAt, r.g9c?.pulledAt].filter(Boolean).sort().pop() ?? null;
                    const on = chosenIds.has(r.id);
                    return (
                      <tr key={r.id} className={cn('border-t align-top', on && 'bg-primary/5', r.blocked && 'text-muted-foreground')}>
                        {kind === 'pick' && (
                          <td className="px-2 py-1.5">
                            {!r.blocked && (
                              <Checkbox
                                checked={picked.has(r.id)}
                                aria-label={`Pull ${r.name}`}
                                onCheckedChange={(v) => setPicked((cur) => { const n = new Set(cur); if (v) n.add(r.id); else n.delete(r.id); return n; })}
                              />
                            )}
                          </td>
                        )}
                        <td className="px-2 py-1.5">
                          <div className="font-medium">{r.name}</div>
                          <div className="font-mono text-[10px] text-muted-foreground">{r.gstin}</div>
                        </td>
                        <td className="px-2 py-1.5" title={filingTitle(r.v9, r.g9)}><FilingStatusCell v={r.v9} f={r.g9} /></td>
                        <td className="px-2 py-1.5" title={filingTitle(r.v9c, r.g9c)}><FilingStatusCell v={r.v9c} f={r.g9c} /></td>
                        <td className="whitespace-nowrap px-2 py-1.5 tabular-nums text-muted-foreground">{last ? formatPulledAt(last) : 'Never'}</td>
                        <td className="px-2 py-1.5 text-[11px]">
                          {r.blocked ? <span className="text-destructive">{r.blocked}</span>
                            : on ? <span className="font-medium text-primary">GSTR-9{r.files9c ? ' + 9C' : ''}{single && pdfCapable ? ' status + PDF' : ''}</span>
                              : <span className="text-muted-foreground">Kept as is</span>}
                        </td>
                      </tr>
                    );
                  })}
                  {!rows.length && (
                    <tr><td colSpan={6} className="px-2 py-6 text-center text-muted-foreground">No client in this view files GSTR-9 for FY {financialYear}.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            {!single && <RadioGroup value={kind} onValueChange={(v) => setKind(v as Kind)} className="grid gap-1.5 sm:grid-cols-3">
              <Label className={cn('flex cursor-pointer items-start gap-2 rounded-md border p-2 text-xs', kind === 'missing' && 'border-primary bg-primary/5')}>
                <RadioGroupItem value="missing" className="mt-0.5" />
                <span>
                  <span className="block font-semibold">Fetch only what is not filed yet</span>
                  <span className="text-muted-foreground">{missingN ? `${missingN} client${missingN === 1 ? '' : 's'} not filed on the portal or never pulled.` : 'Every client is already filed on the portal.'}</span>
                </span>
              </Label>
              <Label className={cn('flex cursor-pointer items-start gap-2 rounded-md border p-2 text-xs', kind === 'all' && 'border-primary bg-primary/5')}>
                <RadioGroupItem value="all" className="mt-0.5" />
                <span>
                  <span className="block font-semibold">Re-pull all {can.length} client{can.length === 1 ? '' : 's'}</span>
                  <span className="text-muted-foreground">Filed ones included.</span>
                </span>
              </Label>
              <Label className={cn('flex cursor-pointer items-start gap-2 rounded-md border p-2 text-xs', kind === 'pick' && 'border-primary bg-primary/5')}>
                <RadioGroupItem value="pick" className="mt-0.5" />
                <span>
                  <span className="block font-semibold">Pick clients</span>
                  <span className="text-muted-foreground">{kind === 'pick' ? `${chosen.length} picked: tick them in the list.` : 'Tick the clients to pull in the list.'}</span>
                </span>
              </Label>
            </RadioGroup>}

            <div className="space-y-1 rounded-md border bg-muted/30 p-2 text-xs">
              <div className="font-semibold">
                {!chosen.length ? 'Nothing to fetch with this choice.'
                  : single && pdfCapable ? 'This pull logs this client in, reads its GSTR-9 and GSTR-9C status, ARN and date of filing, and downloads each filed return\'s PDF (kept only when it shows the ARN).'
                    : `This pull logs in ${chosen.length} client${chosen.length === 1 ? '' : 's'} one after another and reads each one's GSTR-9 and GSTR-9C status, ARN and date of filing.`}
              </div>
              {single && rows[0]?.locked && !pdfCapable && extReady && !why && (
                <p className="flex gap-1.5 text-muted-foreground"><Info className="mt-0.5 h-3 w-3 shrink-0" />The filed PDF is downloaded from extension {ANNUAL_PDF_PULL_VERSION}; this one ({extVersion ?? 'unknown'}) reads the status only.</p>
              )}
              {!single && <p className="flex gap-1.5 text-muted-foreground"><Info className="mt-0.5 h-3 w-3 shrink-0" />For a client&apos;s filed GSTR-9 / 9C PDF, use the Pull button on its row.</p>}
              <p className="flex gap-1.5 text-muted-foreground"><Info className="mt-0.5 h-3 w-3 shrink-0" />Type each client&apos;s CAPTCHA at its login. The portal is only read: nothing is saved, submitted or filed there. Times are Indian Standard Time.</p>
              {why && <p className="flex gap-1.5 text-destructive"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{why}</p>}
            </div>
          </>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={onCancel}>Cancel</Button>
          <Button size="sm" disabled={loading || !chosen.length || !!why} onClick={() => onConfirm(chosen.map((r) => r.id))}>
            <CloudDownload className="mr-1.5 h-3.5 w-3.5" />
            Start pull{chosen.length ? ` (${chosen.length})` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
