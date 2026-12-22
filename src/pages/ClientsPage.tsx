import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useLiveChanges } from '@/lib/live/useLive';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { InfoBanner, KpiStrip, MoreMenu, RowMenu, TableCard, type KpiItem } from '@/components/page';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Plus,
  Pencil,
  Trash2,
  Building2,
  Phone,
  Mail,
  Users,
  Loader2,
  KeyRound,
  Eye,
  EyeOff,
  Download,
  FileText,
  LogIn,
  X,
  ListChecks,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { supabase } from '@/integrations/supabase/client';
import { describeClientDeleteError } from '@/lib/clientDeleteError';
import { toast } from 'sonner';
import BulkAddClientsDialog from '@/components/clients/BulkAddClientsDialog';
import LiberalModeListDialog from '@/components/clients/LiberalModeListDialog';
import ClientServicesGrid from '@/components/clients/ClientServicesGrid';
import ResetClientPasswordDialog, { type ResetClientTarget } from '@/components/clients/ResetClientPasswordDialog';
import { EinvoiceStatusBadge } from '@/components/clients/EinvoiceStatusBadge';
import {
  loadEinvoiceData,
  einvoiceAttention,
  type EinvoiceClient,
} from '@/lib/einvoice/thresholdAlerts';
import type { EinvoiceAssessment } from '@/lib/einvoice/threshold';
import { useAuth } from '@/contexts/AuthContext';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { PageHeader } from '@/components/layout/PageHeader';
import ClientApprovalsSection from '@/components/clients/ClientApprovalsSection';
import { TableEmptyState } from '@/components/ui/table-empty-state';
import {
  buildClientCredentials,
  fetchClientCredentials,
  renderReportToExcel,
  type ClientCredentialRow,
} from '@/utils/allClientsReports';
import { renderReportToPdf } from '@/utils/closingBalanceReportsPdf';
import {
  WS_PAGE, WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TR,
  WS_TABS_LIST, WS_TAB, WS_TAB_ACTIVE,
} from '@/components/workspace/theme';
import { noPortalLinkToast } from '@/lib/portalLinkToast';
import { useDevice } from '@/lib/device';
import ClientsPhone from '@/pages/phone/ClientsPhone';

interface Client {
  id: string;
  name: string;
  gstin: string;
  mobile: string | null;
  email: string | null;
  registration_type: string;
  selected_returns: string[] | null;
  returns_filing: boolean;
  annual_return_assigned: boolean;
  notices_handled: boolean;
  approval_status: string;
  approval_note: string | null;
}

/** Service categories as short badges (Edit Client → Services). */
const SERVICE_BADGES: { col: 'returns_filing' | 'annual_return_assigned' | 'notices_handled'; label: string; title: string }[] = [
  { col: 'returns_filing', label: 'Returns', title: 'Returns filing' },
  { col: 'annual_return_assigned', label: '9/9C', title: 'GSTR-9 / 9C' },
  { col: 'notices_handled', label: 'Notices', title: 'Notices & Litigation' },
];

type TabId = 'clients' | 'services' | 'credentials';
/** Credentials tab: filter by whether a GST user ID is saved (the rows already loaded). */
type CredFilter = 'all' | 'saved' | 'missing';
type PortalLoginStatus = {
  requestId: string | null;
  clientId: string;
  clientName: string;
  status: 'pending' | 'manual_required' | 'success' | 'failed' | 'closed';
  message?: string;
  at: number;
};

/** E-invoice filters behind the e-invoice tiles (also reachable as /clients?einvoice=…). */
type EinvFilter = 'einv' | 'approaching' | 'should_tick';
const EINV_FILTERS: EinvFilter[] = ['einv', 'approaching', 'should_tick'];
const EINV_FILTER_LABEL: Record<EinvFilter, string> = {
  einv: 'E-invoice clients',
  approaching: 'Approaching the threshold',
  should_tick: 'Should be e-invoice (not ticked)',
};

const ClientsPage: React.FC = () => {
  const navigate = useNavigate();
  const { canAddEditClients, canAddClients, canDeleteClients, canResetClientPasswords, user, can } = useAuth();
  // Every staff member can reset a client's app password (the firm's decision).
  const showActions = canResetClientPasswords() || canAddEditClients() || canDeleteClients();
  const [resetTarget, setResetTarget] = useState<ResetClientTarget | null>(null);
  // Exporting the full credentials list (plain-text passwords) is limited to
  // Firm Admin and GST Manager; other staff can still view the table on screen.
  const canExportCreds = can('export_client_credentials');
  const confirm = useConfirm();
  const { isPhoneLayout } = useDevice();
  const [activeTab, setActiveTab] = useState<TabId>('clients');
  const [searchTerm, setSearchTerm] = useState('');
  const [clients, setClients] = useState<Client[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // E-invoice: per-client assessment + the tile filter.
  const [searchParams] = useSearchParams();
  const [einvAssessments, setEinvAssessments] = useState<Map<string, EinvoiceAssessment>>(new Map());
  const [einvClients, setEinvClients] = useState<Map<string, EinvoiceClient>>(new Map());
  const [einvFilter, setEinvFilter] = useState<EinvFilter | null>(() => {
    const q = searchParams.get('einvoice') as EinvFilter | null;
    return q && EINV_FILTERS.includes(q) ? q : null;
  });

  // Credentials tab state.
  const [creds, setCreds] = useState<ClientCredentialRow[]>([]);
  const [showPasswords, setShowPasswords] = useState(false);
  const [credSearch, setCredSearch] = useState('');
  const [credFilter, setCredFilter] = useState<CredFilter>('all');
  const [exporting, setExporting] = useState<null | 'xlsx' | 'pdf'>(null);
  const [extReady, setExtReady] = useState(false);
  const [portalLogin, setPortalLogin] = useState<PortalLoginStatus | null>(null);

  // quiet: a live refresh (no message; a failed read throws and is tried again).
  const fetchClients = useCallback(async (quiet = false) => {
    const { data, error } = await supabase
      .from('clients')
      .select('id, name, gstin, mobile, email, registration_type, selected_returns, returns_filing, annual_return_assigned, notices_handled, approval_status, approval_note')
      .order('name');

    if (error) {
      if (quiet) throw error;
      console.error('Error fetching clients:', error);
      toast.error('Failed to load clients');
      return;
    }
    setClients(data || []);
    setIsLoading(false);
  }, []);

  // One round of queries for every client's turnover, for the e-invoice tiles,
  // filters and badges. Threshold alerts are sent from Edit Client → E-invoicing.
  const loadEinvoice = useCallback(async (quiet = false) => {
    try {
      const { assessments, clientsById } = await loadEinvoiceData();
      setEinvAssessments(assessments);
      setEinvClients(clientsById);
    } catch (err) {
      if (quiet) throw err;
      console.error('E-invoice assessment failed:', err);
    }
  }, []);

  const loadCreds = useCallback(() => {
    fetchClientCredentials().then(setCreds).catch(() => { /* surfaced on export */ });
  }, []);

  useEffect(() => {
    void loadEinvoice();
  }, [loadEinvoice]);

  useEffect(() => {
    void fetchClients();
    loadCreds();
  }, [fetchClients, loadCreds]);
  // Live: another person's change to a client, its approval, or this person's
  // allotted clients. The credentials are read again only with a client's
  // change (every read of them is logged); the e-invoice assessment (every
  // client's turnover, a heavy round) at most once a minute.
  const LIST_TABLES = ['clients', 'client_approval_log', 'staff_client_scope', 'staff_client_allotments'] as const;
  useLiveChanges(LIST_TABLES, { minGapMs: 3_000 }, () => fetchClients(true));
  useLiveChanges([...LIST_TABLES, 'client_portal_secrets'], { minGapMs: 15_000 }, async () => setCreds(await fetchClientCredentials()));
  useLiveChanges([...LIST_TABLES, 'client_annual_turnover'], { minGapMs: 60_000 }, () => loadEinvoice(true));

  // Detect the GST Keeper browser extension (for the Credentials "Login" button).
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.__gstkExtensionReady) setExtReady(true);
      if (d.__gstkPortalLoginStatus) {
        const next = d.__gstkPortalLoginStatus as PortalLoginStatus;
        if (next.clientId && next.status) {
          setPortalLogin((current) => current && current.requestId !== next.requestId ? current : next);
        }
      }
      if (d.__gstkPortalLoginResult) {
        const result = d.__gstkPortalLoginResult;
        if (!result.ok) {
          setPortalLogin((current) => current && current.requestId === result.requestId
            ? { ...current, status: 'failed', message: result.error, at: Date.now() } : current);
          toast.error('Could not start login: ' + result.error);
        }
      }
    };
    window.addEventListener('message', onMsg);
    const ping = () => window.postMessage({ __gstkAppReady: true }, window.location.origin);
    ping();
    const t = setInterval(ping, 1000);
    const stop = setTimeout(() => clearInterval(t), 6000);
    return () => { window.removeEventListener('message', onMsg); clearInterval(t); clearTimeout(stop); };
  }, []);

  const handlePortalLogin = (clientId: string, clientName: string) => {
    if (!extReady) {
      noPortalLinkToast('log in from here');
      return;
    }
    const requestId = crypto.randomUUID();
    setPortalLogin({ requestId, clientId, clientName, status: 'pending', at: Date.now() });
    window.postMessage({ __gstkPortalLogin: { clientId, clientName, requestId } }, window.location.origin);
  };

  const handleDeleteClient = async (id: string, name: string) => {
    if (!(await confirm({ title: 'Delete client?', description: `This permanently deletes "${name}" and all of its data.`, destructive: true, confirmText: 'Delete' }))) return;

    const { error } = await supabase
      .from('clients')
      .delete()
      .eq('id', id);

    if (error) {
      toast.error('Failed to delete client: ' + describeClientDeleteError(error));
    } else {
      toast.success('Client deleted successfully');
      fetchClients();
    }
  };

  const handleExportCreds = async (format: 'xlsx' | 'pdf') => {
    if (!canExportCreds) {
      toast.error('Only Firm Admin or GST Manager can export credentials.');
      return;
    }
    setExporting(format);
    try {
      const table = await buildClientCredentials();
      if (format === 'xlsx') await renderReportToExcel(table);
      else await renderReportToPdf(table);
      toast.success('Client credentials exported.');
    } catch (err: any) {
      toast.error(`Failed: ${err.message || 'Unknown error'}`);
    } finally {
      setExporting(null);
    }
  };

  const isTicked = (id: string) => {
    const c = einvClients.get(id);
    return !!c?.einvoice_applicable && !c?.einvoice_exemption;
  };
  const matchesEinv = (id: string, f: EinvFilter): boolean => {
    if (f === 'einv') return isTicked(id);
    const att = einvoiceAttention(einvAssessments.get(id), isTicked(id));
    if (f === 'should_tick') return att === 'should_tick';
    return att === 'approaching' || att === 'next_fy';
  };
  const einvCounts = {
    einv: clients.filter((c) => matchesEinv(c.id, 'einv')).length,
    approaching: clients.filter((c) => matchesEinv(c.id, 'approaching')).length,
    should_tick: clients.filter((c) => matchesEinv(c.id, 'should_tick')).length,
  };
  const toggleEinvFilter = (f: EinvFilter) => {
    setActiveTab('clients');
    setEinvFilter((cur) => (cur === f ? null : f));
  };

  const filteredClients = clients.filter(client =>
    (client.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      client.gstin.toLowerCase().includes(searchTerm.toLowerCase())) &&
    (!einvFilter || matchesEinv(client.id, einvFilter))
  );

  const filteredCreds = useMemo(() => {
    const q = credSearch.trim().toLowerCase();
    const byLogin = credFilter === 'all' ? creds
      : creds.filter((c) => (credFilter === 'saved') === !!c.gst_user_id);
    if (!q) return byLogin;
    return byLogin.filter(c =>
      (c.name || '').toLowerCase().includes(q) ||
      (c.gstin || '').toLowerCase().includes(q) ||
      (c.gst_user_id || '').toLowerCase().includes(q)
    );
  }, [creds, credSearch, credFilter]);

  // The phone (Phase 1): list and client 360 in the phone design, from the same read.
  if (isPhoneLayout) return <ClientsPhone clients={clients} loading={isLoading} reload={() => void fetchClients()} />;

  if (isLoading) {
    return (
      <div className={WS_PAGE}>
        <Card>
          <CardContent className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading clients…
          </CardContent>
        </Card>
      </div>
    );
  }

  const TABS: { id: TabId; label: string; icon: React.ElementType }[] = [
    { id: 'clients', label: 'Clients', icon: Users },
    { id: 'services', label: 'Services', icon: ListChecks },
    { id: 'credentials', label: 'Credentials', icon: KeyRound },
  ];

  const credsWithLogin = creds.filter((c) => !!c.gst_user_id).length;
  const credsMissing = creds.length - credsWithLogin;

  const tiles: KpiItem[] = [
    { key: 'clients', label: 'Clients', value: clients.length, hint: searchTerm.trim() ? `${filteredClients.length} match the search` : 'All clients on record' },
    { key: 'login', label: 'GST portal login saved', value: credsWithLogin, hint: 'Clients with a GST user ID', tone: credsWithLogin ? 'ok' : 'neutral' },
    { key: 'nologin', label: 'No GST portal login', value: credsMissing, hint: 'Add it in Edit Client', tone: credsMissing ? 'warn' : 'ok' },
    { key: 'einv', label: 'E-invoice clients', value: einvCounts.einv, hint: 'Ticked as e-invoice applicable', tone: einvCounts.einv ? 'ok' : 'neutral' },
    { key: 'approaching', label: 'Approaching threshold', value: einvCounts.approaching, hint: '₹4 crore+ or applies next FY', tone: einvCounts.approaching ? 'warn' : 'ok' },
    { key: 'should_tick', label: 'Should be e-invoice', value: einvCounts.should_tick, hint: 'Preceding FY above ₹5 crore, not ticked', tone: einvCounts.should_tick ? 'error' : 'ok' },
  ];

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Clients"
        subtitle="Your client database"
        icon={<Users />}
        tabs={
          <div role="tablist" aria-label="Clients, services and credentials" className={WS_TABS_LIST}>
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(WS_TAB, isActive && WS_TAB_ACTIVE)}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        }
        actions={
          activeTab === 'services' ? undefined : activeTab === 'clients'
            ? (
                <>
                  <LiberalModeListDialog triggerClassName={WS_BTN} />
                  {canAddClients() && (
                    <>
                      <BulkAddClientsDialog onSuccess={() => fetchClients()} triggerClassName={WS_BTN} />
                      <Button size="sm" onClick={() => navigate('/add-client')} className={WS_BTN}>
                        <Plus className="h-3.5 w-3.5" />
                        Add Client
                      </Button>
                    </>
                  )}
                </>
              )
            : (
              // Credentials (v3): the two exports move into the page's More menu.
              <MoreMenu
                heading="Credentials"
                label="More credentials actions"
                items={[
                  {
                    key: 'xlsx', label: exporting === 'xlsx' ? 'Exporting to Excel…' : 'Export to Excel', icon: <Download />,
                    hidden: !canExportCreds, disabled: exporting === 'xlsx',
                    onSelect: () => void handleExportCreds('xlsx'),
                  },
                  {
                    key: 'pdf', label: exporting === 'pdf' ? 'Exporting to PDF…' : 'Export to PDF', icon: <FileText />,
                    hidden: !canExportCreds, disabled: exporting === 'pdf',
                    onSelect: () => void handleExportCreds('pdf'),
                  },
                ]}
              />
            )
        }
      />

      {activeTab === 'clients' && <ClientApprovalsSection onDecided={() => void fetchClients()} />}

      {/* Summary tiles (v3): one row; each opens its tab or filters the list. */}
      <KpiStrip
        items={tiles}
        activeKey={einvFilter ?? (activeTab === 'credentials' ? (credFilter === 'missing' ? 'nologin' : 'login') : activeTab === 'clients' ? 'clients' : null)}
        onSelect={(key) => {
          if (key === 'einv' || key === 'approaching' || key === 'should_tick') { toggleEinvFilter(key); setActiveTab('clients'); return; }
          if (einvFilter) setEinvFilter(null);
          if (key === 'login' || key === 'nologin') setCredFilter(key === 'nologin' ? 'missing' : 'saved');
          setActiveTab(key === 'login' || key === 'nologin' ? 'credentials' : 'clients');
        }}
      />

      {activeTab === 'services' ? (
        <ClientServicesGrid canEdit={canAddEditClients()} onSaved={fetchClients} />
      ) : activeTab === 'clients' ? (
        <>
          {/* Client list (v3): search and the e-invoice filter in the card's header. */}
          <TableCard
            title="Clients"
            count={filteredClients.length}
            search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search name or GSTIN', width: 260 }}
            filters={einvFilter ? (
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => setEinvFilter(null)}>
                {EINV_FILTER_LABEL[einvFilter]}
                <X className="h-3.5 w-3.5" aria-label="Clear e-invoice filter" />
              </Button>
            ) : undefined}
            bodyClassName="px-0 pb-0"
          >
          {filteredClients.length === 0 ? (
              <div className="p-4">
                <TableEmptyState
                  icon={<Building2 className="h-6 w-6" />}
                  title={clients.length === 0 ? 'No clients yet' : 'No matching clients'}
                  description={
                    clients.length === 0
                      ? 'Add your first client to get started.'
                      : einvFilter
                        ? `No clients match the search and the "${EINV_FILTER_LABEL[einvFilter]}" filter.`
                        : 'No clients found matching your search.'
                  }
                />
              </div>
          ) : (
            <div className={cn(WS_TABLE_WRAP, 'max-h-[70vh] rounded-none border-x-0 border-b-0')}>
              <table className={cn(WS_TABLE, 'min-w-[1080px]')}>
                <thead>
                  <tr>
                    <th className={cn(WS_TH, 'w-10 text-center')}>#</th>
                    <th className={cn(WS_TH, 'sticky left-0 z-20 bg-muted')}>Client</th>
                    <th className={WS_TH}>GSTIN</th>
                    <th className={WS_TH}>Contact</th>
                    <th className={WS_TH}>Returns</th>
                    <th className={WS_TH}>Services</th>
                    <th className={WS_TH}>E-invoice</th>
                    {showActions && (
                      <th className={cn(WS_TH, 'w-24 text-center')}>Actions</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {filteredClients.map((client, i) => (
                    <tr key={client.id} className={WS_TR}>
                      <td className={cn(WS_TD, 'text-center tabular-nums text-muted-foreground')}>{i + 1}</td>
                      <td className={cn(WS_TD, 'sticky left-0 z-10 bg-card font-medium text-foreground')}>
                        <span className="flex items-center gap-1.5">
                          <Building2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                          <span className="min-w-0">
                            <span className="block">{client.name}</span>
                            <span className="block text-xs font-normal text-muted-foreground">{client.registration_type}</span>
                          </span>
                          {client.approval_status === 'pending' && (
                            <Badge variant="outline" className="whitespace-nowrap text-[10px] font-medium border-warning text-warning"
                              title="Only you and the Firm Admin can see this client until the Firm Admin approves it">
                              Waiting for approval
                            </Badge>
                          )}
                          {client.approval_status === 'rejected' && (
                            <Badge variant="outline" className="whitespace-nowrap text-[10px] font-medium border-destructive text-destructive"
                              title={client.approval_note ? `Rejected by the Firm Admin: ${client.approval_note}` : 'Rejected by the Firm Admin'}>
                              Rejected
                            </Badge>
                          )}
                        </span>
                      </td>
                      <td className={cn(WS_TD, 'whitespace-nowrap font-mono')}>{client.gstin}</td>
                      <td className={cn(WS_TD, 'text-muted-foreground')}>
                        {client.mobile || client.email ? (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                            {client.mobile && (
                              <span className="flex items-center gap-1 whitespace-nowrap">
                                <Phone className="h-3 w-3" />
                                {client.mobile}
                              </span>
                            )}
                            {client.email && (
                              <span className="flex items-center gap-1 break-all">
                                <Mail className="h-3 w-3 shrink-0" />
                                {client.email}
                              </span>
                            )}
                          </div>
                        ) : '—'}
                      </td>
                      <td className={WS_TD}>
                        <div className="flex flex-wrap gap-1">
                          {client.selected_returns?.map((ret) => (
                            <Badge key={ret} variant="secondary" className="whitespace-nowrap text-[10px] font-medium">
                              {ret}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className={WS_TD}>
                        <div className="flex flex-wrap gap-1">
                          {SERVICE_BADGES.filter((b) => client[b.col]).map((b) => (
                            <Badge key={b.col} variant="outline" title={b.title} className="whitespace-nowrap text-[10px] font-medium">
                              {b.label}
                            </Badge>
                          ))}
                          {SERVICE_BADGES.every((b) => !client[b.col]) && <span className="text-muted-foreground">—</span>}
                        </div>
                      </td>
                      <td className={WS_TD}>
                        <EinvoiceStatusBadge
                          ticked={isTicked(client.id)}
                          exemption={einvClients.get(client.id)?.einvoice_exemption}
                          assessment={einvAssessments.get(client.id)}
                        />
                      </td>
                      {showActions && (
                        <td className={cn(WS_TD, 'py-0.5 text-center')}>
                          <div className="flex items-center justify-center gap-0.5">
                            {canAddEditClients() && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                title="Edit client"
                                aria-label={`Edit client ${client.name}`}
                                onClick={() => navigate(`/edit-client/${client.id}`)}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            <RowMenu
                              label={`More actions for ${client.name}`}
                              heading={client.name}
                              items={[
                                {
                                  key: 'reset', label: 'Reset app password', icon: <KeyRound />, hidden: !canResetClientPasswords(),
                                  onSelect: () => setResetTarget({ id: client.id, name: client.name, gstin: client.gstin, email: client.email }),
                                },
                                {
                                  key: 'delete', label: 'Delete client', icon: <Trash2 />, destructive: true, hidden: !canDeleteClients(),
                                  onSelect: () => void handleDeleteClient(client.id, client.name),
                                },
                              ]}
                            />
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          </TableCard>
        </>
      ) : (
        <>
          {portalLogin && (
            <InfoBanner
              tone={portalLogin.status === 'success' ? 'ok' : portalLogin.status === 'failed' || portalLogin.status === 'closed' ? 'error' : 'info'}
              lead={portalLogin.clientName}
              action={<span className="font-normal text-muted-foreground">{new Date(portalLogin.at).toLocaleTimeString('en-IN')}</span>}
            >
              <span aria-live="polite">
                {portalLogin.status === 'success' ? 'Logged in to the GST portal.'
                  : portalLogin.status === 'failed' ? `Login failed. ${portalLogin.message || 'Try again.'}`
                    : portalLogin.status === 'closed' ? 'Portal window closed before login finished.'
                      : portalLogin.status === 'manual_required' ? portalLogin.message || 'Enter the CAPTCHA in the portal window.'
                        : 'Login started. Waiting for the portal and CAPTCHA.'}
              </span>
            </InfoBanner>
          )}

          {/* Credentials table (v3): search, the portal-login filter and Reveal passwords in the card's header. */}
          <TableCard
            title="Credentials"
            count={filteredCreds.length}
            description="Passwords stay masked until you reveal them"
            search={{ value: credSearch, onChange: setCredSearch, placeholder: 'Search name, GSTIN or user ID', width: 260 }}
            filters={
              <Select value={credFilter} onValueChange={(v) => setCredFilter(v as CredFilter)}>
                <SelectTrigger className="h-9 w-[190px]" aria-label="Portal login">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Portal login: All</SelectItem>
                  <SelectItem value="saved">Portal login: Saved</SelectItem>
                  <SelectItem value="missing">Portal login: Not saved</SelectItem>
                </SelectContent>
              </Select>
            }
            actions={
              <Button variant="outline" size="sm" className={cn(WS_BTN, 'h-9')} onClick={() => setShowPasswords((v) => !v)}>
                {showPasswords
                  ? <><EyeOff className="h-3.5 w-3.5" /> Hide passwords</>
                  : <><Eye className="h-3.5 w-3.5" /> Reveal passwords</>}
              </Button>
            }
            footer={`${creds.length} client${creds.length === 1 ? '' : 's'} · ${filteredCreds.length} shown`}
            bodyClassName="px-0 pb-0"
          >
            <div className={cn(WS_TABLE_WRAP, 'max-h-[65vh] rounded-none border-x-0 border-b-0')}>
              <table className={cn(WS_TABLE, 'min-w-[720px]')}>
                <thead>
                  <tr>
                    <th className={cn(WS_TH, 'w-10 text-center')}>#</th>
                    <th className={cn(WS_TH, 'sticky left-0 z-20 bg-muted')}>Client</th>
                    <th className={WS_TH}>GSTIN</th>
                    <th className={WS_TH}>GST user ID</th>
                    <th className={WS_TH}>GST password</th>
                    <th className={cn(WS_TH, 'w-24 text-center')}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCreds.map((c, i) => (
                    <tr key={`${c.gstin || c.name}-${i}`} className={WS_TR}>
                      <td className={cn(WS_TD, 'text-center tabular-nums text-muted-foreground')}>{i + 1}</td>
                      <td className={cn(WS_TD, 'sticky left-0 z-10 bg-card font-medium')}>
                        <span className="flex items-center gap-1.5">
                          <Building2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                          {c.name}
                        </span>
                      </td>
                      <td className={cn(WS_TD, 'whitespace-nowrap font-mono')}>{c.gstin || '—'}</td>
                      <td className={cn(WS_TD, 'font-mono')}>{c.gst_user_id || '—'}</td>
                      <td className={cn(WS_TD, 'font-mono')}>
                        {c.gst_password ? (showPasswords ? c.gst_password : '••••••••') : '—'}
                      </td>
                      <td className={cn(WS_TD, 'py-0.5 text-center')}>
                        <div className="flex items-center justify-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => handlePortalLogin(c.id, c.name)}
                            disabled={!c.gst_user_id}
                            className={`inline-flex items-center justify-center h-8 w-8 rounded ${
                              !c.gst_user_id ? 'text-muted-foreground/40 cursor-not-allowed'
                                : extReady ? 'text-primary hover:bg-primary/10' : 'text-muted-foreground hover:bg-muted'
                            }`}
                            title={!c.gst_user_id ? 'No GST credentials saved'
                              : extReady ? `Log ${c.name} into the GST portal`
                                : 'GST Keeper extension not detected yet — install/enable it and reload this page'}
                            aria-label={`Log ${c.name} into the GST portal`}
                          >
                            <LogIn className="h-3.5 w-3.5" />
                          </button>
                          {canAddEditClients() && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title="Edit client"
                              aria-label={`Edit client ${c.name}`}
                              onClick={() => navigate(`/edit-client/${c.id}`)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredCreds.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-2 py-6 text-center text-sm text-muted-foreground">
                        {creds.length === 0 ? 'No clients found.' : 'No clients match your search.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </TableCard>
        </>
      )}
      <ResetClientPasswordDialog client={resetTarget} onOpenChange={(open) => { if (!open) setResetTarget(null); }} />
    </div>
  );
};

export default ClientsPage;
