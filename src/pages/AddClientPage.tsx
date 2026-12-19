import React, { useState, useMemo, useEffect } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { ClientServiceCategories, hasAnyService, type ClientServices } from '@/components/clients/ClientServiceCategories';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { PasswordInput } from '@/components/ui/password-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowLeft, Check, Save, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertCircle, Loader2 } from 'lucide-react';
import { RegistrationType, ReturnType, RETURN_TYPES_BY_REGISTRATION, QUARTERLY_RETURN_TYPES, isQuarterEndMonth } from '@/types';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { mockPasswords } from '@/data/mockData';
import ClientCredentialsSection from '@/components/clients/ClientCredentialsSection';
import { EinvoiceClientFields } from '@/components/clients/EinvoiceClientFields';
import BulkAddClientsDialog from '@/components/clients/BulkAddClientsDialog';
import { PageHeader } from '@/components/layout/PageHeader';
import { InfoBanner } from '@/components/page';
import { cn } from '@/lib/utils';
import { cleanPortalPassword, portalPasswordProblem } from '@/lib/portalPassword';
import { useDevice } from '@/lib/device';
import { ActionBar, DeskOnlyNote, PhonePage, Stepper } from '@/components/phone';

/** The phone's three steps (Phase 1, board PCoAddClient) and which errors sit on each. */
const PHONE_STEPS = ['GSTIN', 'Returns', 'Contacts'];
const STEP_OF_ERROR: Record<string, number> = {
  services: 0, gstin: 0, name: 0,
  registrationType: 1, regularSubType: 1, builderItcType: 1, commercialArea: 1, residentialArea: 1, returns: 1, assignedAccountant: 1,
  mobile: 2, email: 2,
};

/** Consistent required-field marker used across the Add / Edit client forms. */
const Req: React.FC = () => (
  <>
    <span className="text-destructive" aria-hidden="true"> *</span>
    <span className="sr-only"> (required)</span>
  </>
);

const AddClientPage: React.FC = () => {
  const navigate = useNavigate();
  const { canEditGstr1ImportMode, canAddClients } = useAuth();
  const [isSaving, setIsSaving] = useState(false);
  const { isPhoneLayout } = useDevice();
  const [step, setStep] = useState(0);
  /** On the phone only the current step's parts show (the fields stay mounted, so nothing typed is lost); undefined on the desktop. */
  const phoneHide = (n: number) => (isPhoneLayout && step !== n ? 'hidden' : undefined);

  // Service categories (20261121100000): a new client files returns unless unticked.
  const [services, setServices] = useState<ClientServices>({ returns: true, annualReturn: false, notices: true });
  const [formData, setFormData] = useState({
    gstin: '',
    name: '',
    registrationType: '' as RegistrationType | '',
    registrationDate: '', // Optional - defaults to today if empty
    mobile: '',
    email: '',
    assignedAccountant: '',
    defaultTargetDate: '', // Optional - for GSTR-1, GSTR-7
    otherTargetDate: '', // Optional - for GSTR-3B, ITC-04
    selectedReturns: [] as ReturnType[],
    gstr1ImportMode: 'json' as 'json' | 'manual' | 'json_manual', // How this client's GSTR-1 is prepared
    cancellationDate: '', // Optional — labeled "GSTR 10 Date" in UI
    registrationCancellationDate: '', // Optional — actual registration cancellation date
    inactiveAtHand: false, // Optional — hides client from Filing Status when true
    inactiveFrom: '',
    einvoiceApplicable: false, // E-invoice client (IRN on B2B invoices / notes / exports)
    einvoiceExemption: '', // EINVOICE_EXEMPTIONS value, '' = none
    gstUserId: '', // GST Portal User ID
    gstPassword: '', // GST Portal Password
    // Builder bifurcation for Regular type
    regularSubType: '' as '' | 'Builder' | 'Contractor' | 'Normal',
    builderItcType: '' as '' | 'NO_ITC' | 'CLAIM_ITC' | 'PARTIAL_ITC',
    commercialArea: '',
    residentialArea: '',
  });

  const [clientCredentials, setClientCredentials] = useState<{ userId: string; password: string } | null>(null);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [gstinWarning, setGstinWarning] = useState<string | null>(null);
  const [isCheckingGstin, setIsCheckingGstin] = useState(false);

  // A save refused for errors opens the first step that holds one (phone).
  useEffect(() => {
    if (!isPhoneLayout) return;
    const steps = Object.keys(errors).map((k) => STEP_OF_ERROR[k]).filter((n) => n !== undefined);
    if (steps.length) setStep(Math.min(...steps));
  }, [errors, isPhoneLayout]);

  // Check for duplicate GSTIN
  const checkDuplicateGstin = async (gstin: string) => {
    if (gstin.length !== 15) {
      setGstinWarning(null);
      return;
    }
    
    setIsCheckingGstin(true);
    try {
      const { data, error } = await supabase
        .from('clients')
        .select('id, name')
        .eq('gstin', gstin)
        .maybeSingle();
      
      if (error) {
        console.error('Error checking GSTIN:', error);
        setGstinWarning(null);
      } else if (data) {
        setGstinWarning(`This GSTIN already exists for client: ${data.name}`);
      } else {
        setGstinWarning(null);
      }
    } catch (err) {
      console.error('Error checking GSTIN:', err);
      setGstinWarning(null);
    } finally {
      setIsCheckingGstin(false);
    }
  };

  // Get available returns based on registration type
  const availableReturns = useMemo(() => {
    if (!formData.registrationType) return [];
    return RETURN_TYPES_BY_REGISTRATION[formData.registrationType as RegistrationType] || [];
  }, [formData.registrationType]);

  // Reset selected returns when registration type changes
  const handleRegistrationTypeChange = (value: RegistrationType) => {
    setFormData(prev => ({
      ...prev,
      registrationType: value,
      selectedReturns: [], // Reset returns when type changes
      // Reset builder-related fields when registration type changes
      regularSubType: value === 'Regular' ? prev.regularSubType : '',
      builderItcType: value === 'Regular' ? prev.builderItcType : '',
      commercialArea: '',
      residentialArea: '',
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
      // Skip GSTIN format validation for Tax Deductor
      newErrors.gstin = 'Invalid GSTIN format';
    }

    if (!formData.name.trim()) {
      newErrors.name = 'Client name is required';
    }

    if (!formData.registrationType) {
      newErrors.registrationType = 'Registration type is required';
    }

    // Registration date is now optional - no validation needed

    if (!formData.assignedAccountant.trim()) {
      newErrors.assignedAccountant = 'Assigned accountant is required';
    }

    if (!formData.mobile) {
      newErrors.mobile = 'Mobile number is required';
    } else if (!/^[0-9]{10}$/.test(formData.mobile)) {
      newErrors.mobile = 'Mobile must be 10 digits';
    }

    if (!formData.email) {
      newErrors.email = 'Email is required';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
      newErrors.email = 'Invalid email format';
    }

    if (formData.selectedReturns.length === 0) {
      newErrors.returns = 'Select at least one return type';
    }

    if (!hasAnyService(services)) {
      newErrors.services = 'Select at least one service, or the client shows in no module';
    }

    // Validate builder fields for Regular type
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

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleCredentialsGenerated = (userId: string, password: string) => {
    setClientCredentials({ userId, password });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!validateForm()) {
      toast.error('Please fix the errors in the form.');
      return;
    }
    const gstPassword = cleanPortalPassword(formData.gstPassword);
    const pwProblem = portalPasswordProblem(gstPassword);
    if (pwProblem) {
      toast.error(pwProblem);
      return;
    }

    setIsSaving(true);

    try {
      // Use today's date if registration date is not provided
      const effectiveRegDate = formData.registrationDate || new Date().toISOString().split('T')[0];
      
      const { data: clientData, error } = await supabase
        .from('clients')
        .insert([{
          gstin: formData.gstin,
          name: formData.name,
          registration_type: formData.registrationType as 'Regular' | 'Composition' | 'Tax Deductor' | 'ISD' | 'IFF',
          registration_date: effectiveRegDate,
          mobile: formData.mobile || null,
          email: formData.email || null,
          assigned_accountant: formData.assignedAccountant || null,
          selected_returns: formData.selectedReturns,
          gstr1_import_mode: formData.gstr1ImportMode,
          client_user_id: clientCredentials?.userId || null,
          cancellation_date: formData.cancellationDate || null,
          registration_cancellation_date: formData.registrationCancellationDate || null,
          inactive_at_hand: formData.inactiveAtHand,
          inactive_from: formData.inactiveAtHand ? (formData.inactiveFrom || null) : null,
          returns_filing: services.returns,
          annual_return_assigned: services.annualReturn,
          notices_handled: services.notices,
          // A client the firm does not handle notices for is not synced either
          // (what clients_notices_switches does on a later switch).
          ...(services.notices ? {} : { notices_sync_excluded: true }),
          einvoice_applicable: formData.einvoiceExemption ? false : formData.einvoiceApplicable,
          einvoice_exemption: formData.einvoiceExemption || null,
          gst_user_id: formData.gstUserId.trim() || null,
          gst_password: gstPassword || null,
          // Single client password: the app login uses the same value as the GST
          // portal password so one change works everywhere. Falls back to the
          // GSTIN when no GST password is entered.
          client_password: gstPassword || formData.gstin,
          is_first_login: true,
          regular_sub_type: formData.registrationType === 'Regular' ? formData.regularSubType : null,
          builder_itc_type: formData.regularSubType === 'Builder' ? formData.builderItcType : null,
          commercial_area: formData.builderItcType === 'PARTIAL_ITC' ? parseFloat(formData.commercialArea) || 0 : 0,
          residential_area: formData.builderItcType === 'PARTIAL_ITC' ? parseFloat(formData.residentialArea) || 0 : 0,
          target_date_group1: formData.defaultTargetDate ? parseInt(formData.defaultTargetDate) : null,
          target_date_group2: formData.otherTargetDate ? parseInt(formData.otherTargetDate) : null,
        }])
        // Named columns: the login hash is not readable (20261206140000).
        .select('id, approval_status')
        .single();

      if (error) throw error;

      // Create filing status records for all selected returns from registration date
      if (clientData) {
        const regDate = new Date(effectiveRegDate);
        const now = new Date();
        const filingRecords: any[] = [];
        
        // Generate months from registration date to current month
        let currentDate = new Date(regDate.getFullYear(), regDate.getMonth(), 1);
        while (currentDate <= now) {
          const periodMonth = `${String(currentDate.getMonth() + 1).padStart(2, '0')}/${currentDate.getFullYear()}`;
          const currentMonthNum = currentDate.getMonth() + 1;
          
          for (const returnType of formData.selectedReturns) {
            // Check if this is a quarterly return - only create for quarter end months
            const isQuarterlyReturn = QUARTERLY_RETURN_TYPES.includes(returnType);
            if (isQuarterlyReturn && !isQuarterEndMonth(currentMonthNum)) {
              continue; // Skip non-quarter-end months for quarterly returns
            }
            
            // Determine target date based on return type and user input
            let targetDate: number | null = null;
            if (returnType === 'GSTR-1' || returnType === 'GSTR-7' || returnType === 'GSTR-6' || returnType === 'GSTR-1 (IFF)') {
              targetDate = formData.defaultTargetDate ? parseInt(formData.defaultTargetDate) : null;
            } else if (returnType === 'GSTR-3B' || returnType === 'ITC-04' || returnType === 'CMP-08' || returnType === 'GSTR-3B (Q)') {
              targetDate = formData.otherTargetDate ? parseInt(formData.otherTargetDate) : null;
            }
            
            filingRecords.push({
              client_id: clientData.id,
              return_type: returnType,
              period_month: periodMonth,
              status: 'Data Pending',
              target_date: targetDate,
            });
          }
          
          currentDate.setMonth(currentDate.getMonth() + 1);
        }
        
        if (filingRecords.length > 0) {
          await supabase.from('filing_status').insert(filingRecords);
        }
      }

      // If credentials were generated, add to mock passwords for client login
      if (clientCredentials) {
        mockPasswords[clientCredentials.userId] = clientCredentials.password;
      }

      if (clientData?.approval_status === 'pending') {
        // Anyone but the Firm Admin adds a client for approval (20261211100000).
        toast.success(`${formData.name} has been added and sent to the Firm Admin for approval.`, {
          description: 'Until it is approved, only you and the Firm Admin can see it or work on it.',
        });
      } else {
        toast.success(`${formData.name} has been successfully added.`);
      }
      navigate('/clients');
    } catch (error: any) {
      console.error('Error adding client:', error);
      toast.error('Failed to add client: ' + error.message);
    } finally {
      setIsSaving(false);
    }
  };

  // The checklist rail (presentation only): the required fields of validateForm, read from the form state.
  const checklist: { key: string; label: string; done: boolean; note: string }[] = [
    { key: 'services', label: 'Services', done: hasAnyService(services),
      note: [services.returns && 'Returns', services.annualReturn && 'GSTR-9 / 9C', services.notices && 'Notices'].filter(Boolean).join(', ') || 'Tick at least one' },
    { key: 'gstin', label: 'GSTIN',
      done: formData.gstin.length === 15 && (formData.registrationType === 'Tax Deductor' || validateGSTIN(formData.gstin)) && !gstinWarning,
      note: !formData.gstin ? 'Not entered' : gstinWarning ? 'Already on record'
        : formData.gstin.length !== 15 ? `${formData.gstin.length} of 15 characters`
          : formData.registrationType !== 'Tax Deductor' && !validateGSTIN(formData.gstin) ? 'Invalid format' : 'Valid format' },
    { key: 'name', label: 'Client name', done: !!formData.name.trim(), note: formData.name.trim() ? 'Entered' : 'Not entered' },
    { key: 'regType', label: 'Registration type', done: !!formData.registrationType, note: formData.registrationType || 'Not chosen' },
    ...(formData.registrationType === 'Regular' ? [{ key: 'subType', label: 'Regular type', done: !!formData.regularSubType, note: formData.regularSubType || 'Builder, Contractor or Normal' }] : []),
    ...(formData.regularSubType === 'Builder' ? [{ key: 'itc', label: 'ITC type', done: !!formData.builderItcType, note: formData.builderItcType ? formData.builderItcType.replace('_', ' ') : 'Not chosen' }] : []),
    ...(formData.builderItcType === 'PARTIAL_ITC' ? [{
      key: 'areas', label: 'Commercial and residential area',
      done: !!formData.commercialArea && parseFloat(formData.commercialArea) !== 0 && !!formData.residentialArea && parseFloat(formData.residentialArea) !== 0,
      note: 'Needed for Partial ITC',
    }] : []),
    { key: 'returns', label: 'Return types', done: formData.selectedReturns.length > 0,
      note: formData.selectedReturns.length ? formData.selectedReturns.join(', ') : formData.registrationType ? 'Select at least one' : 'After the registration type' },
    { key: 'accountant', label: 'Assigned accountant', done: !!formData.assignedAccountant.trim(), note: formData.assignedAccountant.trim() ? 'Entered' : 'Not entered' },
    { key: 'mobile', label: 'Mobile', done: /^[0-9]{10}$/.test(formData.mobile), note: !formData.mobile ? 'Not entered' : /^[0-9]{10}$/.test(formData.mobile) ? 'Entered' : '10 digits' },
    { key: 'email', label: 'E-mail', done: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email), note: !formData.email ? 'Not entered' : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email) ? 'Entered' : 'Invalid format' },
  ];
  const checklistDone = checklist.filter((c) => c.done).length;

  // The Clients page hides Add without add_edit_clients; the route is guarded too.
  if (!canAddClients()) return <Navigate to="/clients" replace />;

  const formEl = (
      <form id="add-client-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-w-0 space-y-4">
            <FormSection n={1} title="Services" description="What the firm does for this client, in any combination" className={phoneHide(0)}>
          {isPhoneLayout ? <DeskOnlyNote kind="pull" fact="No GSTIN lookup on the phone: type the name. The GSTIN is checked as you type." /> : null}
          <div className="space-y-2">
            <Label>Services<Req /></Label>
            <ClientServiceCategories value={services} onChange={setServices} error={errors.services} />
          </div>
            </FormSection>

            <FormSection n={2} title="Identity & registration" description="GSTIN and name as on the registration certificate">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className={cn('space-y-2', phoneHide(0))}>
            <Label htmlFor="gstin">GSTIN<Req /></Label>
            <div className="relative">
              <Input
                id="gstin"
                value={formData.gstin}
                onChange={(e) => {
                  const newGstin = e.target.value.toUpperCase();
                  setFormData(prev => ({ ...prev, gstin: newGstin }));
                  checkDuplicateGstin(newGstin);
                }}
                placeholder="e.g., 24AAQCS2345D1Z5"
                maxLength={15}
                className={errors.gstin || gstinWarning ? 'border-destructive' : ''}
              />
              {isCheckingGstin && (
                <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
              )}
            </div>
            {errors.gstin && <p className="text-sm text-destructive">{errors.gstin}</p>}
            {gstinWarning && (
              <Alert variant="destructive" className="py-2">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription className="text-sm">
                  {gstinWarning}
                </AlertDescription>
              </Alert>
            )}
          </div>

          <div className={cn('space-y-2', phoneHide(0))}>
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

          <div className={cn('space-y-2', phoneHide(0))}>
            <Label htmlFor="registrationDate">Registration Date</Label>
            <Input
              id="registrationDate"
              type="date"
              value={formData.registrationDate}
              onChange={(e) => setFormData(prev => ({ ...prev, registrationDate: e.target.value }))}
            />
            <p className="text-xs text-muted-foreground">
              Optional. If blank, today's date will be used for filing start month.
            </p>
          </div>

          <div className={cn('space-y-2', phoneHide(1))}>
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

          {formData.registrationType === 'Regular' && (
            <div className={cn('space-y-4 border rounded-lg p-4 bg-muted/30', phoneHide(1))}>
              <div className="space-y-2">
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
                  <div className="space-y-2">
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
                      <div className="space-y-2">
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
                      <div className="space-y-2">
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
            </div>
          )}
            </FormSection>

            <FormSection n={3} title="Returns & filing" description="Which returns the firm files, its own target days and when filing stops" className={phoneHide(1)}>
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
              <p className="text-xs text-muted-foreground">
                {formData.registrationType === 'Regular' && 'Regular taxpayers can file GSTR-1, GSTR-3B, and ITC-04'}
                {formData.registrationType === 'Composition' && 'Composition dealers file CMP-08 quarterly'}
                {formData.registrationType === 'Tax Deductor' && 'Tax Deductors file GSTR-7 monthly'}
                {formData.registrationType === 'ISD' && 'Input Service Distributors file GSTR-6 monthly'}
                {formData.registrationType === 'IFF' && 'IFF: GSTR-1 (IFF) monthly, GSTR-3B (Q) quarterly (last month of quarter)'}
              </p>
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

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Target Date (GSTR-1, GSTR-7, GSTR-6) */}
            <div className="space-y-2">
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

            {/* Target Date (GSTR-3B, ITC-04, CMP-08) */}
            <div className="space-y-2">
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
          </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="assignedAccountant">Assigned Accountant<Req /></Label>
                <Input
                  id="assignedAccountant"
                  value={formData.assignedAccountant}
                  onChange={(e) => setFormData(prev => ({ ...prev, assignedAccountant: e.target.value }))}
                  placeholder="Accountant name"
                  className={errors.assignedAccountant ? 'border-destructive' : ''}
                />
                {errors.assignedAccountant && <p className="text-sm text-destructive">{errors.assignedAccountant}</p>}
              </div>

              <div className="space-y-2">
                <Label htmlFor="cancellationDate">GSTR 10 Date (Optional)</Label>
                <Input
                  id="cancellationDate"
                  type="date"
                  value={formData.cancellationDate}
                  onChange={(e) => setFormData(prev => ({ ...prev, cancellationDate: e.target.value }))}
                />
                <p className="text-xs text-muted-foreground">Optional. Filing stops after this date.</p>
              </div>

              <div className="space-y-2">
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

              <div className="space-y-2">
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
                    />
                    <p className="text-xs text-muted-foreground">
                      The first day the client is inactive. GSTR-9 / 9C of that year can still be prepared, covering only the months before it.
                    </p>
                  </div>
                )}
              </div>
              </div>
            </FormSection>

            <FormSection n={4} title="E-invoicing" description="IRN on B2B invoices, notes and exports" className={phoneHide(1)}>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <EinvoiceClientFields
                applicable={formData.einvoiceApplicable}
                exemption={formData.einvoiceExemption}
                onChange={({ applicable, exemption }) =>
                  setFormData(prev => ({ ...prev, einvoiceApplicable: applicable, einvoiceExemption: exemption }))}
              />
              </div>
            </FormSection>

            <FormSection n={5} title="Contact & portal login" description="Portal login is optional" className={phoneHide(2)}>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="mobile">Mobile Number<Req /></Label>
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

              <div className="space-y-2">
                <Label htmlFor="email">Email Address<Req /></Label>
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
              </div>
              <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
                <div>
                  <h4 className="text-sm font-medium">GST Portal Credentials</h4>
                  <p className="text-xs text-muted-foreground">Optional. Enter the client's GST portal login details.</p>
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="gstUserId">GST User ID</Label>
                <Input
                  id="gstUserId"
                  value={formData.gstUserId}
                  onChange={(e) => setFormData(prev => ({ ...prev, gstUserId: e.target.value }))}
                  placeholder="Enter GST portal User ID"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="gstPassword">GST Password</Label>
                <p className="text-xs text-muted-foreground">Used for the GST portal (extension) and this client's app login.</p>
                <PasswordInput
                  id="gstPassword"
                  value={formData.gstPassword}
                  onChange={(e) => setFormData(prev => ({ ...prev, gstPassword: e.target.value }))}
                  placeholder="Enter GST portal Password"
                />
              </div>
                </div>
              </div>

          {formData.gstin.length === 15 && (
            <ClientCredentialsSection
              gstin={formData.gstin}
              onCredentialsGenerated={handleCredentialsGenerated}
            />
          )}
            </FormSection>
          </div>

          {/* Checklist rail: what is still missing, read from the form as typed (the same rules Add client checks). */}
          <aside className={cn('lg:sticky lg:top-4 lg:self-start', isPhoneLayout && 'hidden')}>
            <Card>
              <CardContent className="space-y-3 p-4">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Before you add</h3>
                  <p className="text-xs text-muted-foreground">Required fields, checked as you type</p>
                </div>
                <ul className="space-y-2">
                  {checklist.map((item) => (
                    <li key={item.key} className="flex items-start gap-2 text-sm">
                      <span
                        className={cn(
                          'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full',
                          item.done ? 'bg-success/15 text-success-strong' : 'border border-muted-foreground/40 text-transparent',
                        )}
                        aria-hidden="true"
                      >
                        <Check className="h-3 w-3" />
                      </span>
                      <span className="min-w-0">
                        <span className={cn('block font-medium', item.done ? 'text-foreground' : 'text-muted-foreground')}>{item.label}</span>
                        <span className="block truncate text-xs text-muted-foreground">{item.note}</span>
                      </span>
                      <span className="sr-only">{item.done ? '(done)' : '(missing)'}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </aside>
        </div>

        {/* Save bar (the phone has its ActionBar) */}
        <div className={cn('sticky bottom-0 z-30 flex flex-wrap items-center gap-2 rounded-xl border bg-card px-4 py-2.5 shadow-md', isPhoneLayout && 'hidden')}>
          <span className="mr-auto text-sm text-muted-foreground">
            New client · {checklistDone} of {checklist.length} required fields filled
          </span>
          <Button type="button" variant="outline" onClick={() => navigate(-1)}>
            Cancel
          </Button>
          <Button type="submit" className="flex items-center gap-2" disabled={isSaving}>
            {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {isSaving ? 'Adding...' : 'Add Client'}
          </Button>
        </div>
      </form>
  );

  if (isPhoneLayout) {
    const last = step === PHONE_STEPS.length - 1;
    return (
      <PhonePage title="Add client" back="/clients"
        actionBar={(
          <ActionBar
            secondary={step > 0 ? { label: 'Back', onClick: () => setStep(step - 1) } : undefined}
            primary={last
              ? { label: isSaving ? 'Saving' : 'Save client', busy: isSaving, onClick: () => (document.getElementById('add-client-form') as HTMLFormElement | null)?.requestSubmit() }
              : { label: 'Next', onClick: () => { setStep(step + 1); window.scrollTo({ top: 0 }); } }} />
        )}>
        <Stepper steps={PHONE_STEPS} current={step} />
        {formEl}
        <p className="px-1 text-xs text-muted-foreground">A client added by anyone but the Firm Admin waits for approval; until then only you and the Firm Admin see it.</p>
      </PhonePage>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4 animate-fade-in">
      <PageHeader
        compact
        title="Add client"
        subtitle="New client record"
        icon={<UserPlus />}
        back={
          <Button variant="ghost" size="icon" aria-label="Go back" className="h-8 w-8 shrink-0" onClick={() => navigate(-1)}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
        }
        actions={<BulkAddClientsDialog onSuccess={() => navigate('/clients')} />}
      />

      <InfoBanner lead="New clients wait for approval.">
        A client added by anyone but the Firm Admin is saved as pending; until the Firm Admin approves it, only you and the Firm Admin can see it or work on it.
      </InfoBanner>

      {formEl}
    </div>
  );
};

/** One numbered section card of the Add client form (v3). */
const FormSection: React.FC<{ n: number; title: string; description?: string; className?: string; children: React.ReactNode }> = ({ n, title, description, className, children }) => (
  <Card className={className}>
    <CardHeader className="flex flex-row items-start gap-3 space-y-0 pb-4">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">{n}</span>
      <div className="min-w-0">
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </div>
    </CardHeader>
    <CardContent className="space-y-6">{children}</CardContent>
  </Card>
);

export default AddClientPage;
