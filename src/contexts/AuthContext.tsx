import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { sessionsEndedAt } from '@/lib/staffLevels';
import { setChangeLogActor, setChangeLogSession } from '@/lib/changeLogHeaders';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { deviceWord } from '@/lib/device';
import { moduleForPath, opensEveryScreen, type ModuleKey } from '@/lib/permissionCatalog';
import { levelDuties } from '@/lib/duties/catalog';
import { clearPolicyCaches } from '@/lib/policies';
import { loadFirmBrand } from '@/lib/firmBrandLoad';
import { useLiveChanges, useLiveQueries } from '@/lib/live/useLive';
import { licenceAllowsModule, useLicence } from '@/lib/licence';
import {
  AuthFnError, IDLE_LOCKED_KEY, LAST_ACTIVITY_KEY, endSession, endedMessage, getSessionToken, sessionBelongsTo, sessionStatus,
  setSessionToken, startLogin, verifyCode, type LoginStep, type SessionUser,
} from '@/lib/authSession';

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
  sign_off_law_library: boolean;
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
  sign_off_law_library: false,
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
  /** This sign-in's session token (auth_sessions, Edge Function auth-session); none = not signed in. */
  sessionToken?: string;
}

/** What a sign-in step asks for next (LoginPage). */
export type LoginResult = {
  success: boolean;
  /** The password must be changed first (first sign-in). */
  isFirstLogin?: boolean;
  /** The authenticator code is asked next ('totp'), or set up first ('enroll'). */
  step?: 'totp' | 'enroll';
  challenge?: string;
  secret?: string;
  otpauthUri?: string;
  /** "Trust this device for 30 days" may be offered (never for the seller's login). */
  canTrust?: boolean;
  /** Signed in, from more than 3 IP addresses this financial year: shown before going on. */
  ipWarning?: { count: number; ips: string[] } | null;
  /** The code step ran out: back to User ID and password. */
  restart?: boolean;
};

interface AuthContextType {
  user: AppUser | null;
  session: Session | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (identifier: string, password: string) => Promise<LoginResult>;
  /** The authenticator code of a login that answered step 'totp' or 'enroll'. */
  verifyLoginCode: (challenge: string, code: string, trustDevice?: boolean) => Promise<LoginResult>;
  logout: (message?: string) => Promise<void>;
  /** Sets the new password, then signs in with it (the authenticator step follows). */
  completeFirstLogin: (newPassword: string) => Promise<LoginResult>;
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
  canSignOffLawLibrary: () => boolean;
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
   * Whether this sign-in holds a duty (Settings → User Control → Roles &
   * Responsibilities; src/lib/duties/catalog.ts), for this client when one is
   * named (a team grant holds only for its team's clients). Every role-restricted
   * action asks this, never the role's name.
   */
  can: (duty: string, clientId?: string | null) => boolean;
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
/** Clears this browser's sign-in (the saved user, its token, the idle lock). */
const clearStoredSignIn = () => {
  try {
    localStorage.removeItem(FALLBACK_AUTH_KEY);
    localStorage.removeItem(IDLE_LOCKED_KEY);
    localStorage.removeItem(LAST_ACTIVITY_KEY);
  } catch { /* storage unavailable */ }
  setSessionToken(null);
};

// Fetch permissions from database (throws on a failed read)
const readUserPermissions = async (userId: string): Promise<UserPermissions> => {
  const { data, error } = await supabase
    .from('user_permissions')
    .select('permission_key')
    .eq('user_id', userId);
  if (error) throw error;

  const permissions = { ...DEFAULT_PERMISSIONS };
  data?.forEach(p => {
    if (p.permission_key in permissions) {
      permissions[p.permission_key as keyof UserPermissions] = true;
    }
  });

  return permissions;
};

const fetchUserPermissions = async (userId: string): Promise<UserPermissions> => {
  try {
    return await readUserPermissions(userId);
  } catch (error) {
    console.error('Error fetching permissions:', error);
    return { ...DEFAULT_PERMISSIONS };
  }
};

/** This sign-in's duties, and the ones a team grant gives for its clients only (null: that read failed). */
const readDuties = async (): Promise<{ all: Set<string>; scoped: Map<string, Set<string>> | null }> => {
  const { data, error } = await (supabase.rpc as any)('gst_my_duties');
  if (error || !Array.isArray(data)) throw error ?? new Error('The duties could not be read');
  const all = new Set((data as unknown[]).map((r) => (typeof r === 'string' ? r : String((r as Record<string, unknown>)?.gst_my_duties ?? ''))));
  const s = await (supabase.rpc as any)('gst_my_scoped_duties');
  if (s.error || !Array.isArray(s.data)) return { all, scoped: null };
  const scoped = new Map<string, Set<string>>();
  for (const r of s.data as { duty: string; client_id: string }[]) {
    if (!scoped.has(r.duty)) scoped.set(r.duty, new Set());
    scoped.get(r.duty)!.add(r.client_id);
  }
  return { all, scoped };
};

/** The allotted-clients limit of an employee (null: every client). Throws on a failed read. */
const readClientScope = async (userId: string): Promise<{ clientIds: string[] } | null> => {
  const { data: scope, error } = await supabase
    .from('staff_client_scope').select('restricted').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (!scope?.restricted) return null;
  const rows = await supabase
    .from('staff_client_allotments').select('client_id').eq('user_id', userId);
  if (rows.error) throw rows.error;
  return { clientIds: (rows.data || []).map((r) => r.client_id) };
};

// A live refresh that brings the same answer changes nothing on screen: the
// value held keeps its identity, so no page effect runs again.
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));
const sameScoped = (a: Map<string, Set<string>>, b: Map<string, Set<string>>) =>
  a.size === b.size && [...a].every(([k, v]) => { const w = b.get(k); return !!w && sameSet(v, w); });
const sameScope = (a: { clientIds: string[] } | null, b: { clientIds: string[] } | null) =>
  a === b || (!!a && !!b && sameSet(new Set(a.clientIds), new Set(b.clientIds)));

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUserState] = useState<AppUser | null>(null);
  const queryClient = useQueryClient();
  // Every request this tab sends names this tab's user (the change log's
  // x-gst-actor), set the moment the user changes, before any page reacts.
  const setUser = useCallback((next: AppUser | null) => {
    // Signed out (or ended elsewhere): nothing read for this person stays in memory (a shared phone).
    if (!next) queryClient.clear();
    setChangeLogActor(next?.id ?? null);
    // And this tab's own session token (x-gst-session), the one thing the
    // database trusts to know who is acting.
    setChangeLogSession(next?.sessionToken ?? null);
    setUserState(next);
  }, [queryClient]);
  const [isLoading, setIsLoading] = useState(true);
  const [pendingFirstLogin, setPendingFirstLogin] = useState<{ userId: string; firstName: string; identifier: string; kind: 'staff' | 'client' } | null>(null);
  // The first-login password typed at sign-in, kept only in memory: the
  // database checks it again before it takes the new one.
  const firstLoginOldPassword = useRef<string>('');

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
          const token = getSessionToken();
          // A sign-in from before login security (no session token) is over:
          // everyone signs in again once, with the authenticator.
          // The session must be live AND be this saved user's own (audit H7:
          // same user id, client for a client, staff for staff). A read that
          // fails, or answers nothing, is not a live session (fail closed).
          const status = token && parsedUser.sessionToken === token ? await sessionStatus(token) : null;
          if (!sessionBelongsTo(status, parsedUser)) {
            clearStoredSignIn();
            toast.info('Please log in again', {
              description: status?.status === 'ended' ? endedMessage(status.reason)
                : status?.status === 'active' ? 'This sign-in does not belong to the saved user. Please sign in again.'
                : !token || parsedUser.sessionToken !== token ? 'Sign-in is now protected by an authenticator app. Please sign in again.'
                : 'Your sign-in could not be checked. Please sign in again.',
            });
          } else if (parsedUser.role === 'client') {
            // The session is checked and the user's own: send it before the
            // first read, or the database answers a signed-out request.
            setChangeLogSession(token);
            const { data: clientRow } = await supabase
              .from('clients').select('id').eq('id', parsedUser.id).maybeSingle();
            if (clientRow) {
              const clientUser = { ...parsedUser, role: 'client' as const, permissions: { ...DEFAULT_PERMISSIONS } };
              setUser(clientUser);
              localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(clientUser));
              setIsLoading(false);
              return;
            }
            clearStoredSignIn();
          } else {
            setChangeLogSession(token);
            const { data: roleData } = await supabase
              .from('user_roles')
              .select('role')
              .eq('user_id', parsedUser.id)
              .maybeSingle();
            if (roleData) {
              const dbRole = roleData.role as AppUser['role'];
              const permissions = await fetchUserPermissions(parsedUser.id);
              const updatedUser = { ...parsedUser, role: dbRole, permissions };
              setUser(updatedUser);
              localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(updatedUser));
              setIsLoading(false);
              return;
            }
            clearStoredSignIn();
          }
        } catch {
          clearStoredSignIn();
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

  // A finished sign-in (step 'done'): the session token, the user, their permissions.
  const finishSignIn = useCallback(async (done: Extract<LoginStep, { step: 'done' }> & { ipWarning?: LoginResult['ipWarning'] }): Promise<LoginResult> => {
    const u: SessionUser = done.user;
    const isClient = u.kind === 'client';
    // Send the new session before reading permissions (signed-out reads are refused).
    setChangeLogSession(done.sessionToken);
    const appUser: AppUser = {
      id: u.id,
      email: u.email,
      firstName: u.firstName,
      role: (isClient ? 'client' : u.role) as UserRole,
      userId: u.userId,
      permissions: isClient ? { ...DEFAULT_PERMISSIONS } : await fetchUserPermissions(u.id),
      sessionsEndedAt: isClient ? undefined : ((await sessionsEndedAt(u.id)) ?? null),
      sessionToken: done.sessionToken,
    };
    try {
      localStorage.removeItem(IDLE_LOCKED_KEY);
      localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    } catch { /* storage unavailable */ }
    setSessionToken(done.sessionToken);
    localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(appUser));
    setPendingFirstLogin(null);
    setUser(appUser);
    toast.success('Login Successful', {
      description: done.replaced
        ? `Welcome, ${appUser.firstName}. Your earlier sign-in on another ${deviceWord()} was ended; a phone and a computer stay signed in together.`
        : done.trustedUntil
          ? `Welcome back, ${appUser.firstName}! This device will not ask for the code until ${new Date(done.trustedUntil).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}.`
          : `Welcome back, ${appUser.firstName}!`,
    });
    return { success: true, ipWarning: done.ipWarning ?? null };
  }, [setUser]);

  // One step's answer, as LoginPage needs it.
  const handleStep = useCallback(async (r: LoginStep & { ipWarning?: LoginResult['ipWarning'] }, identifier: string, password = ''): Promise<LoginResult> => {
    switch (r.step) {
      case 'first_login':
        firstLoginOldPassword.current = password;
        setPendingFirstLogin({ userId: r.userId, firstName: r.firstName, identifier, kind: r.kind === 'client' ? 'client' : 'staff' });
        toast.info('Password Change Required', { description: 'Please set a new password to continue.' });
        return { success: true, isFirstLogin: true };
      case 'totp':
        return { success: true, step: 'totp', challenge: r.challenge, canTrust: r.canTrust === true };
      case 'enroll':
        return { success: true, step: 'enroll', challenge: r.challenge, secret: r.secret, otpauthUri: r.otpauthUri, canTrust: r.canTrust === true };
      case 'done':
        return finishSignIn(r);
    }
  }, [finishSignIn]);

  const login = useCallback(async (identifier: string, password: string): Promise<LoginResult> => {
    try {
      return await handleStep(await startLogin(identifier.trim(), password), identifier.trim(), password);
    } catch (error) {
      toast.error(error instanceof AuthFnError && error.status === 403 ? 'Sign-in refused' : 'Login Failed', {
        // The server's own words (a refusal says why, e.g. the phone app needs the duty use_phone_app).
        description: error instanceof AuthFnError ? error.message : 'An unexpected error occurred.',
      });
      return { success: false };
    }
  }, [handleStep]);

  const verifyLoginCode = useCallback(async (challenge: string, code: string, trustDevice = false): Promise<LoginResult> => {
    try {
      return await handleStep(await verifyCode(challenge, code, trustDevice), '');
    } catch (error) {
      const restart = error instanceof AuthFnError && error.restart;
      // 403: the server refused the sign-in itself (e.g. no phone sign-in without the duty use_phone_app); its words as they are.
      const refused = error instanceof AuthFnError && error.status === 403;
      toast.error(refused ? 'Sign-in refused' : 'Code not accepted', { description: error instanceof Error ? error.message : 'Try again.' });
      return { success: false, restart };
    }
  }, [handleStep]);

  const completeFirstLogin = useCallback(async (newPassword: string): Promise<LoginResult> => {
    if (!pendingFirstLogin) return { success: false };
    try {
      // auth-session said whether this is a client or staff; signed out, the
      // app can no longer read clients to find out.
      const oldPassword = firstLoginOldPassword.current;
      const { error } = pendingFirstLogin.kind === 'client'
        ? await (supabase.rpc as any)('complete_client_first_login', { target_client_id: pendingFirstLogin.userId, old_password: oldPassword, new_password: newPassword })
        : await (supabase.rpc as any)('complete_first_login', { target_user_id: pendingFirstLogin.userId, old_password: oldPassword, new_password: newPassword });
      if (error) {
        console.error('First login error:', error);
        toast.error('Failed to update password.');
        return { success: false };
      }
      toast.success('Password Set Successfully');
      // Now the usual sign-in with the new password: the authenticator comes next.
      const identifier = pendingFirstLogin.identifier;
      firstLoginOldPassword.current = '';
      setPendingFirstLogin(null);
      return await login(identifier, newPassword);
    } catch (error) {
      console.error('Error completing first login:', error);
      toast.error('Failed to set password. Please try again.');
      return { success: false };
    }
  }, [pendingFirstLogin, login]);

  const logout = useCallback(async (message?: string) => {
    // Phone notifications are the person's: this browser stops getting them (at most 3 s).
    await Promise.race([
      import('@/lib/pushNotifications').then((m) => m.disablePush()).catch(() => undefined),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
    await endSession();
    clearStoredSignIn();
    // The tab's chosen client and period (ClientContext, MonthContext) go with the session.
    try { sessionStorage.removeItem('gstk_selected_client'); sessionStorage.removeItem('gstk_selected_month'); } catch { /* storage unavailable */ }
    await supabase.auth.signOut();
    setSession(null);
    setUser(null);
    setPendingFirstLogin(null);
    
    if (message) toast.info('Please log in again', { description: message });
    else toast.success('Logged Out', { description: 'You have been successfully logged out.' });
  }, [setUser]);

  // ── Duties (Roles & Responsibilities, 20261217110000_duties.sql) ──────────
  // What this sign-in may do comes from the database (gst_my_duties), never
  // from the role's name. Until it answers (or on a database without duties
  // yet) the day-one holders stand in: the level's duties from the catalogue,
  // plus an employee's role and extra keys.
  const [dutySet, setDutySet] = useState<Set<string>>(new Set());
  const [scopedDuties, setScopedDuties] = useState<Map<string, Set<string>>>(new Map());
  // Who the duties and the client limit are read for: this person at this
  // sign-in. A live refresh of the same person's role or keys (below) never
  // passes through the fallback, so no screen closes for a moment.
  const userRef = useRef(user);
  userRef.current = user;
  const signInKey = user ? `${user.id}|${user.sessionToken ?? ''}|${user.role === 'client' ? 'client' : 'staff'}` : null;
  // Counts the reads of a person's rights: an answer overtaken by a newer read is dropped.
  const accessRead = useRef(0);
  useEffect(() => {
    let live = true;
    const user = userRef.current;
    if (!signInKey || !user || user.role === 'client') {
      setDutySet(new Set());
      setScopedDuties(new Map());
      return;
    }
    const fallback = new Set<string>(levelDuties(user.role));
    Object.entries(user.permissions).forEach(([k, on]) => { if (on === true) fallback.add(k); });
    setDutySet(fallback);
    setScopedDuties(new Map());
    const read = accessRead.current;
    readDuties().then(({ all, scoped }) => {
      if (!live || read !== accessRead.current) return;
      setDutySet(all);
      if (scoped) setScopedDuties(scoped);
    }).catch(() => { /* the day-one holders stand in */ });
    return () => { live = false; };
  }, [signInKey]);

  const can = useCallback((duty: string, clientId?: string | null): boolean => {
    if (!user) return false;
    if (dutySet.has(duty)) return true;
    return !!clientId && !!scopedDuties.get(duty)?.has(clientId);
  }, [user, dutySet, scopedDuties]);

  const isStaffRole = useCallback((): boolean => {
    const staffRoles: UserRole[] = ['firm_admin', 'gst_manager', 'employee'];
    return user ? staffRoles.includes(user.role) : false;
  }, [user]);

  const hasPermission = useCallback((permission: keyof UserPermissions): boolean => can(permission), [can]);

  const canManageEmployees = useCallback(() => can('manage_employees'), [can]);
  const canUnlockSheets = useCallback(() => can('unlock_sheets'), [can]);
  const canViewVersionHistory = useCallback(() => can('view_version_history'), [can]);
  const canViewChangeHistory = useCallback(() => can('view_change_history'), [can]);
  const canResetPasswords = useCallback(() => can('reset_staff_passwords'), [can]);
  // Every staff level on day one (the firm, 17 Oct 2026); staff_set_client_password checks in the database.
  const canResetClientPasswords = useCallback(() => can('reset_client_passwords'), [can]);
  const canManageNoticeAlerts = useCallback(() => can('manage_notice_alerts'), [can]);
  const canApproveNoticeReplies = useCallback(() => can('approve_notice_replies'), [can]);
  const canAddEditClients = useCallback(() => can('add_edit_clients'), [can]);

  // The allotted-clients limit of an employee's sign-in (null = every client).
  const [clientScope, setClientScope] = useState<{ clientIds: string[] } | null>(null);
  useEffect(() => {
    let live = true;
    const user = userRef.current;
    setClientScope(null);
    if (!signInKey || !user || user.role !== 'employee') return;
    const read = accessRead.current;
    readClientScope(user.id).then((scope) => {
      if (live && read === accessRead.current) setClientScope(scope);
    }).catch(() => { /* the database holds the limit itself */ });
    return () => { live = false; };
  }, [signInKey]);

  // ── Live updates (docs/LIVE_UPDATES.md) ───────────────────────────────────
  // This person's level, role keys, duties or allotted clients changed: read
  // them again and set them together, without a fresh sign-in. The page stays
  // open and nothing changes identity unless its content did.
  const staffSignedIn = !!user && user.role !== 'client' && user.role !== 'superadmin';
  useLiveChanges(
    ['user_permissions', 'user_roles', 'profiles', 'staff_positions', 'staff_position_permissions', 'staff_user_extra_permissions',
      'gst_level_duties', 'gst_duty_grants', 'gst_teams', 'gst_team_members', 'gst_team_clients', 'staff_client_scope', 'staff_client_allotments'],
    { enabled: staffSignedIn, own: true, minGapMs: 5_000 },
    async () => {
      const me = userRef.current;
      if (!me || me.role === 'client') return;
      const read = ++accessRead.current;
      const [role, profile] = await Promise.all([
        supabase.from('user_roles').select('role').eq('user_id', me.id).maybeSingle(),
        supabase.from('profiles').select('first_name').eq('user_id', me.id).maybeSingle(),
      ]);
      if (role.error) throw role.error;
      if (profile.error) throw profile.error;
      // No level any more (the person was removed): the session check signs them out.
      if (!role.data) return;
      const nextRole = role.data.role as UserRole;
      const [permissions, duties, scope] = await Promise.all([
        readUserPermissions(me.id),
        readDuties(),
        nextRole === 'employee' ? readClientScope(me.id) : Promise.resolve(null),
      ]);
      const now = userRef.current;
      if (read !== accessRead.current || !now || now.id !== me.id || now.sessionToken !== me.sessionToken) return;
      const firstName = profile.data?.first_name || now.firstName;
      const keysMoved = (Object.keys(permissions) as (keyof UserPermissions)[]).some((k) => permissions[k] !== (now.permissions[k] === true));
      if (keysMoved || nextRole !== now.role || firstName !== now.firstName) {
        const next: AppUser = { ...now, role: nextRole, firstName, permissions: keysMoved ? permissions : now.permissions };
        setUser(next);
        // Not over another tab's newer sign-in.
        if (getSessionToken() === (next.sessionToken ?? null)) {
          try { localStorage.setItem(FALLBACK_AUTH_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
        }
      }
      setDutySet((d) => (sameSet(d, duties.all) ? d : duties.all));
      const scoped = duties.scoped;
      if (scoped) setScopedDuties((d) => (sameScoped(d, scoped) ? d : scoped));
      setClientScope((s) => (sameScope(s, scope) ? s : scope));
      if (!scoped) throw new Error('The team duties could not be read');
    },
  );
  // Every screen's controls (Settings → Controls) and the firm's name and logo.
  const signedIn = !!user && user.role !== 'superadmin';
  useLiveQueries(['gst_policy_values', 'gst_client_groups', 'gst_client_group_members'], [['gst_policy']], { enabled: signedIn });
  useLiveChanges(['gst_policy_values', 'gst_client_groups', 'gst_client_group_members'], { enabled: signedIn }, clearPolicyCaches);
  useLiveChanges(['firm_profile'], { enabled: signedIn }, () => loadFirmBrand());

  // Adding a client (every staff level on day one, Kunal, 11 Dec 2026): one
  // added without Approve clients waits for approval, held by the database
  // (20261211100000). A limited employee's new client would sit outside their
  // list, so the database refuses it.
  const canAddClients = useCallback((): boolean => can('add_clients') && !clientScope, [can, clientScope]);

  // Screens: closed to every role when the firm's licence leaves them out
  // (white-label Phase 4); otherwise a staff member opens a screen while they
  // hold its duty. An employee whose role and extras name no screen at all
  // opens every screen (a role from before screens). Clients have their own menu.
  const licence = useLicence();
  const canOpenModule = useCallback((module: ModuleKey): boolean => {
    if (!user) return false;
    if (!licenceAllowsModule(module, licence)) return false;
    if (user.role === 'client' || user.role === 'superadmin') return true;
    if (user.role === 'employee') {
      const held = Object.entries(user.permissions).filter(([, on]) => on === true).map(([k]) => k);
      if (opensEveryScreen(held)) return true;
    }
    return can(module);
  }, [user, can, licence]);
  const canOpenPath = useCallback((pathname: string): boolean => {
    const m = moduleForPath(pathname);
    return m ? canOpenModule(m) : true;
  }, [canOpenModule]);

  const canDeleteClients = useCallback(() => can('delete_clients'), [can]);
  const canEditFilingStatus = useCallback(() => can('edit_filing_status'), [can]);
  const canEditNoticeStatus = useCallback(() => can('edit_notice_status'), [can]);
  const canSignOffLawLibrary = useCallback(() => can('sign_off_law_library'), [can]);
  const canExportData = useCallback(() => can('export_data'), [can]);
  const canDelete2BRows = useCallback(() => can('delete_2b_rows'), [can]);
  const canManageRCMMasters = useCallback(() => can('manage_rcm_masters'), [can]);
  const canEditUpdateSheet = useCallback(() => can('edit_update_sheet'), [can]);
  const canImportExcel = useCallback(() => can('import_excel'), [can]);
  // Overriding an opening balance (Suspended Reco, GST Receivable Reco); the
  // database refuses an override without a reason (20261021120000).
  const canManualOverride = useCallback(() => can('manual_override'), [can]);
  const canDeleteReturnData = useCallback(() => can('delete_return_data'), [can]);
  const canWork2BImport = useCallback(() => can('work_2b_import'), [can]);
  const canClearData = useCallback(() => can('clear_data'), [can]);
  const canSendClientEmails = useCallback(() => can('send_client_emails'), [can]);
  const canManageEmailTemplates = useCallback(() => can('manage_email_templates'), [can]);
  const canOverrideBuAgreement = useCallback(() => can('override_bu_agreement'), [can]);
  // Roles decide every employee's controls: the duty Roles & responsibilities.
  const canManagePositions = useCallback(() => can('manage_roles'), [can]);
  const canChangeStaffLevel = useCallback(() => can('change_staff_level'), [can]);
  // A sign-in ends when a newer sign-in of the same person opens (one at a
  // time), when an administrator ends it, or when it signs out elsewhere:
  // checked every minute and whenever the tab comes back into view.
  useEffect(() => {
    if (!user) return;
    let stopped = false;
    const check = async () => {
      if (stopped || document.visibilityState === 'hidden') return;
      // Another tab of this browser signed in again (or signed out): follow it.
      const stored = getSessionToken();
      if (stored !== (user.sessionToken ?? null)) {
        stopped = true;
        window.location.reload();
        return;
      }
      // A failed read (network, RPC error) is tried again at the next check;
      // an ended or unknown session, or one that is not this user's own
      // (audit H7), signs this tab out.
      const st = await sessionStatus(stored);
      if (stopped || !st) return;
      if (sessionBelongsTo(st, user)) return;
      stopped = true;
      clearStoredSignIn();
      setSession(null);
      setUser(null);
      setPendingFirstLogin(null);
      toast.info('Please log in again', {
        description: st.status === 'active' ? 'This sign-in does not belong to the signed-in user.' : endedMessage(st.reason),
        duration: 15_000,
      });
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
  // Two separate duties, deliberately: raising a request and deciding it.
  // The database never lets anyone approve their own request.
  const canRequestAdvanceOverride = useCallback(() => can('override_advance_setoff'), [can]);
  const canManageAdvanceRegister = useCallback(() => can('manage_advance_register'), [can]);
  const canApproveAdvanceOverride = useCallback(() => can('approve_advance_override'), [can]);
  // Strict / Liberal 2B Reconciliation (held by the database too).
  const canManage2BLiberalMode = useCallback(() => can('switch_liberal_mode'), [can]);

  // ── Builder module ────────────────────────────────────────────────────────
  const canManageBuilderProjects = useCallback(() => can('manage_builder_projects'), [can]);
  const canManageBuilderUnits = useCallback(() => can('manage_builder_units'), [can]);
  const canEnterBuilderReceipts = useCallback(() => can('enter_builder_receipts'), [can]);
  const canPostBuEvent = useCallback(() => can('post_bu_event'), [can]);
  const canPostBuilderAdjustments = useCallback(() => can('post_builder_adjustments'), [can]);
  // A client's written instruction to skip RCM on TDR/FSI.
  const canApproveFsiConsent = useCallback(() => can('approve_fsi_consent'), [can]);
  const canViewBuilderReports = useCallback(() => can('view_builder_reports'), [can]);
  // Switching a client onto the fully-manual GSTR-1 path changes what "the return" is trusted to be.
  const canEditGstr1ImportMode = useCallback(() => can('edit_gstr1_import_mode'), [can]);
  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        isAuthenticated: !!user,
        isLoading,
        login,
        verifyLoginCode,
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
        canSignOffLawLibrary,
        canDeleteReturnData,
        canWork2BImport,
        canClearData,
        canSendClientEmails,
        canManageEmailTemplates,
        canManagePositions,
        canChangeStaffLevel,
        canOverrideBuAgreement,
        hasPermission,
        can,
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