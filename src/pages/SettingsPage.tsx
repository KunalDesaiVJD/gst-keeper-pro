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
import { TAB_LIST_CLASS, TAB_TRIGGER_CLASS } from '@/components/gstr9/reco/StepTabs';
import { WS_PAGE } from '@/components/workspace/theme';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/layout/PageHeader';
import { Settings, Lock, Users, AlertCircle, Check, X, Loader2, Database, Shield, Mail, Sparkles, Building2, SlidersHorizontal, MonitorDown } from 'lucide-react';
import ManageMastersPage from '@/pages/ManageMastersPage';
import UserControlPage from '@/pages/UserControlPage';
import RemindersPage from '@/pages/RemindersPage';
import { toast } from 'sonner';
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
  const { isPhoneLayout } = useDevice();
  const [params, setParams] = useSearchParams();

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

  const fetchEmployees = useCallback(async () => {
    try {
      const { data: profiles } = await supabase
        .from('profiles')
        .select('id, user_id, first_name');

      const { data: roles } = await supabase
        .from('user_roles')
        .select('user_id, role');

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
      console.error('Error fetching employees:', error);
    }
  }, []);

  const fetchResetRequests = useCallback(async () => {
    setIsLoadingRequests(true);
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
      const { data: clientRows } = ids.length
        ? await supabase.from('clients').select('id').in('id', ids)
        : { data: [] as { id: string }[] };
      const clientIds = new Set((clientRows || []).map((c) => c.id));
      setResetRequests((data || []).filter((r) => !clientIds.has(r.user_id)));
    } catch (error) {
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
    const v = params.get('view');
    const view: SettingsView = v === 'account' || v === 'passwords' || v === 'firm' || v === 'assistant' || v === 'helper' ? v : 'home';
    return (
      <SettingsPhone
        view={view}
        onView={(next) => setParams(next && next !== 'home' ? { view: next } : {})}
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

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Settings"
        subtitle="Manage your account and system settings"
        icon={<Settings />}
      />

      <Tabs defaultValue="password" className="space-y-3">
        <TabsList className={TAB_LIST_CLASS}>
          <TabsTrigger value="password" className={TAB_TRIGGER_CLASS}>
            <Lock className="h-4 w-4" />
            My Password
          </TabsTrigger>
          {canManageEmployees() && (
            <TabsTrigger value="employees" className={TAB_TRIGGER_CLASS}>
              <Users className="h-4 w-4" />
              Employee Passwords
            </TabsTrigger>
          )}
          {canManagePositions() && (
            <TabsTrigger value="user-control" className={TAB_TRIGGER_CLASS}>
              <Shield className="h-4 w-4" />
              User Control
            </TabsTrigger>
          )}
          {isStaffRole() && (
            <TabsTrigger value="masters" className={TAB_TRIGGER_CLASS}>
              <Database className="h-4 w-4" />
              Masters
            </TabsTrigger>
          )}
          {isStaffRole() && (
            <TabsTrigger value="templates" className={TAB_TRIGGER_CLASS}>
              <Mail className="h-4 w-4" />
              GST Reminders
            </TabsTrigger>
          )}
          {can('manage_firm_settings') && (
            <TabsTrigger value="firm" className={TAB_TRIGGER_CLASS}>
              <Building2 className="h-4 w-4" />
              Firm profile
            </TabsTrigger>
          )}
          {isStaffRole() && (
            <TabsTrigger value="assistant" className={TAB_TRIGGER_CLASS}>
              <Sparkles className="h-4 w-4" />
              AI Assistant
            </TabsTrigger>
          )}
          {can('helper_captcha_key_manage') && (
            <TabsTrigger value="helper" className={TAB_TRIGGER_CLASS}>
              <MonitorDown className="h-4 w-4" />
              Helper
            </TabsTrigger>
          )}
          {isStaffRole() && (
            // Controls is its own page (/controls); the tab opens it.
            <button type="button" className={cn('inline-flex items-center justify-center whitespace-nowrap rounded-sm', TAB_TRIGGER_CLASS)} onClick={() => navigate('/controls')}>
              <SlidersHorizontal className="h-4 w-4" />
              Controls
            </button>
          )}
        </TabsList>

        {can('manage_firm_settings') && (
          <TabsContent value="firm">
            <FirmProfileSettings />
          </TabsContent>
        )}

        {can('helper_captcha_key_manage') && (
          <TabsContent value="helper">
            <HelperCaptchaKeyCard />
          </TabsContent>
        )}

        {isStaffRole() && (
          <TabsContent value="assistant">
            <AssistantSettings />
          </TabsContent>
        )}

        <TabsContent value="password">
          <SectionCard
            className="max-w-2xl"
            title="Change My Password"
            description="Update your account password"
          >
              <form onSubmit={handleChangeOwnPassword} className="space-y-4 max-w-md">
                <div className="space-y-2">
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
        </TabsContent>

        {canManageEmployees() && (
          <TabsContent value="employees" className="space-y-3">
            {/* Password Reset Requests */}
            {resetRequests.length > 0 && (
              <SectionCard
                className="max-w-2xl border-warning/50"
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
                        className="flex items-center justify-between rounded-md border bg-muted/30 px-3 py-2"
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
              className="max-w-2xl"
              title="Reset Employee Password"
              description="Select an employee and set a new password for them"
            >
                <div className="space-y-4 max-w-md">
                  <div className="space-y-2">
                    <Label htmlFor="employeeSelect">
                      Select Employee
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
          </TabsContent>
        )}

        {canManagePositions() && (
          <TabsContent value="user-control">
            <UserControlPage embedded />
          </TabsContent>
        )}

        {isStaffRole() && (
          <TabsContent value="masters">
            <ManageMastersPage embedded />
          </TabsContent>
        )}

        {isStaffRole() && (
          <TabsContent value="templates">
            <RemindersPage embedded />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
};

export default SettingsPage;
