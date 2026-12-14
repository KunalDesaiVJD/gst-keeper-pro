// Minimum browser-extension version allowed to write portal data (Phase 0 of the
// notices roadmap). 0.4.0 is the first version that never marks saved notices
// missing after an empty or partly failed pull, checks the portal session's GSTIN
// before saving, and keeps portal passwords out of chrome.storage. Older copies
// are refused here; the database also turns their hard deletes into soft deletes.
// 0.16.0 (21 Oct 2026) is the minimum. It carries 0.15.0's filed-return pull
// (Filing Status is pulled only: older copies could store the GSTR-3B "System
// generated summary" or a GSTR-1A as the filed return, and the database now
// refuses their direct Filed writes, 20261021110000) and its own reco Pull,
// which saves through reco_record_pull (stamped with who asked; the database
// refuses an older copy's direct write), with the GSTR-3B push asking
// gstr3b_push_gate before it opens the portal (20261021120000): an older copy
// could push a GSTR-3B the gate would stop.
// 0.21.0 (6 Dec 2026) is the minimum: clients' portal passwords left
// clients.gst_password for a private table (20261206120000) and only 0.21.0
// reads them, with its paired device key; an older copy would log in with no
// password and record every client as a failed login.
// 0.21.6 (14 Dec 2026, trusted identity): every call carries the paired device
// key (x-gst-device); once the database refuses signed-out calls an older copy
// is refused outright.
export const MIN_EXTENSION_VERSION = '0.21.6';
// Phase 1: 0.5.0 writes through the database's single ingest door (sync_ingest),
// fills the run ledger, skips documents already stored and has the CAPTCHA
// watchdog. Phase 3: 0.6.0 also reads applications on the portal, the
// registration status and the GSTR-3A period, and is what the office agent runs.
// 0.7.0 runs the autopilot's scheduled syncs in the firm's own Chrome ("Run
// scheduled syncs in this Chrome"; its CAPTCHA extension fills the CAPTCHA).
// 0.7.1 also reads the documents of new or changed refunds in the notices sync
// and leaves every other pull exactly as 0.3.3 ran it. 0.8.0 links each notice's
// own PDF, reply date, officer and DIN from its case folder. 0.8.1 offers a
// password the portal refused only once: a bulk or scheduled sync logs that
// client and moves on, and skips it until the password is changed.
// 0.8.2 also leaves the portal's change-password page at once and skips every
// client with a password issue recorded in GST Keeper (Notices · Settings).
// 0.8.3 records a CAPTCHA the portal kept rejecting as a CAPTCHA failure
// (captcha_failed, retried), never as a password issue.
// 0.8.4 pushes a NIL GSTR-1 and pulls e-invoices (its IRN attach on a push is
// dropped in 0.8.7);
// 0.8.5 records a NIL push in Filing Status itself, even if the page was closed.
// 0.8.6 records every GSTR-3B push in Push History itself (filled, partial or
// failed; a filled one shows Pushed), names the client and period in every push
// result, and lets Refresh errors record an upload the portal processed.
// 0.8.7 keeps every e-invoice's IRN on the portal: the GSTR-1 push leaves out
// the documents already there as e-invoices (the page's einvoice.keep) instead
// of re-sending them, never writes an IRN field, and the e-invoice pull checks
// the file's GSTIN and period and drops e-invoices the portal no longer holds.
// 0.4.x to 0.8.6 were allowed until 0.16.0 (their writes were safe), only nudged to update.
// 0.13.0 pulls GSTR-2A and GSTR-2B together for the 2A vs 2B report (mode
// gstr2a2b_pull) and no longer stops a GSTR-2B pull after its first month.
// 0.14.0 also reads the GSTR-2A credit and debit notes, so the report can
// compare the 2B's notes (not confirmed live; a failed read is recorded).
// 0.15.0 pulls filed returns for Filing Status through filing_record_pull:
// the exact return type (never a GSTR-1A for a GSTR-1), the portal's ARN and
// filing date (never the pull's day), and the PDF only when it is the filed
// return showing that ARN; one return, a client's, or every return in view.
// 0.16.0 pulls Suspended Reco and GST Receivable Reco through the database's
// pull door with who asked, and asks the GSTR-3B push gate before a push.
// 0.17.0 names, on every database request, that it is the extension and the
// app user who started the job, for the change log (20261021150000). It is
// the release that carries 0.15.0 and 0.16.0; 0.16.0 stays the minimum (an
// older copy's writes are still logged, with no person).
export const RECOMMENDED_EXTENSION_VERSION = '0.17.0';

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function isExtensionOutdated(version: string | null | undefined): boolean {
  return !version || compareVersions(version, MIN_EXTENSION_VERSION) < 0;
}

export function outdatedExtensionMessage(version: string | null | undefined): string {
  return `The browser extension${version ? ` (v${version})` : ''} is out of date. Load v${MIN_EXTENSION_VERSION} or later `
    + '(chrome://extensions → Reload, from the updated extension folder) before syncing or pushing: older copies can store the wrong return PDF, '
    + 'do not save filed returns or reco pulls the way the database accepts, and do not check the recos before a GSTR-3B push.';
}

export function isExtensionUpdateRecommended(version: string | null | undefined): boolean {
  return !!version && !isExtensionOutdated(version) && compareVersions(version, RECOMMENDED_EXTENSION_VERSION) < 0;
}

/** What each version added, newest last — the nudge lists what the user's copy is missing. */
const GAINS: [string, string][] = [
  ['0.5.0', 'is faster (skips documents already saved) and fills the sync run ledger'],
  ['0.6.0', 'reads applications on the portal (appeals and others), the registration status and the GSTR-3A period'],
  ['0.7.0', 'runs the scheduled syncs in the Chrome that has your CAPTCHA extension (tick "Run scheduled syncs in this Chrome" in its popup)'],
  ['0.7.1', 'reads the documents of new or changed refunds in the notices sync'],
  ['0.8.0', "links each notice's own PDF, reply date, officer and DIN from its case folder"],
  ['0.8.1', 'never retries a wrong or changed portal password: the client is logged and the sync moves on'],
  ['0.8.2', "leaves the portal's change-password page at once and skips every client with a password issue listed in Notices · Settings"],
  ['0.8.3', 'records a CAPTCHA the portal kept rejecting as a CAPTCHA failure, never as a password issue'],
  ['0.8.4', 'pushes NIL GSTR-1 returns and pulls e-invoices'],
  ['0.8.5', 'records a NIL push in Filing Status itself, even if the page was closed'],
  ['0.8.6', 'records every GSTR-3B push itself (so a filled one shows Pushed even if the page was closed), says which client and period each push was for, no longer types into the cess box of an import row, and lets Refresh errors record an upload the portal processed'],
  ['0.8.7', "keeps every e-invoice's IRN on the portal by leaving e-invoices out of the upload"],
  ['0.8.8', "never pushes inside another client's portal session, flags a saved password the portal cannot accept, and waits for the portal's GSTR-1 file on an e-invoice pull"],
  ['0.8.9', "says in exact numbers what an e-invoice pull read: the GSTR-1 file's documents, how many carry an IRN, and how they compare with the e-invoice Excel"],
  ['0.9.0', "the e-invoice pull opens the month's GSTR-1 on the portal and downloads and imports its e-invoice details (Excel) by itself"],
  ['0.9.1', "says only what the GSTR-1 file and the month's e-invoice details show, and checks the e-invoice import by the database's clock"],
  ['0.10.0', 'fetches only fresh notices and documents in a sync (new or changed), so all clients finish much sooner'],
  ['0.10.1', 'syncs inactive clients for notices too'],
  ['0.10.3', 'reads each filed GSTR-9 (Tables 6 and 7), so Builder ITC reversal fills past years by itself'],
  ['0.10.4', 'records why a filed GSTR-9 could not be read'],
  ['0.11.0', "reads GSTR-9 from the portal's own Annual Return page for the right year, Table 7 of the filed return included"],
  ['0.11.1', 'fixes the GSTR-9 pull that stopped at once in 0.11.0'],
  ['0.11.2', "opens Table 7 of the filed GSTR-9 for its rows and records what each GSTR-9 pull saw"],
  ['0.11.3', "reads the filed GSTR-9's rows from the portal's getDetails and presses PREPARE-ONLINE for an unfiled year"],
  ['0.11.4', "answers No to GSTR-9's NIL question and presses NEXT, so an unfiled year's system-computed figures are read"],
  ['0.11.5', "reads each GSTR-9 table straight from the portal's form (getDetails), so an unfiled year's Tables 4 to 9 come through"],
  ['0.11.6', "opens an unfiled GSTR-9 when the portal answers with placeholders only, so Tables 4 and 6 come through"],
  ['0.11.7', "makes sure the GSTR-9 NIL answer registers and NEXT is pressed once it is active"],
  ['0.11.8', 'fixes the GSTR-9 pull that stopped at the NIL question in 0.11.7'],
  ['0.12.0', "drives an unfiled GSTR-9 the way the portal's own pages work: PREPARE-ONLINE, No on the Nil question, NEXT, then the system-computed summary"],
  ['0.13.0', 'pulls GSTR-2A and GSTR-2B together for the 2A vs 2B report, and a GSTR-2B pull over several months no longer stops after the first'],
  ['0.14.0', "reads the GSTR-2A credit and debit notes, so the 2A vs 2B report compares the 2B's notes too"],
  ['0.15.0', "pulls filed returns for Filing Status with the portal's ARN and filing date, and keeps a PDF only when it is the filed return (never the System generated summary or a GSTR-1A)"],
  ['0.16.0', 'pulls Suspended Reco and GST Receivable Reco the way the database accepts, records who pulled, and checks Suspended Reco and GST Receivable Reco before a GSTR-3B push'],
  ['0.17.0', 'names the person who started each pull or push in the change log (Change history)'],
  ['0.18.0', "pulls GSTR-9 Table 8A document details for the 8A reports"],
  ['0.18.1', "waits for the portal to prepare the Table 8A file and downloads it, before moving on"],
  ['0.18.2', "asks the portal for the Table 8A file again every minute while it is being prepared"],
  ['0.18.3', "saves the Table 8A file the portal downloads, by reading it back once Chrome has saved it"],
  ['0.18.4', "downloads an appeal's own files from the case folder (the APL-01, its grounds and exhibits)"],
  ['0.18.5', "downloads the files of an appeal that has no notice yet, from its own case folder"],
  ['0.18.6', "sends a GSTR-1 JSON once per push: if the portal logs out after the upload it logs in again only to read the upload's status, and waits up to 20 minutes for it"],
  ['0.18.7', "takes GST Receivable Reco's ITC utilised by the return's tax period (a late or same-month filing no longer gives another month's set-off) and reads every page of the credit ledger"],
  ['0.19.0', "looks up suppliers' GST registration and return filing on the portal's Search Taxpayer for the Vendor GSTIN Risk report"],
  ['0.19.1', "pulls every section of each month's filed GSTR-1 in one run for the full-year GSTR-1 documents report, without waiting on the portal's file"],
  ['0.19.2', "looks up vendor GSTINs on the portal's own Search Taxpayer page, and a refused request or a CAPTCHA no longer stops the whole lookup"],
  ['0.19.3', "records each vendor GSTIN lookup run (its progress, outcome and the page it could not read), tries the public Search Taxpayer page when the logged-in one does not answer, and stops early when the first GSTIN fails on every page"],
];

export function updateRecommendedMessage(version: string | null | undefined): string {
  const missing = GAINS
    .filter(([v]) => (!version || compareVersions(v, version) > 0) && compareVersions(v, RECOMMENDED_EXTENSION_VERSION) <= 0)
    .map(([, text]) => text);
  // The newest three, so the message stays readable for a very old copy.
  const shown = missing.slice(-3);
  const list = shown.length > 1 ? `${shown.slice(0, -1).join('; ')}; and ${shown[shown.length - 1]}` : shown[0] ?? 'has the latest fixes';
  return `Browser extension v${version} still syncs, but v${RECOMMENDED_EXTENSION_VERSION} ${list}${missing.length > 3 ? ', among other fixes' : ''}. `
    + 'Reload it from the updated extension folder (chrome://extensions → Reload) when convenient.';
}
