import type { SupabaseClient } from '@supabase/supabase-js';
import {
  resolveEntitlements,
  activeAdminGrant,
  type AdminPlanAssignmentRecord,
  type CustomGrantRecord,
  type EntitlementRecord,
  type LimitRecord,
  type ResolveResult,
} from './resolver.ts';

/**
 * Reads the verified records for one authenticated user and resolves their
 * effective entitlements. Any read failure closes access: it never falls back
 * to a paid plan or to cached permissions.
 */
export async function loadUserEntitlements(
  client: SupabaseClient | null,
  userId: string
): Promise<ResolveResult> {
  if (!client) {
    return {
      ok: false,
      code: 'ENTITLEMENT_UNAVAILABLE',
      message: 'Entitlements could not be verified. Please try again.',
    };
  }

  const { data: allowanceSync, error: allowanceSyncError } = await client.rpc(
    'admin_plan_sync_monthly_allowance',
    { p_user_id: userId }
  );
  if (allowanceSyncError || !allowanceSync || allowanceSync.ok !== true) {
    console.error('[entitlements] monthly allowance sync failed', {
      userId,
      message: allowanceSyncError?.message ?? 'RPC returned no success result',
    });
    return {
      ok: false,
      code: 'ENTITLEMENT_UNAVAILABLE',
      message: 'Entitlements could not be verified. Please try again.',
    };
  }

  const [entitlementRes, limitsRes, customRes, creditsRes, assignmentRes] =
    await Promise.all([
      client
        .from('mavly_billing_entitlements')
        .select(
          'plan, status, current_period_start, current_period_end, billing_cycle, cancel_at_next_billing_date, provider_subscription_id'
        )
        .eq('mavly_user_id', userId)
        .maybeSingle(),
      client
        .from('plan_entitlement_limits')
        .select('plan_key, resource, limit_value'),
      client
        .from('custom_entitlement_grants')
        .select('status, features, credit_allocation, limits')
        .eq('user_id', userId)
        .maybeSingle(),
      client
        .from('user_credit_accounts')
        .select(
          'subscription_credits, admin_plan_credits, purchased_credits, total_available_credits'
        )
        .eq('user_id', userId)
        .maybeSingle(),
      // An administrator assignment outranks billing. A missing table must not
      // break plan resolution, so this read is allowed to fail softly.
      client
        .from('admin_plan_assignments')
        .select(
          'id, plan_key, status, starts_at, expires_at, custom_features, custom_credit_allocation, custom_limits'
        )
        .eq('user_id', userId)
        .eq('status', 'active')
        .order('created_at', { ascending: false })
        .limit(5),
    ]);

  if (
    entitlementRes.error ||
    limitsRes.error ||
    customRes.error ||
    assignmentRes.error
  ) {
    console.error('[entitlements] record read failed', {
      entitlement: entitlementRes.error?.message ?? null,
      limits: limitsRes.error?.message ?? null,
      custom: customRes.error?.message ?? null,
      adminAssignment: assignmentRes.error?.message ?? null,
    });
    return {
      ok: false,
      code: 'ENTITLEMENT_UNAVAILABLE',
      message: 'Entitlements could not be verified. Please try again.',
    };
  }

  // The first active, unexpired assignment wins. The resolver re-checks the
  // window against server time, so a stale row can never grant access.
  const assignmentRows = (assignmentRes.data ?? []) as AdminPlanAssignmentRecord[];
  const adminAssignment =
    assignmentRows.find((row) => activeAdminGrant(row, new Date())) ?? null;

  const creditRow = creditsRes.error ? null : creditsRes.data;
  const credits = creditRow
    ? {
        subscriptionCredits: String(creditRow.subscription_credits ?? '0'),
        adminPlanCredits: String(creditRow.admin_plan_credits ?? '0'),
        purchasedCredits: String(creditRow.purchased_credits ?? '0'),
        availableCredits: String(creditRow.total_available_credits ?? '0'),
      }
    : null;

  return resolveEntitlements({
    userId,
    entitlement: (entitlementRes.data as EntitlementRecord | null) ?? null,
    customGrant: (customRes.data as CustomGrantRecord | null) ?? null,
    limits: (limitsRes.data as LimitRecord[] | null) ?? [],
    adminAssignment,
    credits,
  });
}
