import React, { useCallback, useState, useMemo, useEffect, useRef } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { ClientServiceCategories, hasAnyService, type ClientServices } from '@/components/clients/ClientServiceCategories';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { PasswordInput } from '@/components/ui/password-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import ReminderSettingsCard from '@/components/reminders/ReminderSettingsCard';
import { AnnualTurnoverCard } from '@/components/clients/AnnualTurnoverCard';
import { EinvoiceClientFields } from '@/components/clients/EinvoiceClientFields';
import { EinvoiceAlertCard } from '@/components/clients/EinvoiceAlertCard';
import { ArrowLeft, Save, AlertTriangle, History, Loader2, UserCog } from 'lucide-react';
import { toast } from 'sonner';
import { RegistrationType, ReturnType, RETURN_TYPES_BY_REGISTRATION } from '@/types';
import { supabase } from '@/integrations/supabase/client';
import { readPortalPassword, setPortalPassword } from '@/lib/portalSecrets';
import { useAuth } from '@/contexts/AuthContext';
import { fetchSchemeHistory, SchemeHistoryEntry } from '@/utils/schemeResolver';
import { format } from 'date-fns';
import { PageHeader } from '@/components/layout/PageHeader';
import { SectionCard } from '@/components/gstr9/ui';
import { Badge } from '@/components/gstr9/badge';
import { WS_PAGE, WS_BTN, WS_TABLE_WRAP, WS_TABLE, WS_TH, WS_TD, WS_TR } from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { cleanPortalPassword, portalPasswordProblem } from '@/lib/portalPassword';
import { staffSetClientPassword } from '@/lib/clientPasswordReset';
import ClientAppLoginCard from '@/components/clients/ClientAppLoginCard';
import { clientEmailList } from '@/lib/clientResetLink';
import { CLIENT_COLUMNS } from '@/lib/clientColumns';
import { useDevice } from '@/lib/device';
import { InfoBanner } from '@/components/page';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';
import { noteLiveUpdate, useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { changedColumns, changedElsewhereMsg, guardedUpdate, sameValue, useLiveForm } from '@/lib/liveForm';
import { ActionBar, ListGroup, ListRow, PhonePage } from '@/components/phone';

/** The phone's settings groups (Phase 1, board PCoEditClient): each opens its own part of the one form. */
type PhoneGroup = 'services' | 'identity' | 'returns' | 'contact' | 'app' | 'einvoice' | 'status' | 'reminders' | 'turnover';
const GROUP_OF_ERROR: Record<string, PhoneGroup> = {
  services: 'services', gstin: 'identity', name: 'identity', registrationType: 'identity', registrationDate: 'identity',
  effectiveFromDate: 'identity', regularSubType: 'identity', builderItcType: 'identity', commercialArea: 'identity', residentialArea: 'identity',
  returns: 'returns', mobile: 'contact', email: 'contact', cancellationDate: 'status', inactiveFrom: 'status',
};
const GROUP_TITLE: Record<PhoneGroup, string> = {
  services: 'Services', identity: 'Identity & registration', returns: 'Returns & filing', contact: 'Contact & portal login',
  app: 'Client app login', einvoice: 'E-invoicing', status: 'Status & visibility', reminders: 'GST reminders', turnover: 'Annual turnover',
};


/** Consistent required-field marker used across the Add / Edit client forms. */
const Req: React.FC = () => (
  <>
    <span className="text-destructive" aria-hidden="true"> *</span>
    <span className="sr-only"> (required)</span>
  </>
);

interface ClientData {
  id: string;
  gstin: string;
  name: string;
  registration_type: RegistrationType;
  registration_date: string;
  mobile: string | null;
  email: string | null;
  assigned_accountant: string | null;
  selected_returns: ReturnType[] | null;
  gstr1_import_mode?: 'json' | 'manual' | 'json_manual' | null;
  cancellation_date?: string | null;
  registration_cancellation_date?: string | null;
  inactive_at_hand?: boolean | null;
  inactive_from?: string | null;
  liberal_2b_reconciliation?: boolean | null;
}

const EMPTY_FORM = {
  gstin: '',
  name: '',
  registrationType: '' as RegistrationType | '',
  registrationDate: '',
  mobile: '',
  email: '',
  assignedAccountant: '',
  selectedReturns: [] as ReturnType[],
  gstr1ImportMode: 'json' as 'json' | 'manual' | 'json_manual',
  cancellationDate: '',
  registrationCancellationDate: '',
  inactiveAtHand: false,
  inactiveFrom: '',
  noticesSyncExcluded: false,
  liberal2BReconciliation: false,
  serviceReturns: true,
  serviceAnnualReturn: false,
  serviceNotices: true,
  einvoiceApplicable: false,
  einvoiceExemption: '',
  defaultTargetDate: '',
  otherTargetDate: '',
  gstUserId: '',
  gstPassword: '',
  regularSubType: '' as '' | 'Builder' | 'Contractor' | 'Normal',
  builderItcType: '' as '' | 'NO_ITC' | 'CLAIM_ITC' | 'PARTIAL_ITC',
  commercialArea: '',
  residentialArea: '',
};
type EditForm = typeof EMPTY_FORM;

/** The form as a client row fills it (the portal password is kept apart from the row). */
const formOfRow = (row: Record<string, unknown>, password: unknown): EditForm => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = row as any;
  return {
    gstin: data.gstin,
    name: data.name,
    registrationType: data.registration_type as RegistrationType,
    registrationDate: data.registration_date,
    mobile: data.mobile || '',
    email: data.email || '',
    assignedAccountant: data.assigned_accountant || '',
    selectedReturns: (data.selected_returns || []) as ReturnType[],
    gstr1ImportMode: (data.gstr1_import_mode as 'json' | 'manual' | 'json_manual') || 'json',
    cancellationDate: data.cancellation_date || '',
    registrationCancellationDate: data.registration_cancellation_date || '',
    inactiveAtHand: !!data.inactive_at_hand,
    inactiveFrom: data.inactive_from || '',
    noticesSyncExcluded: !!data.notices_sync_excluded,
    liberal2BReconciliation: !!data.liberal_2b_reconciliation,
    serviceReturns: data.returns_filing !== false,
    serviceAnnualReturn: !!data.annual_return_assigned,
    serviceNotices: data.notices_handled !== false,
    einvoiceApplicable: !!data.einvoice_applicable && !data.einvoice_exemption,
    einvoiceExemption: data.einvoice_exemption || '',
    defaultTargetDate: data.target_date_group1?.toString() || '',
    otherTargetDate: data.target_date_group2?.toString() || '',
    gstUserId: data.gst_user_id || '',
    gstPassword: cleanPortalPassword(password as string | null),
    regularSubType: data.regular_sub_type || '',
    builderItcType: data.builder_itc_type || '',
    commercialArea: data.commercial_area?.toString() || '',
    residentialArea: data.residential_area?.toString() || '',
  };
};

/** Plain names of the fields for the "changed by someone else" line. */
const FIELD_NAME: Partial<Record<keyof EditForm, string>> = {
  gstin: 'GSTIN', name: 'client name', registrationType: 'registration type', registrationDate: 'registration date', mobile: 'mobile',
  email: 'e-mail', assignedAccountant: 'assigned accountant', selectedReturns: 'returns', gstr1ImportMode: 'GSTR-1 import mode',
  cancellationDate: 'cancellation date', registrationCancellationDate: 'registration cancellation date', inactiveAtHand: 'inactive at hand',
  inactiveFrom: 'inactive from', defaultTargetDate: 'target dates', otherTargetDate: 'target dates', gstUserId: 'GST user ID',
  gstPassword: 'GST password', einvoiceExemption: 'e-invoice exemption', regularSubType: 'sub-type', builderItcType: 'ITC type',
  commercialArea: 'commercial area', residentialArea: 'residential area',
};

const EditClientPage: React.FC = () => {
  const navigate = useNavigate();
  const { clientId } = useParams<{ clientId: string }>();
  const { user, canEditGstr1ImportMode, canManage2BLiberalMode, canAddEditClients } = useAuth();
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  // Original registration type loaded from DB
  const originalRegType = useRef<RegistrationType | ''>('');
  // The 2B Reconciliation mode as loaded: a save that changes it stamps who
  // switched it (the database logs every switch, client_liberal_log).
  const originalLiberal = useRef<boolean | null>(null);
  // The GST password as loaded: only a change to it also sets the client's
  // app-login password, so a password the client set by e-mailed link is not
  // overwritten by every save.
  const originalGstPassword = useRef('');
  // The e-mail address as loaded (or last saved): a reset link goes there,
  // not to an address typed but not yet saved.
  const savedEmail = useRef('');
  // The GSTIN (the client's User ID) and name as loaded (or last saved): a
  // password set from this page goes on the saved row.
  const savedGstin = useRef('');
  const savedName = useRef('');

  const [formData, setFormData] = useState<EditForm>(EMPTY_FORM);
  // The client's row as the database held it when last read: a save writes the
  // columns this person changed, and only while the row still holds these.
  const savedRow = useRef<Record<string, unknown>>({});
  const openClient = useRef(clientId);
  openClient.current = clientId;
  const [gone, setGone] = useState(false);
  const live = useLiveForm(formData, setFormData);
  const noteSaved = useCallback((f: EditForm) => {
    originalRegType.current = f.registrationType;
    originalLiberal.current = f.liberal2BReconciliation;
    originalGstPassword.current = f.gstPassword;
    savedEmail.current = f.email;
    savedGstin.current = f.gstin;
    savedName.current = f.name;
  }, []);

  // Scheme transition state
  const [effectiveFromDate, setEffectiveFromDate] = useState('');
  const [schemeChangeNotes, setSchemeChangeNotes] = useState('');
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [schemeHistory, setSchemeHistory] = useState<SchemeHistoryEntry[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const { isPhoneLayout } = useDevice();
  // The open group lives in the URL (?group=), so the phone's Back closes it.
  const [params, setParams] = useSearchParams();
  const group = (params.get('group') as PhoneGroup | null) && GROUP_TITLE[params.get('group') as PhoneGroup] ? params.get('group') as PhoneGroup : null;
  const setGroup = (k: PhoneGroup | null) => {
    const n = new URLSearchParams(params);
    if (k) n.set('group', k); else n.delete('group');
    setParams(n, { replace: !k });
  };
  /** On the phone only the open group shows; every field stays mounted, so changes across groups are saved together. */
  const grp = (k: PhoneGroup) => (isPhoneLayout && group !== k ? 'hidden' : undefined);
  // A save refused for errors opens the first group that holds one (phone).
  useEffect(() => {
    if (!isPhoneLayout) return;
    const first = Object.keys(errors).map((k) => GROUP_OF_ERROR[k]).find(Boolean);
    if (first) setGroup(first);
  }, [errors, isPhoneLayout]);


  const services: ClientServices = {
    returns: formData.serviceReturns,
    annualReturn: formData.serviceAnnualReturn,
    notices: formData.serviceNotices,
  };

  // The approval state of the row already loaded (shown in the header only).
  const savedApproval = useRef<string | null>(null);

  const schemeChanged = formData.registrationType !== '' && originalRegType.current !== '' && formData.registrationType !== originalRegType.current;

  // Fetch client data
  useEffect(() => {
    let current = true;
    const fetchClient = async () => {
      if (!clientId) return;

      const { data, error } = await supabase
        .from('clients')
        .select(CLIENT_COLUMNS as '*')
        .eq('id', clientId)
        .single();
      if (!current) return;

      if (error || !data) {
        toast.error('Client not found');
        navigate('/clients');
        return;
      }

      // The portal password from the private table (portalSecrets.ts); null when it could not be read.
      let portalPassword: string | null = null;
      try { portalPassword = await readPortalPassword(data.id); } catch { portalPassword = null; }
      if (!current) return;

      savedRow.current = data as unknown as Record<string, unknown>;
      setGone(false);
      savedApproval.current = data.approval_status ?? null;
      const form = formOfRow(savedRow.current, portalPassword ?? (data as any).gst_password);
      noteSaved(form);
      setFormData(form);
      live.loaded(form);

      // Load scheme history
      const history = await fetchSchemeHistory(clientId);
      setSchemeHistory(history);

      setIsLoading(false);
    };

    fetchClient();
    return () => { current = false; };
  }, [clientId, navigate, live.loaded, noteSaved]);

  // Someone else saved this client: what this person has not touched follows
  // it, what they typed stays, and a clash waits for their choice. The portal
  // password is read again only when it changed (every read of it is logged).
  const refreshFromSaved = useCallback(async (withPassword: boolean, who: string | null): Promise<boolean> => {
    const { data, error } = await supabase.from('clients').select(CLIENT_COLUMNS as '*').eq('id', clientId!).maybeSingle();
    if (error) throw error;
    if (!data) { setGone(true); return false; }
    const password = withPassword ? await readPortalPassword(data.id) : originalGstPassword.current;
    if (openClient.current !== data.id) return false;
    savedRow.current = data as unknown as Record<string, unknown>;
    savedApproval.current = data.approval_status ?? null;
    const form = formOfRow(savedRow.current, password);
    noteSaved(form);
    return live.arrived(form, who);
  }, [clientId, live.arrived, noteSaved]);
  useLiveChanges(['clients', 'client_portal_secrets', 'client_approval_log'], { clientId, enabled: !isLoading }, async (e) => {
    const moved = await refreshFromSaved(e.reset || e.changes.some((c) => c.table === 'client_portal_secrets'), whoChanged(e.changes));
    if (moved) noteLiveUpdate(e, 'Client details');
  });
  useLiveChanges(['client_scheme_history'], { clientId, enabled: !isLoading }, async () => {
    const history = await fetchSchemeHistory(clientId!);
    if (openClient.current === clientId) setSchemeHistory(history);
  });

  const availableReturns = useMemo(() => {
    if (!formData.registrationType) return [];
    return RETURN_TYPES_BY_REGISTRATION[formData.registrationType as RegistrationType] || [];
  }, [formData.registrationType]);

  const handleRegistrationTypeChange = (value: RegistrationType) => {
    const newAvailableReturns = RETURN_TYPES_BY_REGISTRATION[value] || [];
    setFormData(prev => ({
      ...prev,
      registrationType: value,
      selectedReturns: prev.selectedReturns.filter(r => newAvailableReturns.includes(r)),
      regularSubType: value === 'Regular' ? prev.regularSubType : '',
      builderItcType: value === 'Regular' ? prev.builderItcType : '',
      commercialArea: value === 'Regular' ? prev.commercialArea : '',
      residentialArea: value === 'Regular' ? prev.residentialArea : '',
    }));
  };

  const handleReturnToggle = (returnType: ReturnType) => {
    setFormData(prev => ({
      ...prev,
      selectedReturns: prev.selectedReturns.includes(returnType)
        ? prev.selectedReturns.filter(r => r !== returnType)
        : [...prev.selectedReturns, returnType],
    }));
  };

  const validateGSTIN = (gstin: string): boolean => {
    const gstinRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    return gstinRegex.test(gstin);
  };

  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!formData.gstin) {
      newErrors.gstin = 'GSTIN is required';
    } else if (formData.gstin.length !== 15) {
      newErrors.gstin = 'GSTIN must be exactly 15 characters';
    } else if (formData.registrationType !== 'Tax Deductor' && !validateGSTIN(formData.gstin)) {
      newErrors.gstin = 'Invalid GSTIN format';
    }

    if (!formData.name.trim()) {
      newErrors.name = 'Client name is required';
    }

    if (!formData.registrationType) {
      newErrors.registrationType = 'Registration type is required';
    }

    if (!formData.registrationDate) {
      newErrors.registrationDate = 'Registration date is required';
    }

    if (formData.mobile && !/^[0-9]{10}$/.test(formData.mobile)) {
      newErrors.mobile = 'Mobile must be 10 digits';
    }

    // Also the database's rule (clientEmailList): an address it would not
    // e-mail, like a@x.com. or a@x.c, is refused here too.
    if (formData.email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email) || clientEmailList(formData.email).length === 0)) {
      newErrors.email = 'Invalid email format';
    }

    if (formData.selectedReturns.length === 0) {
      newErrors.returns = 'Select at least one return type';
    }

    if (!hasAnyService(services)) {
      newErrors.services = 'Select at least one service, or the client shows in no module';
    }

    if (formData.cancellationDate && formData.registrationDate) {
      if (new Date(formData.cancellationDate) < new Date(formData.registrationDate)) {
        newErrors.cancellationDate = 'Cancellation date cannot be before registration date';
      }
    }

    if (formData.inactiveAtHand && formData.inactiveFrom && formData.registrationDate
      && formData.inactiveFrom < formData.registrationDate) {
      newErrors.inactiveFrom = 'Inactive from cannot be before the registration date';
    }

    if (formData.registrationType === 'Regular' && !formData.regularSubType) {
      newErrors.regularSubType = 'Please select Builder, Contractor or Normal';
    }

    if (formData.regularSubType === 'Builder' && !formData.builderItcType) {
      newErrors.builderItcType = 'Please select ITC type';
    }

    if (formData.builderItcType === 'PARTIAL_ITC') {
      if (!formData.commercialArea || parseFloat(formData.commercialArea) === 0) {
        newErrors.commercialArea = 'Commercial area is required for Partial ITC';
      }
      if (!formData.residentialArea || parseFloat(formData.residentialArea) === 0) {
        newErrors.residentialArea = 'Residential area is required for Partial ITC';
      }
    }

    // Validate effective from date when scheme changed
    if (schemeChanged) {
      if (!effectiveFromDate) {
        newErrors.effectiveFromDate = 'Effective From Date is required when changing scheme';
      } else if (formData.registrationDate && new Date(effectiveFromDate) < new Date(formData.registrationDate)) {
        newErrors.effectiveFromDate = 'Effective From Date cannot be before registration date';
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!validateForm()) {
      toast.error('Please fix the errors in the form.');
      return;
    }

    // If scheme changed, show confirmation dialog first
    if (schemeChanged) {
      setShowConfirmDialog(true);
      return;
    }

    await performSave();
  };

  /** A save refused because the client changed meanwhile: shows the latest, keeps what was typed. */
  const refuseChanged = async () => {
    await refreshFromSaved(true, null).catch(() => { /* the live refresh reads it again */ });
    toast.error(changedElsewhereMsg('this client'));
  };

  const performSave = async () => {
    setShowConfirmDialog(false);
    if (live.clash) {
      toast.error('Someone else changed the same details. Choose at the top of the page first: load the latest, or keep what you typed.');
      window.scrollTo({ top: 0 });
      return;
    }
    setIsSaving(true);

    try {
      const defaultTarget = formData.defaultTargetDate ? parseInt(formData.defaultTargetDate) : null;
      const otherTarget = formData.otherTargetDate ? parseInt(formData.otherTargetDate) : null;

      const gstPassword = cleanPortalPassword(formData.gstPassword);
      const pwProblem = portalPasswordProblem(gstPassword);
      if (pwProblem) {
        toast.error(pwProblem);
        setIsSaving(false);
        return;
      }

      // Every column the form holds; only those that differ from the row as
      // read are written, and only while the row still holds what was read.
      const wanted: Record<string, unknown> = {
        gstin: formData.gstin,
        name: formData.name,
        registration_type: formData.registrationType as 'Regular' | 'Composition' | 'Tax Deductor' | 'ISD',
        registration_date: formData.registrationDate,
        mobile: formData.mobile || null,
        email: formData.email || null,
        assigned_accountant: formData.assignedAccountant || null,
        selected_returns: formData.selectedReturns,
        gstr1_import_mode: formData.gstr1ImportMode,
        cancellation_date: formData.cancellationDate || null,
        registration_cancellation_date: formData.registrationCancellationDate || null,
        inactive_at_hand: formData.inactiveAtHand,
        // The date goes with the tick: unticking makes the client active again.
        inactive_from: formData.inactiveAtHand ? (formData.inactiveFrom || null) : null,
        notices_sync_excluded: formData.noticesSyncExcluded,
        // Service categories: each module lists only its own clients
        // (20261121100000). Notices & Litigation is notices_handled, the
        // switch Notices · Settings shows too.
        returns_filing: formData.serviceReturns,
        annual_return_assigned: formData.serviceAnnualReturn,
        notices_handled: formData.serviceNotices,
        liberal_2b_reconciliation: formData.liberal2BReconciliation,
        einvoice_applicable: formData.einvoiceExemption ? false : formData.einvoiceApplicable,
        einvoice_exemption: formData.einvoiceExemption || null,
        gst_user_id: formData.gstUserId.trim() || null,
        // The app-login password is not written here: a changed GST password
        // sets it below through staff_set_client_password (hashed, logged).
        regular_sub_type: formData.registrationType === 'Regular' ? formData.regularSubType : null,
        builder_itc_type: formData.regularSubType === 'Builder' ? formData.builderItcType : null,
        commercial_area: formData.builderItcType === 'PARTIAL_ITC' ? parseFloat(formData.commercialArea) || 0 : 0,
        residential_area: formData.builderItcType === 'PARTIAL_ITC' ? parseFloat(formData.residentialArea) || 0 : 0,
        target_date_group1: defaultTarget,
        target_date_group2: otherTarget,
      };
      const loadedRow = savedRow.current;
      const patch = changedColumns(loadedRow, wanted);
      const switchedMode = formData.liberal2BReconciliation !== originalLiberal.current;
      const newPassword = gstPassword && gstPassword !== originalGstPassword.current ? gstPassword : null;
      const extra: Record<string, unknown> = {
        // Who switched Strict / Liberal: sent only with a switch; the
        // database keeps the time and writes the log (migration 20261017100000).
        ...(switchedMode
          ? { liberal_changed_at: new Date().toISOString(), liberal_changed_by: user?.id ?? null, liberal_changed_by_name: user?.firstName || user?.email || null }
          : {}),
        ...(newPassword ? { gst_password: newPassword } : {}),
      };

      // Checked before the scheme history is written, so a refused save leaves no history behind.
      const { data: now, error: nowError } = await supabase.from('clients').select(CLIENT_COLUMNS as '*').eq('id', clientId!).maybeSingle();
      if (nowError) throw nowError;
      const nowRow = (now ?? {}) as unknown as Record<string, unknown>;
      const passwordMoved = gstPassword !== originalGstPassword.current
        && cleanPortalPassword(await readPortalPassword(clientId!)) !== originalGstPassword.current;
      if (!now || passwordMoved || Object.keys(patch).some((k) => !sameValue(nowRow[k], loadedRow[k]))) {
        await refuseChanged();
        return;
      }

      // If scheme changed, record it in history
      if (schemeChanged && effectiveFromDate) {
        const { error: historyError } = await supabase
          .from('client_scheme_history')
          .insert({
            client_id: clientId,
            old_scheme: originalRegType.current,
            new_scheme: formData.registrationType,
            effective_from_date: effectiveFromDate,
            changed_by: user?.id || null,
            notes: schemeChangeNotes || null,
          });

        if (historyError) {
          console.error('Error saving scheme history:', historyError);
          toast.error('Failed to record scheme change history');
          setIsSaving(false);
          return;
        }
      }

      if (!(await guardedUpdate('clients', { id: clientId! }, patch, loadedRow, extra))) {
        await refuseChanged();
        return;
      }
      savedEmail.current = formData.email || '';
      savedGstin.current = formData.gstin;
      savedName.current = formData.name;

      // A changed GST password is also the client's new app-login password
      // (the firm's arrangement), set the checked way. An unchanged one leaves
      // whatever password the client has, e.g. one set by e-mailed link.
      // keepResets: this is a portal-password change, not an answer to the
      // client, so a request waiting on the Dashboard stays there and a reset
      // link the client holds keeps working.
      // A cleared GST password: written to clients it would be ignored (a NULL
      // never clears the private table), so it is cleared there directly.
      if (!gstPassword && originalGstPassword.current && clientId) {
        try {
          await setPortalPassword(clientId, null);
          originalGstPassword.current = '';
        } catch (e) {
          toast.warning(`The GST password was not cleared: ${(e as Error).message}`);
        }
      }
      if (gstPassword && gstPassword !== originalGstPassword.current && user?.id && clientId) {
        try {
          await staffSetClientPassword(user.id, clientId, gstPassword, {
            note: 'GST password changed in Edit Client; app login set to match.',
            keepResets: true,
          });
        } catch (e) {
          toast.warning(`GST password saved, but the app login password was not changed: ${(e as Error).message}`);
        }
        originalGstPassword.current = gstPassword;
      }

      // Update filing_status target dates (only when they changed here)
      if (defaultTarget !== null && 'target_date_group1' in patch) {
        await supabase
          .from('filing_status')
          .update({ target_date: defaultTarget })
          .eq('client_id', clientId!)
          .in('return_type', ['GSTR-1', 'GSTR-1 (IFF)', 'GSTR-7', 'GSTR-6']);
      }

      if (otherTarget !== null && 'target_date_group2' in patch) {
        await supabase
          .from('filing_status')
          .update({ target_date: otherTarget })
          .eq('client_id', clientId!)
          .in('return_type', ['GSTR-3B', 'GSTR-3B (Q)', 'ITC-04', 'CMP-08']);
      }

      originalLiberal.current = formData.liberal2BReconciliation;
      toast.success(`${formData.name} has been successfully updated.`);
      navigate('/clients');
    } catch (error: any) {
      console.error('Error updating client:', error);
      toast.error('Failed to update client: ' + error.message);
    } finally {
      setIsSaving(false);
    }
  };

  // The section index (presentation only): the cards on the page, in order.
  const sectionIndex: { id: string; label: string }[] = [
    { id: 'sec-services', label: 'Services' },
    { id: 'sec-identity', label: 'Identity' },
    ...(formData.registrationType === 'Regular' ? [{ id: 'sec-subtype', label: 'Regular sub-type' }] : []),
    { id: 'sec-returns', label: 'Returns & filing' },
    { id: 'sec-contact', label: 'Contact & portal' },
    ...(clientId ? [{ id: 'sec-applogin', label: 'Client app login' }] : []),
    { id: 'sec-einvoice', label: 'E-invoicing' },
    { id: 'sec-flags', label: 'Status & visibility' },
    ...(clientId ? [{ id: 'sec-reminders', label: 'GST data reminders' }, { id: 'sec-turnover', label: 'Annual turnover' }] : []),
  ];

  // The Clients page hides Edit without add_edit_clients; the route is guarded too.
  if (!canAddEditClients()) return <Navigate to="/clients" replace />;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  // The phone: the groups as a settings list, each row showing its value; a group opens its own form part.
  const errorCount = Object.keys(errors).length;
  const phoneList = isPhoneLayout && !group ? (
    <>
      <ListGroup>
        {([
          ['services', [formData.serviceReturns && 'Returns', formData.serviceAnnualReturn && '9/9C', formData.serviceNotices && 'Notices'].filter(Boolean).join(', ') || 'None'],
          ['identity', [formData.registrationType, formData.regularSubType].filter(Boolean).join(' · ') || 'Not set'],
          ['returns', formData.selectedReturns.length ? formData.selectedReturns.join(', ') : 'None'],
          ['contact', formData.mobile || formData.email || 'Not set'],
          ['app', 'Login and password reset'],
          ['einvoice', formData.einvoiceExemption ? 'Exempt' : formData.einvoiceApplicable ? 'E-invoice client' : 'Off'],
          ['status', formData.inactiveAtHand ? 'Inactive at hand' : formData.noticesSyncExcluded ? 'Out of notices sync' : 'Active'],
          ['reminders', 'Per-client reminder settings'],
          ['turnover', 'By financial year'],
        ] as [PhoneGroup, string][]).map(([k, v]) => {
          const bad = Object.keys(errors).some((e) => GROUP_OF_ERROR[e] === k);
          return (
            <ListRow key={k} onClick={() => { setGroup(k); window.scrollTo({ top: 0 }); }} title={GROUP_TITLE[k]}
              sub={<span className={bad ? 'text-destructive' : undefined}>{bad ? 'Needs a fix' : v}</span>} />
          );
        })}
      </ListGroup>
      <p className="px-1 text-xs text-muted-foreground">Changes in every group are saved together by Save.</p>
    </>
  ) : null;

  return (
    <div className={cn(WS_PAGE, 'mx-auto max-w-6xl')}>
      {isPhoneLayout ? (
        <PhonePage title={group ? GROUP_TITLE[group] : formData.name || 'Edit client'}
          back={group ? true : `/clients?client=${clientId ?? ''}`}>
          {phoneList}
          {/* The bar sits outside PhonePage's own padding: the form below the frame leaves room for it. */}
          {(
            <ActionBar
              secondary={group ? { label: 'Done', onClick: () => navigate(-1) } : { label: 'Cancel', onClick: () => navigate(-1) }}
              primary={{ label: isSaving ? 'Saving' : errorCount ? `Save · ${errorCount} to fix` : 'Save', busy: isSaving,
                onClick: () => (document.getElementById('edit-client-form') as HTMLFormElement | null)?.requestSubmit() }} />
          )}
        </PhonePage>
      ) : null}
      {/* Header (the phone has its own bar) */}
      <PageHeader
        className="phone-hide"
        compact
        title="Edit client"
        subtitle={formData.name || 'Update client details'}
        icon={<UserCog />}
        back={
          <Button
            variant="ghost"
            size="icon"
            aria-label="Go back"
            className="h-8 w-8 shrink-0"
            onClick={() => navigate(-1)}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
        }
        actions={
          <>
            {formData.gstin && <Badge variant="outline" className="font-mono text-xs">{formData.gstin}</Badge>}
            {savedApproval.current === 'approved' && (
              <Badge variant="outline" className="border-success text-xs text-success-strong">Approved</Badge>
            )}
            {savedApproval.current === 'pending' && (
              <Badge variant="outline" className="border-warning text-xs text-warning"
                title="Only the person who added it and the Firm Admin can see this client until the Firm Admin approves it">
                Waiting for approval
              </Badge>
            )}
            {savedApproval.current === 'rejected' && (
              <Badge variant="outline" className="border-destructive text-xs text-destructive">Rejected</Badge>
            )}
          </>
        }
      />

      <ChangedElsewhere clash={live.clash} what="This client" fieldName={(k) => FIELD_NAME[k] ?? null} onLatest={live.takeLatest} onKeep={live.keepMine} />
      {gone && (
        <InfoBanner tone="error" lead="This client is no longer available.">
          It was deleted, or it is no longer one of the clients you can see. Changes cannot be saved.
        </InfoBanner>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[190px_minmax(0,1fr)]">
        {/* Section index (v3): jumps to each card; the form and its saves are unchanged. */}
        <nav aria-label="Sections" className="hidden lg:block">
          <ol className="sticky top-4 space-y-0.5 rounded-xl border bg-card p-2 shadow-sm">
            {sectionIndex.map((sec, i) => (
              <li key={sec.id}>
                <a
                  href={`#${sec.id}`}
                  onClick={(e) => { e.preventDefault(); document.getElementById(sec.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{i + 1}</span>
                  <span className="truncate">{sec.label}</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="min-w-0 space-y-3">
      <form id="edit-client-form" onSubmit={handleSubmit} className="space-y-3">
        <SectionCard className={grp('services')}
          title={<SecTitle id="sec-services" index={sectionIndex}>Services</SecTitle>}
          description="What the firm does for this client, in any combination. Each module lists only the clients ticked for it."
        >
          <ClientServiceCategories
            value={services}
            error={errors.services}
            onChange={(next) => setFormData(prev => ({
              ...prev,
              serviceReturns: next.returns,
              serviceAnnualReturn: next.annualReturn,
              serviceNotices: next.notices,
              // The database excludes a client from the notices sync when
              // Notices & Litigation goes off and includes it when it comes back
              // on (clients_notices_switches); show the same here.
              noticesSyncExcluded: next.notices === prev.serviceNotices ? prev.noticesSyncExcluded : !next.notices,
            }))}
          />
        </SectionCard>

        <SectionCard className={grp('identity')}
          title={<SecTitle id="sec-identity" index={sectionIndex}>Identity & registration</SecTitle>}
          description="Fields marked * are required. Changing the registration type asks for the date the new scheme applies from."
        >
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="gstin">GSTIN<Req /></Label>
              <Input
                id="gstin"
                value={formData.gstin}
                onChange={(e) => setFormData(prev => ({ ...prev, gstin: e.target.value.toUpperCase() }))}
                placeholder="e.g., 24AAQCS2345D1Z5"
                maxLength={15}
                className={errors.gstin ? 'border-destructive' : ''}
              />
              {errors.gstin && <p className="text-sm text-destructive">{errors.gstin}</p>}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="name">Client Name<Req /></Label>
              <Input
                id="name"
                value={formData.name}
                onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                placeholder="Enter client name"
                className={errors.name ? 'border-destructive' : ''}
              />
              {errors.name && <p className="text-sm text-destructive">{errors.name}</p>}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="registrationDate">Registration Date<Req /></Label>
              <Input
                id="registrationDate"
                type="date"
                value={formData.registrationDate}
                onChange={(e) => setFormData(prev => ({ ...prev, registrationDate: e.target.value }))}
                className={errors.registrationDate ? 'border-destructive' : ''}
              />
              {errors.registrationDate && <p className="text-sm text-destructive">{errors.registrationDate}</p>}
            </div>

            <div className="space-y-1.5">
              <Label>Registration Type<Req /></Label>
              <Select
                value={formData.registrationType}
                onValueChange={(value) => handleRegistrationTypeChange(value as RegistrationType)}
              >
                <SelectTrigger className={errors.registrationType ? 'border-destructive' : ''}>
                  <SelectValue placeholder="Select registration type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Regular">Regular</SelectItem>
                  <SelectItem value="Composition">Composition</SelectItem>
                  <SelectItem value="Tax Deductor">Tax Deductor</SelectItem>
                  <SelectItem value="ISD">ISD (Input Service Distributor)</SelectItem>
                  <SelectItem value="IFF">IFF (Invoice Furnishing Facility)</SelectItem>
                </SelectContent>
              </Select>
              {errors.registrationType && <p className="text-sm text-destructive">{errors.registrationType}</p>}
            </div>
          </div>

          {/* Scheme Change Section - shown only when registration type changes */}
          {schemeChanged && (
            <div className="space-y-3 rounded-md border border-warning/50 bg-warning/10 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
                <h4 className="text-sm font-semibold">Scheme Change Detected</h4>
              </div>
              <p className="text-sm text-foreground/80">
                You are changing the registration type from <strong>{originalRegType.current}</strong> to <strong>{formData.registrationType}</strong>. 
                Please specify an Effective From Date. Previous periods will stay under the old scheme. The new scheme will apply from this date onward.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="effectiveFromDate">Effective From Date<Req /></Label>
                  <Input
                    id="effectiveFromDate"
                    type="date"
                    value={effectiveFromDate}
                    onChange={(e) => setEffectiveFromDate(e.target.value)}
                    min={formData.registrationDate || undefined}
                    className={errors.effectiveFromDate ? 'border-destructive' : ''}
                  />
                  {errors.effectiveFromDate && <p className="text-sm text-destructive">{errors.effectiveFromDate}</p>}
                  <p className="text-xs text-muted-foreground">
                    Old scheme will apply to periods before this date. New scheme will apply from this date onward.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="schemeChangeNotes">Notes (Optional)</Label>
                  <Input
                    id="schemeChangeNotes"
                    value={schemeChangeNotes}
                    onChange={(e) => setSchemeChangeNotes(e.target.value)}
                    placeholder="Reason for scheme change..."
                  />
                </div>
              </div>
            </div>
          )}

          {/* Scheme History Toggle */}
          {schemeHistory.length > 0 && (
            <div className="space-y-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={WS_BTN}
                onClick={() => setShowHistory(!showHistory)}
              >
                <History className="h-3.5 w-3.5" />
                {showHistory ? 'Hide' : 'Show'} Scheme History ({schemeHistory.length})
              </Button>
              {showHistory && (
                <div className={cn(WS_TABLE_WRAP, 'max-h-72')}>
                  <table className={WS_TABLE}>
                    <thead>
                      <tr>
                        <th className={WS_TH}>Date</th>
                        <th className={WS_TH}>Old Scheme</th>
                        <th className={WS_TH}>New Scheme</th>
                        <th className={WS_TH}>Effective From</th>
                        <th className={WS_TH}>Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schemeHistory.map((h) => (
                        <tr key={h.id} className={WS_TR}>
                          <td className={cn(WS_TD, 'whitespace-nowrap tabular-nums')}>{format(new Date(h.changed_at), 'dd-MM-yyyy')}</td>
                          <td className={cn(WS_TD, 'whitespace-nowrap')}>{h.old_scheme}</td>
                          <td className={cn(WS_TD, 'whitespace-nowrap')}>{h.new_scheme}</td>
                          <td className={cn(WS_TD, 'whitespace-nowrap tabular-nums')}>{format(new Date(h.effective_from_date), 'dd-MM-yyyy')}</td>
                          <td className={cn(WS_TD, 'text-muted-foreground')}>{h.notes || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </SectionCard>

        {/* Builder/Normal Sub-Type for Regular Registration */}
        {formData.registrationType === 'Regular' && (
          <SectionCard className={grp('identity')}
            title={<SecTitle id="sec-subtype" index={sectionIndex}>Regular sub-type</SecTitle>}
            description="Builder, Contractor or Normal. Builders also choose how ITC is taken."
          >
            <div className="space-y-1.5">
              <Label>Regular Type<Req /></Label>
              <RadioGroup
                className="flex gap-4"
                value={formData.regularSubType}
                onValueChange={(value) => setFormData(prev => ({
                  ...prev,
                  regularSubType: value as 'Builder' | 'Contractor' | 'Normal',
                  builderItcType: '',
                  commercialArea: '',
                  residentialArea: ''
                }))}
              >
                {(['Builder', 'Contractor', 'Normal'] as const).map((option) => (
                  <label
                    key={option}
                    htmlFor={`regularSubType-${option}`}
                    className={`flex items-center gap-2 p-3 border rounded-lg cursor-pointer transition-colors ${
                      formData.regularSubType === option ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                    }`}
                  >
                    <RadioGroupItem value={option} id={`regularSubType-${option}`} />
                    <span className="text-sm font-normal">{option}</span>
                  </label>
                ))}
              </RadioGroup>
              {errors.regularSubType && <p className="text-sm text-destructive">{errors.regularSubType}</p>}
            </div>

            {/* Builder ITC Type Options */}
            {formData.regularSubType === 'Builder' && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label>ITC Type<Req /></Label>
                  <RadioGroup
                    className="flex gap-4 flex-wrap"
                    value={formData.builderItcType}
                    onValueChange={(value) => setFormData(prev => ({
                      ...prev,
                      builderItcType: value as 'NO_ITC' | 'CLAIM_ITC' | 'PARTIAL_ITC',
                      // Areas only apply to PARTIAL_ITC — clear them for the other two.
                      ...(value === 'PARTIAL_ITC' ? {} : { commercialArea: '', residentialArea: '' }),
                    }))}
                  >
                    {([
                      { value: 'NO_ITC', label: 'NO ITC' },
                      { value: 'CLAIM_ITC', label: 'CLAIM ITC' },
                      { value: 'PARTIAL_ITC', label: 'PARTIAL ITC' },
                    ] as const).map((option) => (
                      <label
                        key={option.value}
                        htmlFor={`builderItcType-${option.value}`}
                        className={`flex items-center gap-2 p-3 border rounded-lg cursor-pointer transition-colors ${
                          formData.builderItcType === option.value ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                        }`}
                      >
                        <RadioGroupItem value={option.value} id={`builderItcType-${option.value}`} />
                        <span className="text-sm font-normal">{option.label}</span>
                      </label>
                    ))}
                  </RadioGroup>
                  {errors.builderItcType && <p className="text-sm text-destructive">{errors.builderItcType}</p>}
                </div>

                {/* Commercial and Residential Area for Partial ITC */}
                {formData.builderItcType === 'PARTIAL_ITC' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t pt-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="commercialArea">Commercial Area<Req /></Label>
                      <Input
                        id="commercialArea"
                        type="number"
                        step="0.01"
                        value={formData.commercialArea}
                        onChange={(e) => setFormData(prev => ({ ...prev, commercialArea: e.target.value }))}
                        placeholder="e.g., 7863.59"
                        className={`[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${errors.commercialArea ? 'border-destructive' : ''}`}
                      />
                      {errors.commercialArea && <p className="text-sm text-destructive">{errors.commercialArea}</p>}
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="residentialArea">Residential Area<Req /></Label>
                      <Input
                        id="residentialArea"
                        type="number"
                        step="0.01"
                        value={formData.residentialArea}
                        onChange={(e) => setFormData(prev => ({ ...prev, residentialArea: e.target.value }))}
                        placeholder="e.g., 18928.52"
                        className={`[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${errors.residentialArea ? 'border-destructive' : ''}`}
                      />
                      {errors.residentialArea && <p className="text-sm text-destructive">{errors.residentialArea}</p>}
                    </div>
                    <p className="text-xs text-muted-foreground md:col-span-2">
                      Used for the carpet-area reversal under Rule 42 &amp; 43 (ITC Summary and GSTR-9). Once Builder projects exist, their carpet areas are used and these are only a fallback.
                    </p>
                  </div>
                )}
              </div>
            )}
          </SectionCard>
        )}

        <SectionCard className={grp('returns')}
          title={<SecTitle id="sec-returns" index={sectionIndex}>Returns & filing</SecTitle>}
        >
          {/* Return Types */}
          {formData.registrationType && (
            <div className="space-y-3">
              <Label>Select Return Types<Req /></Label>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                {availableReturns.map((returnType) => (
                  <div
                    key={returnType}
                    className="flex items-center space-x-2 p-3 border rounded-lg hover:bg-muted/50 transition-colors"
                  >
                    <Checkbox
                      id={returnType}
                      checked={formData.selectedReturns.includes(returnType)}
                      onCheckedChange={() => handleReturnToggle(returnType)}
                    />
                    <Label
                      htmlFor={returnType}
                      className="cursor-pointer font-normal"
                    >
                      {returnType}
                    </Label>
                  </div>
                ))}
              </div>
              {errors.returns && <p className="text-sm text-destructive">{errors.returns}</p>}
            </div>
          )}

          {formData.registrationType && formData.selectedReturns.some((r) => r === 'GSTR-1' || r === 'GSTR-1 (IFF)') && (
            <div className="space-y-3">
              <Label>GSTR-1 Import Mode</Label>
              {!canEditGstr1ImportMode() && (
                <p className="text-xs text-muted-foreground">
                  You don't have permission to change this — ask a manager to grant "GSTR-1 Import Mode" in User Control.
                </p>
              )}
              <RadioGroup
                value={formData.gstr1ImportMode}
                onValueChange={(v) => setFormData(prev => ({ ...prev, gstr1ImportMode: v as 'json' | 'manual' | 'json_manual' }))}
                disabled={!canEditGstr1ImportMode()}
                className="grid grid-cols-1 md:grid-cols-3 gap-3"
              >
                <label
                  htmlFor="gstr1ModeJson"
                  className={`flex items-start gap-2 p-3 border rounded-lg transition-colors ${
                    canEditGstr1ImportMode() ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                  } ${
                    formData.gstr1ImportMode === 'json' ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                  }`}
                >
                  <RadioGroupItem value="json" id="gstr1ModeJson" className="mt-0.5" />
                  <div>
                    <span className="text-sm font-normal block">JSON (from Tally)</span>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Client sends a GSTR-1 JSON export — import + portal upload buttons shown on the GSTR-1 page.
                    </p>
                  </div>
                </label>
                <label
                  htmlFor="gstr1ModeJsonManual"
                  className={`flex items-start gap-2 p-3 border rounded-lg transition-colors ${
                    canEditGstr1ImportMode() ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                  } ${
                    formData.gstr1ImportMode === 'json_manual' ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                  }`}
                >
                  <RadioGroupItem value="json_manual" id="gstr1ModeJsonManual" className="mt-0.5" />
                  <div>
                    <span className="text-sm font-normal block">JSON + Manual</span>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Client's JSON is imported/uploaded as usual, but every section (not just HSN/Documents) can
                      also be edited by hand on the GSTR-1 page.
                    </p>
                  </div>
                </label>
                <label
                  htmlFor="gstr1ModeManual"
                  className={`flex items-start gap-2 p-3 border rounded-lg transition-colors ${
                    canEditGstr1ImportMode() ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                  } ${
                    formData.gstr1ImportMode === 'manual' ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                  }`}
                >
                  <RadioGroupItem value="manual" id="gstr1ModeManual" className="mt-0.5" />
                  <div>
                    <span className="text-sm font-normal block">Manual (bills only)</span>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Client only sends bills — GSTR-1 is prepared outside this app. Import/Upload buttons are hidden.
                    </p>
                  </div>
                </label>
              </RadioGroup>
            </div>
          )}

          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="defaultTargetDate">Target Date (GSTR-1, GSTR-7, GSTR-6)</Label>
              <Input
                id="defaultTargetDate"
                type="number"
                min="1"
                max="30"
                value={formData.defaultTargetDate}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '') {
                    setFormData(prev => ({ ...prev, defaultTargetDate: '' }));
                  } else {
                    const num = parseInt(val) || 1;
                    const clamped = Math.min(30, Math.max(1, num));
                    setFormData(prev => ({ ...prev, defaultTargetDate: clamped.toString() }));
                  }
                }}
                placeholder="e.g., 11"
                className="[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />
              <p className="text-xs text-muted-foreground">Day 1-30 for GSTR-1, GSTR-7 & GSTR-6</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="otherTargetDate">Target Date (GSTR-3B, ITC-04, CMP-08)</Label>
              <Input
                id="otherTargetDate"
                type="number"
                min="1"
                max="30"
                value={formData.otherTargetDate}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '') {
                    setFormData(prev => ({ ...prev, otherTargetDate: '' }));
                  } else {
                    const num = parseInt(val) || 1;
                    const clamped = Math.min(30, Math.max(1, num));
                    setFormData(prev => ({ ...prev, otherTargetDate: clamped.toString() }));
                  }
                }}
                placeholder="e.g., 20"
                className="[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />
              <p className="text-xs text-muted-foreground">Day 1-30 for GSTR-3B, ITC-04 & CMP-08</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="assignedAccountant">Assigned Accountant</Label>
              <Input
                id="assignedAccountant"
                value={formData.assignedAccountant}
                onChange={(e) => setFormData(prev => ({ ...prev, assignedAccountant: e.target.value }))}
                placeholder="Accountant name"
              />
            </div>

            <div className="space-y-1.5">
              <Label>2B Reconciliation mode</Label>
              <label
                htmlFor="liberal2BReconciliation"
                className={`flex items-start gap-2 p-3 border rounded-lg transition-colors ${
                  canManage2BLiberalMode() ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                } ${formData.liberal2BReconciliation ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'}`}
              >
                <Checkbox
                  id="liberal2BReconciliation"
                  checked={formData.liberal2BReconciliation}
                  disabled={!canManage2BLiberalMode()}
                  onCheckedChange={(v) => setFormData(prev => ({ ...prev, liberal2BReconciliation: v === true }))}
                  className="mt-0.5"
                />
                <div>
                  <span className="text-sm font-normal block">Liberal — allow direct edits on 2B Reconciliation</span>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Default (unticked) is Strict: 2B Reconciliation is read-only, entries only go through Import 2B.
                    Tick to let staff edit this client's 2B Reconciliation directly, the way it worked before Import
                    2B — Import 2B stays available either way.
                    {!canManage2BLiberalMode() && ' Firm Admin / GST Manager only.'}
                  </p>
                </div>
              </label>
            </div>
          </div>
        </SectionCard>

        <SectionCard className={grp('contact')}
          title={<SecTitle id="sec-contact" index={sectionIndex}>Contact & portal login</SecTitle>}
          description="Portal login is optional. Changing the GST password here also sets it as this client's app login password."
        >
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="mobile">Mobile Number</Label>
              <Input
                id="mobile"
                type="tel"
                value={formData.mobile}
                onChange={(e) => setFormData(prev => ({ ...prev, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) }))}
                placeholder="10-digit mobile number"
                maxLength={10}
                className={errors.mobile ? 'border-destructive' : ''}
              />
              {errors.mobile && <p className="text-sm text-destructive">{errors.mobile}</p>}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="email">Email Address</Label>
              <Input
                id="email"
                type="email"
                value={formData.email}
                onChange={(e) => setFormData(prev => ({ ...prev, email: e.target.value }))}
                placeholder="client@example.com"
                className={errors.email ? 'border-destructive' : ''}
              />
              {errors.email && <p className="text-sm text-destructive">{errors.email}</p>}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gstUserId">GST User ID</Label>
              <Input
                id="gstUserId"
                value={formData.gstUserId}
                onChange={(e) => setFormData(prev => ({ ...prev, gstUserId: e.target.value }))}
                placeholder="Enter GST portal User ID"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gstPassword">GST Password</Label>
              <p className="text-xs text-muted-foreground">Used for the GST portal (extension). Changing it also sets the client's app login password; saving without a change leaves that alone.</p>
              <PasswordInput
                id="gstPassword"
                value={formData.gstPassword}
                onChange={(e) => setFormData(prev => ({ ...prev, gstPassword: e.target.value }))}
                placeholder="Enter GST portal Password"
              />
            </div>
          </div>
        </SectionCard>

        {clientId && (
          <div id="sec-applogin" className={cn('scroll-mt-4', grp('app'))}>
          <ClientAppLoginCard
            clientId={clientId}
            name={savedName.current}
            gstin={savedGstin.current}
            typedGstin={formData.gstin}
            email={savedEmail.current}
            typedEmail={formData.email}
          />
          </div>
        )}

        <SectionCard className={grp('einvoice')}
          title={<SecTitle id="sec-einvoice" index={sectionIndex}>E-invoicing</SecTitle>}
        >
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <EinvoiceClientFields
              applicable={formData.einvoiceApplicable}
              exemption={formData.einvoiceExemption}
              onChange={({ applicable, exemption }) =>
                setFormData(prev => ({ ...prev, einvoiceApplicable: applicable, einvoiceExemption: exemption }))}
            />
          </div>
          {clientId && <div className="mt-3"><EinvoiceAlertCard clientId={clientId} /></div>}
        </SectionCard>

        <SectionCard className={grp('status')}
          title={<SecTitle id="sec-flags" index={sectionIndex}>Status & visibility</SecTitle>}
          description="Dates and switches that take this client out of Filing Status or the notices sync."
        >
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="cancellationDate">GSTR 10 Date (Optional)</Label>
              <Input
                id="cancellationDate"
                type="date"
                value={formData.cancellationDate}
                onChange={(e) => setFormData(prev => ({ ...prev, cancellationDate: e.target.value }))}
                className={errors.cancellationDate ? 'border-destructive' : ''}
              />
              {errors.cancellationDate && <p className="text-sm text-destructive">{errors.cancellationDate}</p>}
              <p className="text-xs text-muted-foreground">
                If set, client will not appear in Filing Status after this date
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="registrationCancellationDate">Cancellation Date (Optional)</Label>
              <Input
                id="registrationCancellationDate"
                type="date"
                value={formData.registrationCancellationDate}
                onChange={(e) => setFormData(prev => ({ ...prev, registrationCancellationDate: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                Date on which the GST registration was cancelled. Informational only.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label>Inactive at hand</Label>
              <label
                htmlFor="inactiveAtHand"
                className={`flex items-start gap-2 p-3 border rounded-lg cursor-pointer transition-colors ${
                  formData.inactiveAtHand ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                }`}
              >
                <Checkbox
                  id="inactiveAtHand"
                  checked={formData.inactiveAtHand}
                  onCheckedChange={(v) => setFormData(prev => ({ ...prev, inactiveAtHand: v === true }))}
                  className="mt-0.5"
                />
                <div>
                  <span className="text-sm font-normal block">Mark client as inactive at hand</span>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    When ticked, this client will not appear in Filing Status. Untick to restore visibility.
                  </p>
                </div>
              </label>
              {formData.inactiveAtHand && (
                <div className="space-y-1.5 pt-1">
                  <Label htmlFor="inactiveFrom">Inactive from</Label>
                  <Input
                    id="inactiveFrom"
                    type="date"
                    value={formData.inactiveFrom}
                    onChange={(e) => setFormData(prev => ({ ...prev, inactiveFrom: e.target.value }))}
                    className={errors.inactiveFrom ? 'border-destructive' : ''}
                  />
                  {errors.inactiveFrom && <p className="text-sm text-destructive">{errors.inactiveFrom}</p>}
                  <p className="text-xs text-muted-foreground">
                    The first day the client is inactive. GSTR-9 / 9C of that year can still be prepared, covering only the months before it.
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label>Notices Dashboard</Label>
              <label
                htmlFor="noticesSyncExcluded"
                className={`flex items-start gap-2 p-3 border rounded-lg cursor-pointer transition-colors ${
                  formData.noticesSyncExcluded ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                }`}
              >
                <Checkbox
                  id="noticesSyncExcluded"
                  checked={formData.noticesSyncExcluded}
                  onCheckedChange={(v) => setFormData(prev => ({ ...prev, noticesSyncExcluded: v === true }))}
                  className="mt-0.5"
                />
                <div>
                  <span className="text-sm font-normal block">Exclude from Notices Dashboard sync</span>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    When ticked, this client is skipped by Notices Dashboard's "Sync All" and hidden from the Company List's notices sync selection. Untick to include it again.
                  </p>
                </div>
              </label>
            </div>
          </div>
        </SectionCard>

        {/* Submit Buttons (the phone has its ActionBar) */}
        <div className="phone-hide sticky bottom-0 z-20 flex flex-wrap items-center justify-end gap-2 rounded-md border bg-card/95 px-3 py-2 shadow-md backdrop-blur supports-[backdrop-filter]:bg-card/80">
          <span className="mr-auto text-xs text-muted-foreground">
            Saves the client. GST data reminders and annual turnover below save on their own.
          </span>
          <Button type="button" variant="outline" onClick={() => navigate(-1)}>
            Cancel
          </Button>
          <Button type="submit" className="flex items-center gap-2" disabled={isSaving}>
            {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {isSaving ? 'Saving...' : 'Save Changes'}
          </Button>
        </div>
      </form>


      {clientId && <div id="sec-reminders" className={cn('scroll-mt-4', grp('reminders'))}><ReminderSettingsCard clientId={clientId} /></div>}

      {clientId && <div id="sec-turnover" className={cn('scroll-mt-4', grp('turnover'))}><AnnualTurnoverCard clientId={clientId} /></div>}
      {/* Room for the phone's ActionBar under the last field. */}
      <div className="phone-only h-24" aria-hidden />
        </div>
      </div>

      {/* Scheme Change Confirmation Dialog */}
      <AlertDialog open={showConfirmDialog} onOpenChange={setShowConfirmDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Scheme Change</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                <p>You are about to change the registration scheme for <strong>{formData.name}</strong>. Please review the details below:</p>
                <div className="bg-muted rounded-lg p-4 space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Old Scheme:</span>
                    <span className="font-medium">{originalRegType.current}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">New Scheme:</span>
                    <span className="font-medium">{formData.registrationType}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Effective From:</span>
                    <span className="font-medium">{effectiveFromDate ? format(new Date(effectiveFromDate), 'dd-MM-yyyy') : '-'}</span>
                  </div>
                  {schemeChangeNotes && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Notes:</span>
                      <span className="font-medium">{schemeChangeNotes}</span>
                    </div>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Filing periods before the effective date will remain under <strong>{originalRegType.current}</strong>. 
                  Periods from the effective date onward will follow <strong>{formData.registrationType}</strong>. 
                  Past filed returns will not be affected.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={performSave}>
              Confirm & Save
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

/** A numbered section title (v3) that is also the section index's scroll target. */
const SecTitle: React.FC<{ id: string; index: { id: string }[]; children: React.ReactNode }> = ({ id, index, children }) => {
  const n = index.findIndex((s) => s.id === id) + 1;
  return (
    <span id={id} className="flex scroll-mt-4 items-center gap-2">
      {n > 0 && (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{n}</span>
      )}
      {children}
    </span>
  );
};

export default EditClientPage;
