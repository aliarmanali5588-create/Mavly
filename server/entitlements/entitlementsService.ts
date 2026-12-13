import type { SupabaseClient } from '@supabase/supabase-js';
import {
  resolveEntitlements,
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

  const [entitlementRes, limitsRes, customRes, creditsRes] = await Promise.all([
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
        'subscription_credits, purchased_credits, total_available_credits'
      )
      .eq('user_id', userId)
      .maybeSingle(),
  ]);

  if (entitlementRes.error || limitsRes.error || customRes.error) {
    console.error('[entitlements] record read failed', {
      entitlement: entitlementRes.error?.message ?? null,
      limits: limitsRes.error?.message ?? null,
      custom: customRes.error?.message ?? null,
    });
    return {
      ok: false,
      code: 'ENTITLEMENT_UNAVAILABLE',
      message: 'Entitlements could not be verified. Please try again.',
    };
  }

  const creditRow = creditsRes.error ? null : creditsRes.data;
  const credits = creditRow
    ? {
        subscriptionCredits: String(creditRow.subscription_credits ?? '0'),
        purchasedCredits: String(creditRow.purchased_credits ?? '0'),
        availableCredits: String(creditRow.total_available_credits ?? '0'),
      }
    : null;

  return resolveEntitlements({
    userId,
    entitlement: (entitlementRes.data as EntitlementRecord | null) ?? null,
    customGrant: (customRes.data as CustomGrantRecord | null) ?? null,
    limits: (limitsRes.data as LimitRecord[] | null) ?? [],
    credits,
  });
}
