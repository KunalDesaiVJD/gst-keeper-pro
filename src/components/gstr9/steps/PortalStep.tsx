import React, { useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ShieldCheck, ShieldOff } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { FY_MONTHS } from '@/lib/gstr9/types';
import { fmtWhen } from '@/lib/gstr9/portalImport';
import { Note, OpenDifferences } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { Gstr9Section } from '../portal/Gstr9Section';
import { AnnualPullButton } from '../portal/AnnualPullDialog';
import { useAnnualPull } from '../portal/annualPullContext';
import { Gstr3bSection } from '../portal/Gstr3bSection';
import { PortalBridgeSection } from '../portal/PortalBridgeSection';
import { needsDecision } from '@/lib/gstr9/lastYear';
import { useLastYear } from '../lastyear/lastYearContext';
import { LastYearSection } from '../lastyear/LastYearSection';
import { BooksSection } from '../books/BooksSection';
import { PrepareSection } from '../books/PrepareSection';
import { PapersSection } from '../papers/PapersSection';
import { StepTab, StepTabsList } from '../reco/StepTabs';

const SOURCE_TEXT: Record<string, string> = {
  extension: 'From the portal',
  upload: 'Uploaded',
  as_filed_3b: 'As-filed 3B',
  manual: 'Typed',
};

/** URL parameter that remembers the open section (the page keeps ?client= and ?step= alongside). */
const TAB_PARAM = 'portaltab';
const TABS = ['gstr9', 'gstr3b', 'lastyear', 'bridge', 'books', 'papers', 'prepare'] as const;
type TabKey = (typeof TABS)[number];

/**
 * Step 1 — Portal data. Where every portal figure the workings compare
 * against comes from: the GSTR-9 system-computed JSON (annual) and the
 * as-filed GSTR-3B (monthly), pulled by the extension, uploaded, or typed.
 * The app's own GSTR-1 / GSTR-3B are never read (docs/GSTR9_9C_WORKINGS.md §5); the bridge tab
 * reads the portal's filed GSTR-1 / GSTR-1A for hints only (§18).
 */
const PortalStep: React.FC = () => {
  const { docs, isStaff } = useWorkspace();
  const pull = useAnnualPull();
  const portal = docs.portal;
  const lastYear = useLastYear();
  const toDecide = lastYear ? lastYear.items.filter((i) => needsDecision(i)).length : 0;
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get(TAB_PARAM);
  const tab: TabKey = TABS.some((t) => t === fromUrl) ? (fromUrl as TabKey) : 'gstr9';
  const booksOpened = useRef(false);
  if (tab === 'books') booksOpened.current = true;
  const papersOpened = useRef(false);
  if (tab === 'papers') papersOpened.current = true;
  const prepareOpened = useRef(false);
  if (tab === 'prepare') prepareOpened.current = true;
  const setTab = (v: string) => {
    const next = new URLSearchParams(params);
    next.set(TAB_PARAM, v);
    setParams(next, { replace: true });
  };

  const g9Source = portal.gstr9Meta?.source ?? null;
  const fromPortal = FY_MONTHS.filter((m) => portal.monthMeta[m]?.source === 'as_filed_3b').length;
  const typedMonths = FY_MONTHS.filter((m) => portal.monthMeta[m]?.source === 'manual').length;
  const typed = Object.keys(portal.manual || {}).length;

  const g9Fetched = g9Source === 'extension' || g9Source === 'upload';
  const g9Title = portal.gstr9Meta?.fetchedAt ? fmtWhen(portal.gstr9Meta.fetchedAt) : 'Tables 4, 6A, 6G, 8A, 9';
  const pill = 'h-4 rounded-full px-1.5 text-[10px] font-normal leading-none';

  return (
    <div className="space-y-3">
      <OpenDifferences step="portal" />

      {/*
        Both sections stay mounted (forceMount) and the inactive one is only hidden: each keeps its own
        import preview, which must survive switching tabs.
      */}
      <Tabs value={tab} onValueChange={setTab} className="space-y-2">
        <StepTabsList
          label="Portal data"
          value={tab}
          actions={
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              <span title="Kept on every re-import unless ticked in the preview">
                <span className="font-medium text-foreground tabular-nums">{typed}</span> figure{typed === 1 ? '' : 's'} typed by hand
              </span>
              {pull?.ready ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-success/40 bg-success/5 px-2 py-0.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-success-strong" aria-hidden="true" />
                  <span className="font-medium text-foreground">Extension connected</span>
                  {pull.version ? `v${pull.version}` : 'ready to pull'}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5" title="The browser extension is needed for Pull; Upload and typing work without it">
                  <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="font-medium text-foreground">Extension not detected</span>— needed for Pull only
                </span>
              )}
              <AnnualPullButton className="h-8" title="One portal login for everything GSTR-9 / 9C needs: GSTR-9 with HSN, last year's filed returns, GSTR-3B, both ledgers, GSTR-2B, Table 8A, DRC-03, refunds, the statements and GSTR-1" />
            </div>
          }
        >
          <StepTab value="gstr9" title={g9Title}>
            GSTR-9 system computed
            <Badge variant={g9Fetched ? 'success' : g9Source ? 'secondary' : 'warning'} className={pill}>
              {g9Source ? SOURCE_TEXT[g9Source] ?? g9Source : 'Not fetched'}
            </Badge>
          </StepTab>
          <StepTab value="gstr3b" title={typedMonths ? `${typedMonths} more typed by hand` : 'Applied from the portal'}>
            As-filed GSTR-3B
            <Badge variant={fromPortal === 12 ? 'success' : fromPortal + typedMonths === 12 ? 'secondary' : 'warning'} className={pill}>
              {fromPortal}/12 from the portal{typedMonths ? ` · ${typedMonths} typed` : ''}
            </Badge>
          </StepTab>
          {lastYear && (
            <StepTab value="lastyear" title="What last year's filed GSTR-9 and GSTR-9C bring into this working">
              Last year
              {toDecide > 0 && <Badge variant="warning" className={pill}>{toDecide} to decide</Badge>}
            </StepTab>
          )}
          <StepTab value="bridge" title="Why the system-computed GSTR-9 differs from GSTR-1, GSTR-1A and 3B">
            GSTR-9 vs GSTR-1 / 3B
          </StepTab>
          {isStaff && <StepTab value="books" title="The client's ledgers, entries and narrations, read from Tally on this PC">Books (Tally)</StepTab>}
          {isStaff && <StepTab value="papers" title="The client's supporting files, and what was read of each">Papers</StepTab>}
          {isStaff && <StepTab value="prepare" title="Fill the blanks of this working from the Tally books, and answer what Tally does not settle">Prepare 9/9C</StepTab>}
        </StepTabsList>

        <TabsContent value="gstr9" forceMount className="data-[state=inactive]:hidden">
          <Gstr9Section />
        </TabsContent>
        <TabsContent value="gstr3b" forceMount className="data-[state=inactive]:hidden">
          <Gstr3bSection />
        </TabsContent>
        {lastYear && <TabsContent value="lastyear"><LastYearSection /></TabsContent>}
        <TabsContent value="bridge">
          <PortalBridgeSection />
        </TabsContent>
        {/* Stays mounted once opened: a read under way must survive switching tabs. */}
        {isStaff && (tab === 'books' || booksOpened.current) && (
          <TabsContent value="books" forceMount className="data-[state=inactive]:hidden">
            <BooksSection />
          </TabsContent>
        )}
        {isStaff && (tab === 'papers' || papersOpened.current) && (
          <TabsContent value="papers" forceMount className="data-[state=inactive]:hidden">
            <PapersSection />
          </TabsContent>
        )}
        {isStaff && (tab === 'prepare' || prepareOpened.current) && (
          <TabsContent value="prepare" forceMount className="data-[state=inactive]:hidden">
            <PrepareSection />
          </TabsContent>
        )}
      </Tabs>

      {/* The step heading already says it in short; the full rule sits under the figures. */}
      {tab !== 'books' && tab !== 'lastyear' && tab !== 'papers' && tab !== 'prepare' && <Note tone="info">
        <span className="font-semibold">Portal figures only.</span> Everything on these tabs comes from the GST portal — pulled by the browser extension from the client&apos;s own login, uploaded from the JSON saved on the portal, or typed from the portal screen. The app&apos;s own GSTR-1 and GSTR-3B are never used in the GSTR-9 / 9C workings, because they may differ from what was actually filed. The GSTR-9 vs GSTR-1 / 3B tab reads the portal&apos;s own filed GSTR-1 and GSTR-1A, pulled by the extension, to explain differences only; no figure of the working comes from it.
      </Note>}
    </div>
  );
};

export default PortalStep;
