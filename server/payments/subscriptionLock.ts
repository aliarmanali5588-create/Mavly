/**
 * One-active-subscription lock.
 *
 * Mavly enforces a strict policy: once a user has a paid subscription (or one
 * that is still entitled until the end of its paid billing period, including a
 * scheduled cancellation), NO further subscription checkout or plan change is
 * allowed. The lock is evaluated server-side from authoritative billing rows
 * and is shared by every subscription purchase/change endpoint.
 */

export const ACTIVE_SUBSCRIPTION_LOCKED_CODE = 'ACTIVE_SUBSCRIPTION_LOCKED';
export const ACTIVE_SUBSCRIPTION_LOCKED_MESSAGE =
  'You already have an active subscription. Plan changes are unavailable until your current billing period ends.';

type Row = Record<string, unknown>;

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

const ACTIVE_STATUSES = new Set([
  'active',
  'trialing',
  'past_due',
  'paused',
  'unpaid',
]);
const CANCEL_GRACE_STATUSES = new Set(['cancelled', 'canceled']);
const TERMINAL_STATUSES = new Set(['expired', 'failed', 'inactive', 'none', '']);

/**
 * True when a subscription or entitlement row still represents a paid plan
 * that must block another subscription purchase.
 *
 * - active/trialing (and billing-attention states) block while the paid period
 *   has not ended; a missing period end is treated as still active.
 * - cancelled/canceled rows keep blocking until current_period_end passes, so
 *   scheduling a cancellation never unlocks plan switching early.
 * - expired/failed rows and rows whose paid period ended do not block, which
 *   allows selecting a new plan after the billing period actually ends.
 */
export function rowBlocksSubscriptionPurchase(
  row: Row | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!row || typeof row !== 'object') return false;

  const plan = readString(row.plan).toLowerCase();
  if (!plan || plan === 'free' || plan === 'none') return false;

  const status = readString(row.status).toLowerCase();
  if (TERMINAL_STATUSES.has(status)) return false;

  const periodEndMs = parseTimestampMs(
    row.current_period_end ?? row.currentPeriodEnd
  );
  // Once the paid period has actually ended, the subscription no longer
  // entitles the user and cannot block a fresh purchase.
  if (periodEndMs !== null && periodEndMs <= nowMs) return false;

  const cancelAtNext =
    row.cancel_at_next_billing_date === true ||
    row.cancelAtNextBillingDate === true;

  if (CANCEL_GRACE_STATUSES.has(status)) {
    if (periodEndMs !== null) return true;
    return cancelAtNext;
  }

  if (ACTIVE_STATUSES.has(status)) {
    // Active/trialing with no period end is still considered in force.
    return true;
  }

  // Unknown status with an explicit scheduled-cancel flag is still blocking.
  return cancelAtNext;
}

export function hasBlockingSubscriptionState(
  subscriptionRows: Row[] | null | undefined,
  entitlementRow: Row | Row[] | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (Array.isArray(subscriptionRows)) {
    for (const row of subscriptionRows) {
      if (rowBlocksSubscriptionPurchase(row, nowMs)) return true;
    }
  }
  if (entitlementRow) {
    const entries = Array.isArray(entitlementRow)
      ? (entitlementRow as Row[])
      : [entitlementRow as Row];
    for (const row of entries) {
      if (rowBlocksSubscriptionPurchase(row, nowMs)) return true;
    }
  }
  return false;
}

export interface SubscriptionLockState {
  ok: boolean;
  blocking: boolean;
  /** Present when the authoritative state could not be read. */
  errorMessage?: string;
}

/**
 * Reads both authoritative billing tables for one user and decides whether a
 * subscription checkout/plan change must be rejected.
 */
export async function loadSubscriptionLockState(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  userId: string,
  nowMs: number = Date.now()
): Promise<SubscriptionLockState> {
  if (!db) {
    return { ok: false, blocking: false, errorMessage: 'Billing storage is unavailable.' };
  }

  const [subscriptionsResult, entitlementResult] = await Promise.all([
    db
      .from('mavly_subscriptions')
      .select(
        'provider_subscription_id, status, plan, billing_cycle, current_period_end, cancel_at_next_billing_date'
      )
      .eq('user_id', userId),
    db
      .from('mavly_billing_entitlements')
      .select(
        'plan, status, billing_cycle, provider_subscription_id, current_period_end, cancel_at_next_billing_date'
      )
      .eq('mavly_user_id', userId)
      .maybeSingle(),
  ]);

  if (subscriptionsResult?.error || entitlementResult?.error) {
    return {
      ok: false,
      blocking: false,
      errorMessage:
        subscriptionsResult?.error?.message ??
        entitlementResult?.error?.message ??
        'Subscription state could not be read.',
    };
  }

  const rawSubs = subscriptionsResult?.data;
  const subscriptionRows: Row[] = (Array.isArray(rawSubs) ? rawSubs : []).filter(
    (row): row is Row => {
      if (!row || typeof row !== 'object') return false;
      const rowUserId = (row as Row).user_id;
      return !rowUserId || rowUserId === userId;
    }
  );

  let entitlementRow = entitlementResult?.data as Row | Row[] | null | undefined;
  if (Array.isArray(entitlementRow)) {
    entitlementRow = entitlementRow.filter((row) => {
      const rowUserId = row?.mavly_user_id;
      return !rowUserId || rowUserId === userId;
    });
  } else if (entitlementRow && typeof entitlementRow === 'object') {
    const rowUserId = (entitlementRow as Row).mavly_user_id;
    if (rowUserId && rowUserId !== userId) entitlementRow = null;
  }

  return {
    ok: true,
    blocking: hasBlockingSubscriptionState(
      subscriptionRows,
      entitlementRow as Row | Row[] | null | undefined,
      nowMs
    ),
  };
}

/* -------------------------------------------------------------------------- */
/* In-process per-user serialization for concurrent checkout attempts          */
/* -------------------------------------------------------------------------- */

interface InFlightLock {
  token: string;
  expiresAt: number;
}

const inFlightCheckoutLocks = new Map<string, InFlightLock>();
const LOCK_TTL_MS = 2 * 60 * 1000;

/**
 * Reserves the subscription checkout slot for one user. Returns null when
 * another subscription checkout request is already in flight, so two
 * simultaneous requests can never both reach the provider checkout call.
 */
export function acquireSubscriptionCheckoutLock(userId: string): string | null {
  const now = Date.now();
  const existing = inFlightCheckoutLocks.get(userId);
  if (existing && existing.expiresAt > now) return null;

  const token = `${userId}:${now}:${Math.random().toString(36).slice(2, 10)}`;
  inFlightCheckoutLocks.set(userId, {
    token,
    expiresAt: now + LOCK_TTL_MS,
  });
  return token;
}

export function releaseSubscriptionCheckoutLock(
  userId: string,
  token: string
): void {
  const existing = inFlightCheckoutLocks.get(userId);
  if (existing && existing.token === token) {
    inFlightCheckoutLocks.delete(userId);
  }
}

/** Test helper: clears any lingering in-flight reservations. */
export function resetSubscriptionCheckoutLocksForTests(): void {
  inFlightCheckoutLocks.clear();
}
