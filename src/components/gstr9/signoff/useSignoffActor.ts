import { useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import type { SignoffActor } from '@/lib/gstr9/signoffFlow';

/** The signed-in user as the sign-off rules see them (signoffFlow.ts), by their duties. The database looks them up again by id. */
export function useSignoffActor(): SignoffActor {
  const { user, isStaffRole, canUnlockSheets, can } = useAuth();
  const isStaff = isStaffRole();
  const canUnlock = canUnlockSheets();
  const mayReview = can('review_lock_annual');
  const canAllot = can('allot_annual');
  const mayReturn = can('return_annual_working');
  const mayOverride = can('override_annual_signoff');
  const mayWithdrawOthers = can('withdraw_annual_verification');
  const mayEditPrepared = can('edit_annual_prepared');
  const mayEditVerified = can('edit_annual_verified');
  return useMemo(() => {
    const role = user?.role ?? 'client';
    return {
      id: user?.id ?? '',
      name: user?.firstName || user?.email || 'staff',
      role,
      isStaff,
      mayReview: isStaff && mayReview,
      canAllot: isStaff && canAllot,
      mayReturn: isStaff && mayReturn,
      mayOverride: isStaff && mayOverride,
      mayWithdrawOthers: isStaff && mayWithdrawOthers,
      mayEditPrepared: isStaff && mayEditPrepared,
      mayEditVerified: isStaff && mayEditVerified,
      canUnlock: isStaff && canUnlock,
    };
  }, [user?.id, user?.firstName, user?.email, user?.role, isStaff, canUnlock, mayReview, canAllot, mayReturn, mayOverride, mayWithdrawOthers, mayEditPrepared, mayEditVerified]);
}
