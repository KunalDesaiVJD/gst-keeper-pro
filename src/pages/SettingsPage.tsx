import React, { useState, useEffect, useCallback } from 'react';
import { isFirmAdminLevel, isGstManagerLevel } from '@/lib/staffLevels';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useDevice } from '@/lib/device';
import { getRoleLabel } from '@/components/layout/Sidebar';
import SettingsPhone, { type SettingsView } from '@/pages/phone/admin/SettingsPhone';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/gstr9/badge';
import { SectionCard } from '@/components/gstr9/ui';
import AssistantSettings from '@/components/assistant/AssistantSettings';
import FirmProfileSettings from '@/components/settings/FirmProfileSettings';
import { HelperCaptchaKeyCard } from '@/components/settings/HelperCaptchaKeyCard';
import { WS_PAGE } from '@/components/workspace/theme';
import { InfoBanner } from '@/components/page';
import { PageHeader } from '@/components/layout/PageHeader';
import { Settings, Lock, Users, AlertCircle, Check, X, Loader2, Database, Shield, Mail, Sparkles, Building2, SlidersHorizontal, MonitorDown, ChevronRight } from 'lucide-react';
import ManageMastersPage from '@/pages/ManageMastersPage';
import UserControlPage, { USER_CONTROL_TABS, type UserControlTab } from '@/pages/UserControlPage';
import RemindersPage from '@/pages/RemindersPage';
import { toast } from 'sonner';
import { useLiveChanges } from '@/lib/live/useLive';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';

interface PasswordResetRequest {
  id: string;
  user_id: string;
  requested_by_name: string;
  requested_at: string;
  status: string;
}

interface Employee {
  id: string;
  user_id: string;
  first_name: string;
  role: string;
}

/** Small red asterisk marking a required field. */
const RequiredMark: React.FC = () => (
  <span className="text-destructive" aria-hidden="true">
    {' '}
    *
  </span>
);

const SettingsPage: React.FC = () => {
  const { user, can, canManageEmployees, canManagePositions, isStaffRole } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { isPhoneLayout } = useDevice();

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  // Employee password reset state
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const [employeeNewPassword, setEmployeeNewPassword] = useState('');
  const [isResettingEmployee, setIsResettingEmployee] = useState(false);

  // Reset requests state
  const [resetRequests, setResetRequests] = useState<PasswordResetRequest[]>([]);
  const [isLoadingRequests, setIsLoadingRequests] = useState(false);

  // `quiet` (both): another person's change; a failed read is thrown so it is tried again.
  const fetchEmployees = useCallback(async (quiet = false) => {
    try {
      const { data: profiles, error: pErr } = await supabase
        .from('profiles')
        .select('id, user_id, first_name');

      const { data: roles, error: rErr } = await supabase
        .from('user_roles')
        .select('user_id, role');

      if (quiet && (pErr || rErr)) throw pErr || rErr;
      if (profiles && roles) {
        const employeeList = profiles
          .map(profile => {
            const userRole = roles.find(r => r.user_id === profile.user_id);
            return {
              id: profile.id,
              user_id: profile.user_id,
              first_name: profile.first_name,
              role: userRole?.role || 'employee',
            };
          })
          .filter(e => !isFirmAdminLevel(e.role) && e.role !== 'client');

        setEmployees(employeeList);
      }
    } catch (error) {
      if (quiet) throw error;
      console.error('Error fetching employees:', error);
    }
  }, []);

  const fetchResetRequests = useCallback(async (quiet = false) => {
    if (!quiet) setIsLoadingRequests(true);
    try {
      const { data, error } = await supabase
        .from('password_reset_requests')
        .select('*')
        .eq('status', 'pending')
        .order('requested_at', { ascending: false });

      if (error) throw error;
      // Staff requests only: a client's request is handled on the Dashboard
      // (Reset password), where every staff member can act on it.
      const ids = [...new Set((data || []).map((r) => r.user_id))];
      const { data: clientRows, error: cErr } = ids.length
        ? await supabase.from('clients').select('id').in('id', ids)
        : { data: [] as { id: string }[], error: null };
      if (quiet && cErr) throw cErr;
      const clientIds = new Set((clientRows || []).map((c) => c.id));
      setResetRequests((data || []).filter((r) => !clientIds.has(r.user_id)));
    } catch (error) {
      if (quiet) throw error;
      console.error('Error fetching reset requests:', error);
    } finally {
      setIsLoadingRequests(false);
    }
  }, []);

  useEffect(() => {
    if (canManageEmployees()) {
      fetchEmployees();
      fetchResetRequests();
    }
  }, [canManageEmployees, fetchEmployees, fetchResetRequests]);

  const staffManager = canManageEmployees();
  useLiveChanges(['profiles', 'user_roles'], { enabled: staffManager, minGapMs: 5000 }, () => fetchEmployees(true));
  useLiveChanges(['password_reset_requests'], { enabled: staffManager }, () => fetchResetRequests(true));

  const handleChangeOwnPassword = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!currentPassword) {
      toast.error('Please enter your current password.');
      return;
    }

    if (newPassword.length < 8) {
      toast.error('New password must be at least 8 characters long.');
      return;
    }

    if (newPassword !== confirmPassword) {
      toast.error('New passwords do not match.');
      return;
    }

    setIsChangingPassword(true);

    try {
      // Verify current password first by re-authenticating
      if (!user) {
        toast.error('No user session found.');
        return;
      }

      // The database checks the current password before changing it.
      const { error } = await supabase.rpc('staff_set_password', {
        p_actor_id: user.id,
        p_target_user_id: user.id,
        p_new_password: newPassword,
        p_current_password: currentPassword,
      });

      if (error) {
        toast.error(error.message);
        return;
      }

      toast.success('Your password has been updated successfully.');

      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error) {
      console.error('Error changing password:', error);
      toast.error('Failed to change password.');
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleResetEmployeePassword = async () => {
    if (!selectedEmployee) {
      toast.error('Please select an employee to reset their password.');
      return;
    }

    if (employeeNewPassword.length < 8) {
      toast.error('Password must be at least 8 characters long.');
      return;
    }

    setIsResettingEmployee(true);

    try {
      const employee = employees.find(e => e.user_id === selectedEmployee);
      if (employee) {
        // Use the SECURITY DEFINER function to reset password
        // The database checks the caller may reset this account's password.
        const { error } = await supabase.rpc('staff_set_password', {
          p_actor_id: user?.id ?? '',
          p_target_user_id: selectedEmployee,
          p_new_password: employeeNewPassword,
        });

        if (error) {
          console.error('Error resetting password:', error);
          toast.error(error.message || 'Failed to reset password.');
          return;
        }

        toast.success(
          `Password has been reset for ${employee.first_name}. They can now login with the new password.`
        );

        setSelectedEmployee('');
        setEmployeeNewPassword('');
      }
    } catch (error) {
      console.error('Error resetting password:', error);
      toast.error('Failed to reset password.');
    } finally {
      setIsResettingEmployee(false);
    }
  };

  const handleResolveRequest = async (request: PasswordResetRequest, action: 'approve' | 'reject') => {
    try {
      if (action === 'approve') {
        // Set employee as selected for password reset
        setSelectedEmployee(request.user_id);
        toast.info(`Please enter a new password for ${request.requested_by_name}.`);
      }

      // Update request status
      await supabase
        .from('password_reset_requests')
        .update({
          status: action === 'approve' ? 'approved' : 'rejected',
          resolved_at: new Date().toISOString(),
        })
        .eq('id', request.id);

      fetchResetRequests();

      if (action === 'reject') {
        toast.success(
          `Password reset request from ${request.requested_by_name} has been rejected.`
        );
      }
    } catch (error) {
      console.error('Error resolving request:', error);
    }
  };

  // Inline validation feedback
  const newPasswordTooShort = newPassword.length > 0 && newPassword.length < 8;
  const confirmMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const employeePasswordTooShort =
    employeeNewPassword.length > 0 && employeeNewPassword.length < 8;

  if (isPhoneLayout) {
    const v = searchParams.get('view');
    const view: SettingsView = v === 'account' || v === 'passwords' || v === 'firm' || v === 'assistant' || v === 'helper' ? v : 'home';
    return (
      <SettingsPhone
        view={view}
        onView={(next) => setSearchParams(next && next !== 'home' ? { view: next } : {})}
        staff={isStaffRole()}
        user={user ? { firstName: user.firstName, email: user.email, roleLabel: getRoleLabel(user.role) } : null}
        show={{
          passwords: canManageEmployees(), employees: canManageEmployees(), userControl: canManagePositions(),
          masters: isStaffRole(), reminders: isStaffRole(), controls: isStaffRole(), assistant: isStaffRole(),
          firm: can('manage_firm_settings'), helper: can('helper_captcha_key_manage'),
          security: canManagePositions() && can('view_signin_security'),
        }}
        current={currentPassword} onCurrent={setCurrentPassword}
        next={newPassword} onNext={setNewPassword}
        again={confirmPassword} onAgain={setConfirmPassword}
        changing={isChangingPassword}
        onChangePassword={() => void handleChangeOwnPassword({ preventDefault: () => undefined } as unknown as React.FormEvent)}
        employees={employees} requests={resetRequests}
        onResolve={(r, a) => void handleResolveRequest(r, a)}
        resetFor={selectedEmployee} onResetFor={setSelectedEmployee}
        resetPassword={employeeNewPassword} onResetPassword={setEmployeeNewPassword}
        resetting={isResettingEmployee} onReset={() => void handleResetEmployeePassword()}
        firmCard={<FirmProfileSettings />}
        assistantCard={<AssistantSettings />}
        helperCard={<HelperCaptchaKeyCard />}
      />
    );
  }

  // One left section list (v3): User control's sub-tabs nest under it, so
  // there are no tabs inside tabs. Every item keeps the check its tab had.
  const showEmployees = canManageEmployees();
  const showUserControl = canManagePositions();
  const staff = isStaffRole();
  const showFirm = can('manage_firm_settings');
  const showHelper = can('helper_captcha_key_manage');
  const ucItems = USER_CONTROL_TABS.filter((t) => t.key !== 'security' || can('view_signin_security'));
  const groups: NavGroup[] = [
    { label: 'Your account', items: [{ key: 'password' as const, label: 'My password', icon: <Lock /> }] },
    {
      label: 'Staff',
      items: [
        ...(showEmployees ? [{ key: 'employees' as const, label: 'Employee passwords', icon: <Users /> }] : []),
        ...(showUserControl ? [{ key: 'user-control' as const, label: 'User control', icon: <Shield /> }] : []),
      ],
    },
    {
      label: 'Working data',
      items: staff ? [
        { key: 'masters' as const, label: 'Masters', icon: <Database /> },
        { key: 'templates' as const, label: 'GST reminders', icon: <Mail /> },
      ] : [],
    },
    {
      label: 'Firm',
      items: [
        ...(showFirm ? [{ key: 'firm' as const, label: 'Firm profile', icon: <Building2 /> }] : []),
        ...(staff ? [{ key: 'assistant' as const, label: 'AI assistant', icon: <Sparkles /> }] : []),
        ...(showHelper ? [{ key: 'helper' as const, label: 'Helper', icon: <MonitorDown /> }] : []),
      ],
    },
  ].filter((g) => g.items.length > 0);
  const visible = new Set<Section>(groups.flatMap((g) => g.items.map((it) => it.key)));

  // ?tab=<section> (and &uc=<sub-tab> under User control) opens a section;
  // anything not shown to this user falls back to My password.
  const asked = searchParams.get('tab') as Section | null;
  const section: Section = asked && visible.has(asked) ? asked : 'password';
  const askedUc = searchParams.get('uc') as UserControlTab | null;
  const ucTab: UserControlTab = askedUc && ucItems.some((t) => t.key === askedUc) ? askedUc : 'people';
  const open = (next: Section, uc?: UserControlTab) => {
    const p = new URLSearchParams();
    if (next !== 'password') p.set('tab', next);
    if (next === 'user-control' && uc && uc !== 'people') p.set('uc', uc);
    setSearchParams(p, { replace: true });
  };
  const sectionLabel = groups.flatMap((g) => g.items).find((it) => it.key === section)?.label ?? 'My password';
  const showNav = visible.size > 1 || staff;

  const body = (
    <>
      {section === 'firm' && showFirm && <FirmProfileSettings />}

      {section === 'helper' && showHelper && <HelperCaptchaKeyCard />}

      {section === 'assistant' && staff && <AssistantSettings />}

      {section === 'password' && (
        <SectionCard
          className="max-w-3xl"
          title="Change my password"
          description="You will use it at your next sign-in."
        >
          <form onSubmit={handleChangeOwnPassword} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2 sm:max-w-[calc(50%-0.5rem)]">
                <Label htmlFor="currentPassword">
                  Current Password
                  <RequiredMark />
                </Label>
                <PasswordInput
                  id="currentPassword"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Enter current password"
                  autoComplete="current-password"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="newPassword">
                  New Password
                  <RequiredMark />
                </Label>
                <PasswordInput
                  id="newPassword"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  autoComplete="new-password"
                  aria-invalid={newPasswordTooShort}
                  aria-describedby={newPasswordTooShort ? 'newPassword-error' : undefined}
                  className={cn(
                    newPasswordTooShort && 'border-destructive focus-visible:ring-destructive'
                  )}
                />
                {newPasswordTooShort && (
                  <p id="newPassword-error" className="text-xs text-destructive">
                    Password must be at least 8 characters long.
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="confirmPassword">
                  Confirm New Password
                  <RequiredMark />
                </Label>
                <PasswordInput
                  id="confirmPassword"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  autoComplete="new-password"
                  aria-invalid={confirmMismatch}
                  aria-describedby={confirmMismatch ? 'confirmPassword-error' : undefined}
                  className={cn(
                    confirmMismatch && 'border-destructive focus-visible:ring-destructive'
                  )}
                />
                {confirmMismatch && (
                  <p id="confirmPassword-error" className="text-xs text-destructive">
                    Passwords do not match.
                  </p>
                )}
              </div>
            </div>

            <Button type="submit" disabled={isChangingPassword}>
              {isChangingPassword ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Changing…
                </>
              ) : (
                <>
                  <Lock className="mr-2 h-4 w-4" />
                  Change Password
                </>
              )}
            </Button>
          </form>
        </SectionCard>
      )}

      {section === 'employees' && showEmployees && (
        <div className="max-w-3xl space-y-3">
          <InfoBanner lead="Client passwords">are reset from Clients, on the client's row menu.</InfoBanner>

          {/* Password Reset Requests */}
          {resetRequests.length > 0 && (
            <SectionCard
              className="border-warning/50"
              title={
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-warning" />
                  Pending Password Reset Requests
                  <Badge variant="warning">{resetRequests.length}</Badge>
                </span>
              }
              description="Employees who have requested password resets"
            >
              <div className="space-y-2">
                {resetRequests.map((request) => (
                  <div
                    key={request.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2"
                  >
                    <div>
                      <p className="font-medium">{request.requested_by_name}</p>
                      <p className="text-sm text-muted-foreground">
                        Requested: {new Date(request.requested_at).toLocaleString()}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleResolveRequest(request, 'approve')}
                      >
                        <Check className="h-4 w-4 mr-1" />
                        Reset
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Reject password reset request from ${request.requested_by_name}`}
                        onClick={() => handleResolveRequest(request, 'reject')}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </SectionCard>
          )}

          {/* Reset Employee Password */}
          <SectionCard
            title="Reset an employee's password"
            description="Sets a new password for one staff member. They use it at their next sign-in."
          >
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="employeeSelect">
                    Employee
                    <RequiredMark />
                  </Label>
                  <Select value={selectedEmployee} onValueChange={setSelectedEmployee}>
                    <SelectTrigger id="employeeSelect">
                      <SelectValue placeholder="Choose an employee..." />
                    </SelectTrigger>
                    <SelectContent>
                      {employees.map((emp) => (
                        <SelectItem key={emp.user_id} value={emp.user_id}>
                          <div className="flex items-center gap-2">
                            <span>{emp.first_name}</span>
                            <Badge variant="secondary" className="text-xs">
                              {isGstManagerLevel(emp.role) ? 'GST Manager' : 'Employee'}
                            </Badge>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="employeeNewPassword">
                    New Password
                    <RequiredMark />
                  </Label>
                  <PasswordInput
                    id="employeeNewPassword"
                    value={employeeNewPassword}
                    onChange={(e) => setEmployeeNewPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    autoComplete="new-password"
                    aria-invalid={employeePasswordTooShort}
                    aria-describedby={
                      employeePasswordTooShort ? 'employeeNewPassword-error' : undefined
                    }
                    className={cn(
                      employeePasswordTooShort &&
                        'border-destructive focus-visible:ring-destructive'
                    )}
                  />
                  {employeePasswordTooShort && (
                    <p id="employeeNewPassword-error" className="text-xs text-destructive">
                      Password must be at least 8 characters long.
                    </p>
                  )}
                </div>
              </div>

              <Button onClick={handleResetEmployeePassword} disabled={isResettingEmployee}>
                {isResettingEmployee ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Resetting…
                  </>
                ) : (
                  <>
                    <Lock className="mr-2 h-4 w-4" />
                    Reset Password
                  </>
                )}
              </Button>
            </div>
          </SectionCard>
        </div>
      )}

      {section === 'user-control' && showUserControl && (
        <UserControlPage embedded tab={ucTab} onTabChange={(t) => open('user-control', t)} />
      )}

      {section === 'masters' && staff && <ManageMastersPage embedded />}

      {section === 'templates' && staff && <RemindersPage embedded />}
    </>
  );

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Settings"
        subtitle={showNav ? sectionLabel : 'Manage your account'}
        icon={<Settings />}
      />

      {showNav ? (
        <div className="grid items-start gap-4 lg:grid-cols-[228px_minmax(0,1fr)] lg:gap-5">
          <nav aria-label="Settings sections" className="rounded-xl border bg-card p-2 shadow-sm lg:sticky lg:top-4">
            <div className="flex flex-wrap gap-1 lg:flex-col lg:flex-nowrap lg:gap-0">
              {groups.map((g) => (
                <React.Fragment key={g.label}>
                  <div className="hidden px-2.5 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground lg:block">
                    {g.label}
                  </div>
                  {g.items.map((it) => (
                    <React.Fragment key={it.key}>
                      <NavButton active={section === it.key} icon={it.icon} onClick={() => open(it.key)}>
                        {it.label}
                      </NavButton>
                      {it.key === 'user-control' && section === 'user-control' && (
                        <div className="my-1 hidden flex-col gap-px border-l pl-2 lg:ml-[18px] lg:flex">
                          {ucItems.map((t) => (
                            <button
                              key={t.key}
                              type="button"
                              aria-current={ucTab === t.key ? 'page' : undefined}
                              onClick={() => open('user-control', t.key)}
                              className={cn(
                                'flex h-[30px] items-center rounded-md px-2.5 text-left text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                                ucTab === t.key && 'bg-primary/10 font-semibold text-primary hover:bg-primary/10 hover:text-primary',
                              )}
                            >
                              {t.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </React.Fragment>
                  ))}
                  {g.label === 'Firm' && staff && (
                    // Controls is its own page (/controls); the item opens it.
                    <NavButton icon={<SlidersHorizontal />} onClick={() => navigate('/controls')} trailing={<ChevronRight className="ml-auto h-3.5 w-3.5 opacity-60" />}>
                      Controls
                    </NavButton>
                  )}
                </React.Fragment>
              ))}
            </div>
            {/* Narrow screens: User control's sub-tabs as a wrapped row under the list. */}
            {section === 'user-control' && (
              <div className="mt-2 flex flex-wrap gap-1 border-t pt-2 lg:hidden">
                {ucItems.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    aria-current={ucTab === t.key ? 'page' : undefined}
                    onClick={() => open('user-control', t.key)}
                    className={cn(
                      'flex h-8 items-center rounded-md px-2.5 text-[13px] font-medium text-muted-foreground hover:bg-muted',
                      ucTab === t.key && 'bg-primary/10 font-semibold text-primary',
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}
          </nav>
          <div className="min-w-0 space-y-3">{body}</div>
        </div>
      ) : (
        body
      )}
    </div>
  );
};

type Section = 'password' | 'employees' | 'user-control' | 'masters' | 'templates' | 'firm' | 'assistant' | 'helper';
interface NavGroup { label: string; items: { key: Section; label: string; icon: React.ReactNode }[] }

/** One item of the Settings section list (navy when open). */
const NavButton: React.FC<{
  active?: boolean;
  icon: React.ReactNode;
  onClick: () => void;
  trailing?: React.ReactNode;
  children: React.ReactNode;
}> = ({ active, icon, onClick, trailing, children }) => (
  <button
    type="button"
    aria-current={active ? 'page' : undefined}
    onClick={onClick}
    className={cn(
      'flex h-9 items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 text-left text-[13.5px] font-medium text-foreground/80 transition-colors hover:bg-muted hover:text-foreground',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      active && 'bg-primary text-primary-foreground shadow-sm hover:bg-primary hover:text-primary-foreground',
    )}
  >
    <span className="flex shrink-0 [&>svg]:h-4 [&>svg]:w-4">{icon}</span>
    {children}
    {trailing}
  </button>
);

export default SettingsPage;
