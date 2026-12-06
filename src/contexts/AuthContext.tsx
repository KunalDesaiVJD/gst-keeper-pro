import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';
import { Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { sessionsEndedAt } from '@/lib/staffLevels';
import { setChangeLogActor } from '@/lib/changeLogHeaders';
import { toast } from 'sonner';
import { moduleForPath, opensEveryScreen, type ModuleKey } from '@/lib/permissionCatalog';

type UserRole = 'superadmin' | 'firm_admin' | 'gst_manager' | 'employee' | 'client';

interface UserPermissions {
  manage_employees: boolean;
  unlock_sheets: boolean;
  view_version_history: boolean;
  /** Change history: who changed what on the GST working pages (gst_change_log). */
  view_change_history: boolean;
  add_edit_clients: boolean;
  delete_clients: boolean;
  edit_filing_status: boolean;
  export_data: boolean;
  delete_2b_rows: boolean;
  manage_rcm_masters: boolean;
  edit_update_sheet: boolean;
  import_excel: boolean;
  manual_override: boolean;
  /**
   * Lets an EMPLOYEE raise an advance set-off override request. It never
   * grants the power to approve one — approval is gst_manager/Firm Admin only,
   * with no row-level grant (see canApproveAdvanceOverride).
   */
  override_advance_setoff: boolean;
  /** Add and edit receipt vouchers and set-off legs in the Advance Register. */
  manage_advance_register: boolean;
  // Builder module
  manage_builder_projects: boolean;
  manage_builder_units: boolean;
  enter_builder_receipts: boolean;
  post_bu_event: boolean;
  post_builder_adjustments: boolean;
  approve_fsi_consent: boolean;
  view_builder_reports: boolean;
  edit_gstr1_import_mode: boolean;
  edit_notice_status: boolean;
  delete_return_data: boolean;
  work_2b_import: boolean;
  clear_data: boolean;
  send_client_emails: boolean;
  manage_email_templates: boolean;
  override_bu_agreement: boolean;
  // Screens (permissionCatalog.ts SCREEN_KEYS); none held = every screen.
  module_clients: boolean;
  module_2b: boolean;
  module_itc: boolean;
  module_rcm: boolean;
  module_update_sheet: boolean;
  module_gstr1: boolean;
  module_gstr3b: boolean;
  module_filing_status: boolean;
  module_annual_return: boolean;
  module_advances: boolean;
  module_builder: boolean;
  module_notices: boolean;
  module_reports: boolean;
  module_assistant: boolean;
}

const DEFAULT_PERMISSIONS: UserPermissions = {
  manage_employees: false,
  unlock_sheets: false,
  view_version_history: false,
  view_change_history: false,
  add_edit_clients: false,
  delete_clients: false,
  edit_filing_status: false,
  export_data: false,
  delete_2b_rows: false,
  manage_rcm_masters: false,
  edit_update_sheet: false,
  import_excel: false,
  manual_override: false,
  override_advance_setoff: false,
  manage_advance_register: false,
  manage_builder_projects: false,
  manage_builder_units: false,
  enter_builder_receipts: false,
  post_bu_event: false,
  post_builder_adjustments: false,
  approve_fsi_consent: false,
  view_builder_reports: false,
  edit_gstr1_import_mode: false,
  edit_notice_status: false,
  delete_return_data: false,
  work_2b_import: false,
  clear_data: false,
  send_client_emails: false,
  manage_email_templates: false,
  override_bu_agreement: false,
  module_clients: false,
  module_2b: false,
  module_itc: false,
  module_rcm: false,
  module_update_sheet: false,
  module_gstr1: false,
  module_gstr3b: false,
  module_filing_status: false,
  module_annual_return: false,
  module_advances: false,
  module_builder: false,
  module_notices: false,
  module_reports: false,
  module_assistant: false,
};

interface AppUser {
  id: string;
  email: string;
  firstName: string;
  role: UserRole;
  userId: string;
  permissions: UserPermissions;
  /**
   * Staff: profiles.sessions_ended_at as it stood when this sign-in began
   * (null: never ended). When the server's value moves past it, someone
   * ended this person's sessions (Dashboard → User Management → Log out):
   * the sign-in is over. Undefined on a sign-in saved before this existed.
   */
  sessionsEndedAt?: string | null;
}

interface AuthContextType {
  user: AppUser | null;
  session: Session | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (identifier: string, password: string) => Promise<{ success: boolean; isFirstLogin?: boolean }>;
  logout: () => Promise<void>;
  completeFirstLogin: (newPassword: string) => Promise<boolean>;
  isStaffRole: () => boolean;
  canManageEmployees: () => boolean;
  canUnlockSheets: () => boolean;
  canViewVersionHistory: () => boolean;
  /** Change history page and the History buttons (Firm Admin, GST Manager, or the key). */
  canViewChangeHistory: () => boolean;
  canResetPasswords: () => boolean;
  /** Set a client's app-login password or e-mail them a reset link: every staff member. */
  canResetClientPasswords: () => boolean;
  /** Switch notice alerts between off / preview / live (outward-facing e-mail). */
  canManageNoticeAlerts: () => boolean;
  /** Approve a reply draft in partner review (Firm Admin / GST manager). */
  canApproveNoticeReplies: () => boolean;
  canAddEditClients: () => boolean;
  canDeleteClients: () => boolean;
  canEditFilingStatus: () => boolean;
  canExportData: () => boolean;
  canDelete2BRows: () => boolean;
  canManageRCMMasters: () => boolean;
  canEditUpdateSheet: () => boolean;
  canImportExcel: () => boolean;
  canManualOverride: () => boolean;
  canRequestAdvanceOverride: () => boolean;
  canApproveAdvanceOverride: () => boolean;
  canManageAdvanceRegister: () => boolean;
  canManage2BLiberalMode: () => boolean;
  canManageBuilderProjects: () => boolean;
  canManageBuilderUnits: () => boolean;
  canEnterBuilderReceipts: () => boolean;
  canPostBuEvent: () => boolean;
  canPostBuilderAdjustments: () => boolean;
  canApproveFsiConsent: () => boolean;
  canViewBuilderReports: () => boolean;
  canEditGstr1ImportMode: () => boolean;
  canEditNoticeStatus: () => boolean;
  /** Delete a period's GSTR-1 data / GST Running Update rows. */
  canDeleteReturnData: () => boolean;
  /** Import 2B: import or pull 2B; the Import 2B saves that change the 2B Reconciliation ledger (each such save writes through by itself, as Post did; the database refuses them without it); bring a month's ledger up to date. Saves that leave the ledger as it is are open to all staff. */
  canWork2BImport: () => boolean;
  /** Clear Data on 2B / ITC / RCM / Suspended Reco. */
  canClearData: () => boolean;
  /** Send reminders and e-invoice threshold letters to clients. */
  canSendClientEmails: () => boolean;
  /** Edit e-mail templates and switch reminder rules. */
  canManageEmailTemplates: () => boolean;
  /** Positions and who holds them. Role only (GST Manager, Firm Admin). */
  canManagePositions: () => boolean;
  /** Give or take away the GST Manager level: the Firm Admin only (and the database asks for their password). */
  canChangeStaffLevel: () => boolean;
  /** Accept a BU agreement value without the client's confirmation. */
  canOverrideBuAgreement: () => boolean;
  hasPermission: (permission: keyof UserPermissions) => boolean;
  /**
   * The clients this sign-in may reach, when a GST Manager limited the employee
   * to their allotted clients (Settings → User Control → Client access); null =
   * every client. The database holds the limit itself (policy
   * staff_client_scope_guard, 20261125140000); this only lets screens say so.
   */
  clientScope: { clientIds: string[] } | null;
  /** Add a new client: needs Add / edit clients, and an employee limited to allotted clients cannot. */
  canAddClients: () => boolean;
  /**
   * Whether this sign-in may open a screen (Settings → User Control → Roles).
   * GST Managers, the Firm Admin and clients: always (clients have their own
   * menu). An employee: while their role and extras name the screen, or name
   * no screen at all (a role from before screens).
   */
  canOpenModule: (module: ModuleKey) => boolean;
  /** canOpenModule for the screen a route belongs to; true for a route of no screen. */
  canOpenPath: (pathname: string) => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const FALLBACK_AUTH_KEY = 'vjdesai_user';

/**
 * Whether a staff sign-in has been ended since it began: the person's
 * sessions were ended (profiles.sessions_ended_at) after the value this
 * sign-in saw, or at all for a sign-in saved before it noted one. Server
 * times only, so a computer's wrong clock cannot keep a sign-in alive. A
 * failed read ends nothing.
 */
const sessionWasEnded = async (u: Pick<AppUser, 'id' | 'sessionsEndedAt'>): Promise<boolean> => {
  const ended = await sessionsEndedAt(u.id);
  if (!ended) return false;
  if (u.sessionsEndedAt === undefined || u.sessionsEndedAt === null) return true;
  return new Date(ended).getTime() > new Date(u.sessionsEndedAt).getTime();
};

// Fetch permissions from database
const fetchUserPermissions = async (userId: string): Promise<UserPermissions> => {
  const { data, error } = await supabase
    .from('user_permissions')
    .select('permission_key')
    .eq('user_id', userId);

  if (error) {
    console.error('Error fetching permissions:', error);
    return { ...DEFAULT_PERMISSIONS };
  }

  const permissions = { ...DEFAULT_PERMISSIONS };
  data?.forEach(p => {
    if (p.permission_key in permissions) {
      permissions[p.permission_key as keyof UserPermissions] = true;
    }
  });

  return permissions;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUserState] = useState<AppUser | null>(null);
  // Every request this tab sends names this tab's user (the change log's
  // x-gst-actor), set the moment the user changes, before any page reacts.
  const setUser = useCallback((next: AppUser | null) => {
    setChangeLogActor(next?.id ?? null);
    setUserState(next);
  }, []);
  const [isLoading, setIsLoading] = useState(true);
  const [pendingFirstLogin, setPendingFirstLogin] = useState<{ userId: string; firstName: string } | null>(null);

  const fetchUserData = useCallback(async (authUserId: string, email: string): Promise<AppUser | null> => {
    try {
      const { data: profile } = await supabase
        .from('profiles')
        .select('first_name')
        .eq('user_id', authUserId)
        .maybeSingle();

      const { data: roleData } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', authUserId)
        .maybeSingle();

      if (!roleData) {
        console.warn('No role found for user:', authUserId);
        return null;
      }

      const firstName = profile?.first_name || email.split('@')[0];
      let userIdValue = firstName;
      
      if (roleData.role === 'client') {
        const { data: client } = await supabase
          .from('clients')
          .select('client_user_id')
          .eq('email', email)
          .maybeSingle();
        
        if (client?.client_user_id) {
          userIdValue = client.client_user_id;
        }
      }

      // Fetch permissions for staff
      const permissions = roleData.role !== 'client' 
        ? await fetchUserPermissions(authUserId)
        : { ...DEFAULT_PERMISSIONS };

      return {
        id: authUserId,
        email: email,
        firstName: firstName,
        role: roleData.role as UserRole,
        userId: userIdValue,
        permissions,
      };
    } catch (error) {
      console.error('Error fetching user data:', error);
      return null;
    }
  }, []);

  useEffect(() => {
    const initAuth = async () => {
      const storedUser = localStorage.getItem(FALLBACK_AUTH_KEY);
      if (storedUser) {
        try {
          const parsedUser = JSON.parse(storedUser) as AppUser;
          const { data: roleData } = await supabase
            .from('user_roles')
            .select('role')
            .eq('user_id', parsedUser.id)
            .maybeSingle();
          
          if (roleData && roleData.role !== 'client' && await sessionWasEnded(parsedUser)) {
            localStorage.removeItem(FALLBACK_AUTH_KEY);
            toast.info('Please log in again', { description: 'You were logged out by an administrator.' });
          } else if (roleData) {
            const dbRole = roleData.role as AppUser['role'];
            const permissions = dbRole !== 'client'
              ? await fetchUserPermissions(parsedUser.id)
              : { ...DEFAULT_PERMISSIONS };

            const updatedUser = { ...parsedUser, role: dbRole, permissions };
            setUser(updatedUser);
            localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(updatedUser));
            setIsLoading(false);
            return;
          } else if (parsedUser.role === 'client') {
            // A client has no user_roles row (authenticate_client signs it in
            // by its clients row), so the check above never finds one and a
            // reload or a new tab used to drop the session and sign the client
            // out (20 Nov 2026). Its clients row is what stands for it.
            const { data: clientRow } = await supabase
              .from('clients').select('id').eq('id', parsedUser.id).maybeSingle();
            if (clientRow) {
              const clientUser = { ...parsedUser, role: 'client' as const, permissions: { ...DEFAULT_PERMISSIONS } };
              setUser(clientUser);
              localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(clientUser));
              setIsLoading(false);
              return;
            }
            localStorage.removeItem(FALLBACK_AUTH_KEY);
          } else {
            localStorage.removeItem(FALLBACK_AUTH_KEY);
          }
        } catch {
          localStorage.removeItem(FALLBACK_AUTH_KEY);
        }
      }

      const { data: { subscription } } = supabase.auth.onAuthStateChange(
        (event, newSession) => {
          setSession(newSession);
          
          if (newSession?.user) {
            setTimeout(async () => {
              const userData = await fetchUserData(newSession.user.id, newSession.user.email || '');
              setUser(userData);
              setIsLoading(false);
            }, 0);
          } else if (!localStorage.getItem(FALLBACK_AUTH_KEY)) {
            setUser(null);
            setIsLoading(false);
          }
        }
      );

      const { data: { session: existingSession } } = await supabase.auth.getSession();
      setSession(existingSession);
      
      if (existingSession?.user) {
        const userData = await fetchUserData(existingSession.user.id, existingSession.user.email || '');
        setUser(userData);
      }
      setIsLoading(false);

      return () => subscription.unsubscribe();
    };

    initAuth();
  }, [fetchUserData, setUser]);

  const login = useCallback(async (identifier: string, password: string): Promise<{ success: boolean; isFirstLogin?: boolean }> => {
    try {
      const { data: staffData, error: staffError } = await supabase.rpc('authenticate_staff', {
        identifier: identifier,
        pass: password
      });

      if (staffError) {
        console.error('Staff auth error:', staffError);
      }

      if (staffData && staffData.length > 0) {
        const staff = staffData[0];
        
        if (staff.is_first_login && password === '2026') {
          setPendingFirstLogin({ userId: staff.user_id, firstName: staff.first_name });
          toast.info('Password Change Required', {
            description: 'Please set a new password to continue.',
          });
          return { success: true, isFirstLogin: true };
        }

        // Fetch permissions for staff user
        const permissions = await fetchUserPermissions(staff.user_id);

        const userData: AppUser = {
          id: staff.user_id,
          email: staff.email || '',
          firstName: staff.first_name,
          role: staff.role as UserRole,
          userId: staff.first_name,
          permissions,
          sessionsEndedAt: (await sessionsEndedAt(staff.user_id)) ?? null,
        };

        localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(userData));
        setUser(userData);
        
        toast.success('Login Successful', {
          description: `Welcome back, ${userData.firstName}!`,
        });
        
        return { success: true, isFirstLogin: false };
      }

      // Try client authentication using GSTIN or client_user_id
      if (!identifier.includes('@')) {
        const { data: clientData, error: clientError } = await supabase.rpc('authenticate_client', {
          identifier: identifier,
          pass: password
        });

        if (clientError) {
          console.error('Client auth error:', clientError);
        }

        if (clientData && clientData.length > 0) {
          const client = clientData[0];
          
          // Check if first login - need to change password
          if (client.is_first_login && password === client.gstin) {
            setPendingFirstLogin({ userId: client.client_id, firstName: client.client_name });
            toast.info('Password Change Required', {
              description: 'Please set a new password to continue.',
            });
            return { success: true, isFirstLogin: true };
          }

          const clientUser: AppUser = {
            id: client.client_id,
            email: client.client_email || '',
            firstName: client.client_name,
            role: 'client',
            userId: client.gstin,
            permissions: { ...DEFAULT_PERMISSIONS },
          };

          localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(clientUser));
          setUser(clientUser);
          
          toast.success('Login Successful', {
            description: `Welcome, ${clientUser.firstName}!`,
          });
          
          return { success: true, isFirstLogin: false };
        }
      }

      toast.error('Login Failed', {
        description: 'Invalid credentials. Please check your User ID and password.',
      });
      return { success: false };
    } catch (error) {
      console.error('Login error:', error);
      toast.error('Login Failed', {
        description: 'An unexpected error occurred.',
      });
      return { success: false };
    }
  }, [setUser]);

  const completeFirstLogin = useCallback(async (newPassword: string): Promise<boolean> => {
    if (!pendingFirstLogin) {
      return false;
    }

    try {
      // Check if this is a client by looking up the client first
      const { data: clientCheck } = await supabase
        .from('clients')
        .select('id, name, email, gstin')
        .eq('id', pendingFirstLogin.userId)
        .maybeSingle();

      if (clientCheck) {
        // This is a client - use client completion function
        const { error: clientError } = await supabase.rpc('complete_client_first_login', {
          target_client_id: pendingFirstLogin.userId,
          new_password: newPassword
        });

        if (clientError) {
          console.error('Client first login error:', clientError);
          toast.error('Failed to update password.');
          return false;
        }

        const clientUser: AppUser = {
          id: clientCheck.id,
          email: clientCheck.email || '',
          firstName: clientCheck.name,
          role: 'client',
          userId: clientCheck.gstin,
          permissions: { ...DEFAULT_PERMISSIONS },
        };

        localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(clientUser));
        setUser(clientUser);
        setPendingFirstLogin(null);

        toast.success('Password Set Successfully', {
          description: `Welcome, ${clientUser.firstName}!`,
        });

        return true;
      }

      // This is a staff user - use staff completion function
      const { error: staffError } = await supabase.rpc('complete_first_login', {
        target_user_id: pendingFirstLogin.userId,
        new_password: newPassword
      });

      if (staffError) {
        console.error('Staff first login error:', staffError);
        toast.error('Failed to update password.');
        return false;
      }

      // Staff login completion - fetch user data
      const { data: userData, error: snapshotError } = await supabase.rpc('get_user_snapshot', {
        target_user_id: pendingFirstLogin.userId
      });

      if (snapshotError || !userData || userData.length === 0) {
        toast.error('Failed to complete login.');
        return false;
      }

      const userInfo = userData[0];
      const permissions = await fetchUserPermissions(userInfo.user_id);
      
      const appUser: AppUser = {
        id: userInfo.user_id,
        email: userInfo.email || '',
        firstName: userInfo.first_name,
        role: userInfo.role as UserRole,
        userId: userInfo.first_name,
        permissions,
        sessionsEndedAt: (await sessionsEndedAt(userInfo.user_id)) ?? null,
      };

      localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(appUser));
      setUser(appUser);
      setPendingFirstLogin(null);

      toast.success('Password Set Successfully', {
        description: `Welcome, ${appUser.firstName}!`,
      });

      return true;
    } catch (error) {
      console.error('Error completing first login:', error);
      toast.error('Failed to set password. Please try again.');
      return false;
    }
  }, [pendingFirstLogin, setUser]);

  const logout = useCallback(async () => {
    localStorage.removeItem(FALLBACK_AUTH_KEY);
    // The tab's chosen client and period (ClientContext, MonthContext) go with the session.
    try { sessionStorage.removeItem('gstk_selected_client'); sessionStorage.removeItem('gstk_selected_month'); } catch { /* storage unavailable */ }
    await supabase.auth.signOut();
    setSession(null);
    setUser(null);
    setPendingFirstLogin(null);
    
    toast.success('Logged Out', {
      description: 'You have been successfully logged out.',
    });
  }, [setUser]);

  // Role-based permission checks - Firm Admin has all permissions by default
  const isStaffRole = useCallback((): boolean => {
    const staffRoles: UserRole[] = ['firm_admin', 'gst_manager', 'employee'];
    return user ? staffRoles.includes(user.role) : false;
  }, [user]);

  const hasPermission = useCallback((permission: keyof UserPermissions): boolean => {
    if (!user) return false;
    // Firm Admin has all permissions
    if (user.role === 'firm_admin') return true;
    // GST Manager has all permissions
    if (user.role === 'gst_manager') return true;
    // Check specific permission for employees
    return user.permissions[permission] === true;
  }, [user]);

  const canManageEmployees = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin') return true;
    return hasPermission('manage_employees');
  }, [user, hasPermission]);

  const canUnlockSheets = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('unlock_sheets');
  }, [user, hasPermission]);

  const canViewVersionHistory = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('view_version_history');
  }, [user, hasPermission]);

  const canViewChangeHistory = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return user.role === 'employee' && hasPermission('view_change_history');
  }, [user, hasPermission]);

  const canResetPasswords = useCallback((): boolean => {
    return user?.role === 'firm_admin' || user?.role === 'gst_manager';
  }, [user]);

  // The firm's decision (17 Oct 2026): any staff level, no permission key;
  // staff_set_client_password checks the same in the database.
  const canResetClientPasswords = useCallback((): boolean => isStaffRole(), [isStaffRole]);

  const canManageNoticeAlerts = useCallback((): boolean => {
    return user?.role === 'firm_admin' || user?.role === 'gst_manager';
  }, [user]);

  const canApproveNoticeReplies = useCallback((): boolean => {
    return user?.role === 'firm_admin' || user?.role === 'gst_manager';
  }, [user]);

  const canAddEditClients = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('add_edit_clients');
  }, [user, hasPermission]);

  // The allotted-clients limit of an employee's sign-in (null = every client).
  const [clientScope, setClientScope] = useState<{ clientIds: string[] } | null>(null);
  useEffect(() => {
    let live = true;
    setClientScope(null);
    if (!user || user.role !== 'employee') return;
    (async () => {
      const { data: scope, error } = await supabase
        .from('staff_client_scope').select('restricted').eq('user_id', user.id).maybeSingle();
      if (!live || error || !scope?.restricted) return;
      const { data: rows } = await supabase
        .from('staff_client_allotments').select('client_id').eq('user_id', user.id);
      if (live) setClientScope({ clientIds: (rows || []).map((r) => r.client_id) });
    })();
    return () => { live = false; };
  }, [user]);

  // A limited employee's new client would sit outside their list, so the database refuses it.
  const canAddClients = useCallback((): boolean => canAddEditClients() && !clientScope, [canAddEditClients, clientScope]);

  const canOpenModule = useCallback((module: ModuleKey): boolean => {
    if (!user) return false;
    if (user.role !== 'employee') return true;
    const held = Object.entries(user.permissions).filter(([, on]) => on === true).map(([k]) => k);
    if (opensEveryScreen(held)) return true;
    return user.permissions[module] === true;
  }, [user]);
  const canOpenPath = useCallback((pathname: string): boolean => {
    const m = moduleForPath(pathname);
    return m ? canOpenModule(m) : true;
  }, [canOpenModule]);

  const canDeleteClients = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('delete_clients');
  }, [user, hasPermission]);

  const canEditFilingStatus = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('edit_filing_status');
  }, [user, hasPermission]);

  const canEditNoticeStatus = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('edit_notice_status');
  }, [user, hasPermission]);

  const canExportData = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('export_data');
  }, [user, hasPermission]);

  const canDelete2BRows = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('delete_2b_rows');
  }, [user, hasPermission]);

  const canManageRCMMasters = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('manage_rcm_masters');
  }, [user, hasPermission]);

  const canEditUpdateSheet = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('edit_update_sheet');
  }, [user, hasPermission]);

  const canImportExcel = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('import_excel');
  }, [user, hasPermission]);

  // Overriding an opening balance (Suspended Reco, GST Receivable Reco) is for
  // the Firm Admin and GST Managers (the firm's decision, 21 Oct 2026; it was
  // the Firm Admin's alone from 20 Oct). The database refuses an override
  // stamped by anyone else, or without a reason (20261021120000).
  const canManualOverride = useCallback((): boolean => {
    if (!user) return false;
    return user.role === 'firm_admin' || user.role === 'gst_manager';
  }, [user]);

  const keyOrManager = useCallback((key: keyof UserPermissions): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission(key);
  }, [user, hasPermission]);
  const canDeleteReturnData = useCallback(() => keyOrManager('delete_return_data'), [keyOrManager]);
  const canWork2BImport = useCallback(() => keyOrManager('work_2b_import'), [keyOrManager]);
  const canClearData = useCallback(() => keyOrManager('clear_data'), [keyOrManager]);
  const canSendClientEmails = useCallback(() => keyOrManager('send_client_emails'), [keyOrManager]);
  const canManageEmailTemplates = useCallback(() => keyOrManager('manage_email_templates'), [keyOrManager]);
  const canOverrideBuAgreement = useCallback(() => keyOrManager('override_bu_agreement'), [keyOrManager]);
  // Positions decide every employee's controls, so they stay with the roles
  // that already hold everything: an employee with manage_employees must not
  // be able to give themselves a stronger position.
  const canManagePositions = useCallback((): boolean => {
    return user?.role === 'firm_admin' || user?.role === 'gst_manager';
  }, [user]);

  const canChangeStaffLevel = useCallback((): boolean => user?.role === 'firm_admin', [user]);

  // A staff sign-in ends when someone ends the person's sessions: checked
  // every minute and whenever the tab comes back into view.
  useEffect(() => {
    if (!user || user.role === 'client') return;
    let stopped = false;
    const check = async () => {
      if (stopped || document.visibilityState === 'hidden') return;
      if (await sessionWasEnded(user)) {
        stopped = true;
        // Another tab may have signed in again since this tab's sign-in began
        // (or someone else on this computer): that newer sign-in stays, and
        // this tab picks it up instead of wiping it.
        let saved: Pick<AppUser, 'id' | 'sessionsEndedAt'> | null = null;
        try { saved = JSON.parse(localStorage.getItem(FALLBACK_AUTH_KEY) || 'null'); } catch { saved = null; }
        const sameSignIn = !!saved && saved.id === user.id && (saved.sessionsEndedAt ?? null) === (user.sessionsEndedAt ?? null);
        if (saved && !sameSignIn) {
          window.location.reload();
          return;
        }
        localStorage.removeItem(FALLBACK_AUTH_KEY);
        setSession(null);
        setUser(null);
        setPendingFirstLogin(null);
        toast.info('Please log in again', { description: 'You were logged out by an administrator.' });
      }
    };
    const timer = window.setInterval(check, 60_000);
    const onVisible = () => { void check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [user, setUser]);

  // ── Advance set-off gate (docs/ADVANCE_SETOFF_POSITIONS.md §6) ───────────
  // Two separate powers, deliberately not one helper: raising a request and
  // deciding it are the whole point of the control. An employee may ask, with
  // a reason; only a manager may let the return out.
  const canRequestAdvanceOverride = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('override_advance_setoff');
  }, [user, hasPermission]);

  // Maintaining the register is ordinary working-paper entry, so it follows the
  // usual pattern (manager and above implicitly, employees by grant) rather
  // than the stricter rule the override itself needs.
  const canManageAdvanceRegister = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('manage_advance_register');
  }, [user, hasPermission]);

  // Never row-grantable. An employee who could approve their own request would
  // turn the two-step flow back into a one-step dismissal, which is exactly
  // what the hard block exists to prevent.
  const canApproveAdvanceOverride = useCallback((): boolean => {
    if (!user) return false;
    return user.role === 'firm_admin' || user.role === 'gst_manager';
  }, [user]);

  // Switching a client between Strict (Import 2B only) and Liberal (directly
  // editable) 2B Reconciliation changes what the whole team trusts that
  // client's sheet to mean — Firm Admin/gst_manager only, no employee grant.
  const canManage2BLiberalMode = useCallback((): boolean => {
    if (!user) return false;
    return user.role === 'firm_admin' || user.role === 'gst_manager';
  }, [user]);

  // ── Builder module ────────────────────────────────────────────────────────
  const canManageBuilderProjects = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('manage_builder_projects');
  }, [user, hasPermission]);

  const canManageBuilderUnits = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('manage_builder_units');
  }, [user, hasPermission]);

  const canEnterBuilderReceipts = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('enter_builder_receipts');
  }, [user, hasPermission]);

  const canPostBuEvent = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('post_bu_event');
  }, [user, hasPermission]);

  const canPostBuilderAdjustments = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('post_builder_adjustments');
  }, [user, hasPermission]);

  // Deliberately NOT grantable to employees. A client's written instruction to
  // skip RCM on TDR/FSI is signed off by the GST Manager (or Firm Admin) alone.
  const canApproveFsiConsent = useCallback((): boolean => {
    if (!user) return false;
    return user.role === 'firm_admin' || user.role === 'gst_manager';
  }, [user]);

  const canViewBuilderReports = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('view_builder_reports');
  }, [user, hasPermission]);

  // Gates who can change a client's GSTR-1 Import Mode (json / manual /
  // json_manual) — not everyone should be able to switch a client onto the
  // fully-manual-edit path, since it changes what "the return" is trusted to be.
  const canEditGstr1ImportMode = useCallback((): boolean => {
    if (!user) return false;
    if (user.role === 'firm_admin' || user.role === 'gst_manager') return true;
    return hasPermission('edit_gstr1_import_mode');
  }, [user, hasPermission]);

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        isAuthenticated: !!user,
        isLoading,
        login,
        logout,
        completeFirstLogin,
        isStaffRole,
        canManageEmployees,
        canUnlockSheets,
        canViewVersionHistory,
        canViewChangeHistory,
        canResetPasswords,
        canResetClientPasswords,
        canManageNoticeAlerts,
        canApproveNoticeReplies,
        canAddEditClients,
        canDeleteClients,
        canEditFilingStatus,
        canExportData,
        canDelete2BRows,
        canManageRCMMasters,
        canEditUpdateSheet,
        canImportExcel,
        canManualOverride,
        canRequestAdvanceOverride,
        canApproveAdvanceOverride,
        canManageAdvanceRegister,
        canManage2BLiberalMode,
        canManageBuilderProjects,
        canManageBuilderUnits,
        canEnterBuilderReceipts,
        canPostBuEvent,
        canPostBuilderAdjustments,
        canApproveFsiConsent,
        canViewBuilderReports,
        canEditGstr1ImportMode,
        canEditNoticeStatus,
        canDeleteReturnData,
        canWork2BImport,
        canClearData,
        canSendClientEmails,
        canManageEmailTemplates,
        canManagePositions,
        canChangeStaffLevel,
        canOverrideBuAgreement,
        hasPermission,
        clientScope,
        canAddClients,
        canOpenModule,
        canOpenPath,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};