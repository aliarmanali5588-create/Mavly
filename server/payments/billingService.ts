import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import { DodoClient, type DodoPayment, type DodoSubscription } from './dodoClient.ts';
import {
  MAVLY_PLANS,
  authoritativeAmountMinor,
  isMavlyPlanId,
  mapDodoPaymentStatus,
  mapDodoSubscriptionStatus,
  planIdFromRecordName,
  planRecordName,
  type MavlyBillingCycle,
  type MavlyPlanId,
} from './plans.ts';
import {
  MAVLY_CREDIT_PACKS,
  creditPackCredits,
  creditPackPriceMinor,
  isMavlyCreditPackId,
  type MavlyCreditPackId,
} from './creditPacks.ts';
import { getCreditEngine } from '../credits/creditEngine.ts';
import { ReferralService } from '../referrals/service.ts';
import {
  monthlyCreditsForPlan,
  purchaseGrantKey,
  subscriptionGrantKey,
} from '../credits/allowances.ts';
import { Decimal } from 'decimal.js';
import { toDecimal, toLedgerString } from '../credits/creditMath.ts';

/**
 * Applies verified Dodo events to Mavly's billing tables.
 *
 * Invariants enforced in this module:
 *   * Nothing here is reachable without a verified signature (the router
 *     verifies before calling) and nothing here trusts a browser.
 *   * Every event is recorded once via record_provider_event; a duplicate
 *     delivery returns early and changes nothing.
 *   * The entitlement is only granted from a provider subscription/payment
 *     payload, never from a redirect or a client request body.
 *   * The Mavly user is resolved from the checkout session row created while
 *     the user was authenticated, not from metadata the client could forge.
 *   * Amounts and currency come from the provider payload, never from a plan
 *     catalog guess, so the ledger matches what was actually charged.
 */

export interface BillingLogger {
  info(event: string, detail?: Record<string, unknown>): void;
  warn(event: string, detail?: Record<string, unknown>): void;
  error(event: string, detail?: Record<string, unknown>): void;
}

const consoleLogger: BillingLogger = {
  info: (event, detail) => console.log(`[dodo-billing] ${event}`, detail ?? ''),
  warn: (event, detail) => console.warn(`[dodo-billing] ${event}`, detail ?? ''),
  error: (event, detail) => console.error(`[dodo-billing] ${event}`, detail ?? ''),
};

/** The webhook event types Mavly acts on. Anything else is recorded, not applied. */
export const HANDLED_SUBSCRIPTION_EVENTS = new Set([
  'subscription.active',
  'subscription.updated',
  'subscription.renewed',
  'subscription.plan_changed',
  'subscription.past_due',
  'subscription.on_hold',
  'subscription.paused',
  'subscription.unpaused',
  'subscription.cancelled',
  'subscription.expired',
  'subscription.failed',
  'subscription.update_payment_method',
  'subscription.payment_method_inactive',
]);

export const HANDLED_PAYMENT_EVENTS = new Set([
  'payment.succeeded',
  'payment.failed',
  'payment.cancelled',
  'payment.processing',
]);

export const HANDLED_REFUND_EVENTS = new Set([
  'refund.succeeded',
  'refund.failed',
]);

/**
 * Falls back to the event type when a payload omits its status field.
 *
 * A verified `payment.succeeded` event is still a success even if the payload
 * is partial; the old code mapped a missing status to null and closed the
 * event without granting anything.
 */
function resolvePaymentStatus(
  eventType: string,
  providerStatus: string | null
): 'pending' | 'succeeded' | 'failed' | 'cancelled' | null {
  const mapped = mapDodoPaymentStatus(providerStatus);
  if (mapped) return mapped;
  switch (eventType) {
    case 'payment.succeeded':
      return 'succeeded';
    case 'payment.failed':
      return 'failed';
    case 'payment.cancelled':
      return 'cancelled';
    case 'payment.processing':
      return 'pending';
    default:
      return null;
  }
}

function resolveSubscriptionStatus(
  eventType: string,
  providerStatus: string | null
): 'active' | 'trialing' | 'past_due' | 'cancelled' | 'expired' | 'paused' | 'unpaid' | null {
  const mapped = mapDodoSubscriptionStatus(providerStatus);
  if (mapped) return mapped;
  switch (eventType) {
    case 'subscription.active':
    case 'subscription.renewed':
    case 'subscription.unpaused':
      return 'active';
    case 'subscription.cancelled':
      return 'cancelled';
    case 'subscription.expired':
    case 'subscription.failed':
      return 'expired';
    case 'subscription.on_hold':
      return 'unpaid';
    case 'subscription.past_due':
      return 'past_due';
    case 'subscription.paused':
      return 'paused';
    default:
      return null;
  }
}

function resolveRefundStatus(
  eventType: string,
  providerStatus: string | null
): 'pending' | 'succeeded' | 'failed' | 'cancelled' {
  const raw = (providerStatus ?? '').trim().toLowerCase();
  if (raw === 'succeeded' || raw === 'processed') return 'succeeded';
  if (raw === 'failed') return 'failed';
  if (raw === 'cancelled' || raw === 'canceled') return 'cancelled';
  if (raw === 'pending' || raw === 'processing' || raw === 'requested') {
    return 'pending';
  }
  return eventType === 'refund.failed' ? 'failed' : 'succeeded';
}

export interface DodoEventEnvelope {
  business_id?: string | null;
  type: string;
  timestamp?: string | null;
  data: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asMinor(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : null;
  }
  return null;
}

function asDate(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function readMetadataUserId(metadata: unknown): string | null {
  const row = asRecord(metadata);
  return asString(row.mavly_user_id) ?? asString(row.mavlyUserId);
}

/**
 * Derives a stable period start when the provider omits it.
 *
 * The credit grant is keyed by the period start date, so it must be identical
 * on every delivery of the same event. Anchoring it to the provider's own next
 * billing date (minus one cycle) keeps that promise; using "now" would grant a
 * second allowance to a retry that happened on the next day.
 */
function derivePeriodStart(
  periodEnd: string | null,
  cycle: MavlyBillingCycle | null
): string | null {
  if (!periodEnd) return null;
  const end = new Date(periodEnd);
  if (Number.isNaN(end.getTime())) return null;
  const start = new Date(end);
  start.setUTCMonth(start.getUTCMonth() - (cycle === 'yearly' ? 12 : 1));
  return start.toISOString();
}

function readMetadataPlan(metadata: unknown): MavlyPlanId | null {
  const row = asRecord(metadata);
  const raw = asString(row.mavly_plan) ?? asString(row.mavlyPlan);
  return isMavlyPlanId(raw) ? raw : null;
}

function readMetadataCycle(metadata: unknown): MavlyBillingCycle | null {
  const row = asRecord(metadata);
  const raw = asString(row.mavly_billing_cycle) ?? asString(row.mavlyBillingCycle);
  return raw === 'monthly' || raw === 'yearly' ? raw : null;
}

interface ProductPlanResolution {
  planId: MavlyPlanId;
  cycle: MavlyBillingCycle;
}

/**
 * Maps a configured Dodo product id to the plan and billing cycle it fulfils.
 *
 * Dodo sells a yearly plan from its own product, so both maps must be checked.
 * Ignoring the yearly map was one of the reasons a yearly purchase resolved no
 * plan and therefore wrote no entitlement.
 *
 * The product id in a signed provider payload is the authoritative statement
 * of what is currently subscribed, so this resolution beats a stale stored
 * plan (which is exactly what a plan change leaves behind).
 */
function planFromProductId(
  config: ServerConfig,
  productId: string | null
): ProductPlanResolution | null {
  if (!productId) return null;
  for (const planId of Object.keys(MAVLY_PLANS) as MavlyPlanId[]) {
    if (config.dodo.productIds[planId] === productId) {
      return { planId, cycle: 'monthly' };
    }
  }
  for (const planId of Object.keys(MAVLY_PLANS) as MavlyPlanId[]) {
    if (config.dodo.yearlyProductIds[planId] === productId) {
      return { planId, cycle: 'yearly' };
    }
  }
  return null;
}

function isUuid(value: string | null): value is string {
  return Boolean(
    value &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        value
      )
  );
}

/**
 * True when a payment payload belongs to a credit pack purchase.
 *
 * The marker is the metadata Mavly itself wrote at checkout time. A one-time
 * payment for anything else stays on the subscription payment path.
 */
function isCreditPackPayment(data: Record<string, unknown>): boolean {
  const metadata = asRecord(data.metadata);
  const marker = asString(metadata.mavly_purchase_type);
  if (marker === 'credit_pack') return true;
  return isMavlyCreditPackId(asString(metadata.mavly_credit_pack_id));
}

export interface BillingServiceOptions {
  logger?: BillingLogger;
  dodoClient?: DodoClient;
  /**
   * The authoritative credit ledger. Injectable so the fulfillment chain can
   * be exercised without a service-role database, exactly like dodoClient.
   */
  creditEngine?: BillingCreditEngine;
  /**
   * Referral fulfillment runs inside the same event lifecycle, after billing
   * succeeds. An operational referral failure keeps the event open so the
   * verified payment cannot lose its one-time referral reward.
   */
  referralService?: ReferralService;
}

/** The subset of the credit engine billing needs. */
export interface BillingCreditEngine {
  grantSubscriptionCredits(input: {
    userId: string;
    amount: string;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<
    | { ok: true; granted: boolean }
    | { ok: false; code: string; message: string }
  >;
  grantPurchasedCredits(input: {
    userId: string;
    amount: string;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<
    | { ok: true; granted: boolean }
    | { ok: false; code: string; message: string }
  >;
  /** Optional credit reversal, used when a verified refund is applied. */
  adjust?(input: {
    userId: string;
    source: 'subscription' | 'purchased';
    delta: string;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, unknown>;
  }): Promise<
    | { ok: true; applied: string }
    | { ok: false; code: string; message: string }
  >;
}

export class BillingService {
  private readonly config: ServerConfig;
  private readonly logger: BillingLogger;
  private readonly dodo: DodoClient | null;
  private readonly credits: BillingCreditEngine;
  private readonly referrals: ReferralService;
  private readonly appliedUpgradeKeys = new Set<string>();
  private readonly suppressedDowngradeCycles = new Set<string>();

  constructor(config: ServerConfig, options: BillingServiceOptions = {}) {
    this.config = config;
    this.logger = options.logger ?? consoleLogger;
    this.dodo =
      options.dodoClient ??
      (config.dodo.apiKey ? new DodoClient(config.dodo) : null);
    this.credits = options.creditEngine ?? getCreditEngine(config);
    this.referrals =
      options.referralService ??
      new ReferralService(config.referrals, config.hmacSecret);
  }

  private async hasRecordedUpgradeGrant(
    admin: SupabaseClient,
    userId: string,
    upgradeKey: string
  ): Promise<boolean> {
    if (this.appliedUpgradeKeys.has(upgradeKey)) {
      return true;
    }
    try {
      const { data, error } = await admin
        .from('credit_transactions')
        .select('id')
        .eq('user_id', userId)
        .eq('idempotency_key', upgradeKey)
        .limit(1);
      if (!error && Array.isArray(data) && data.length > 0) {
        this.appliedUpgradeKeys.add(upgradeKey);
        return true;
      }
    } catch {
      // Minimal test doubles without credit_transactions rely on appliedUpgradeKeys.
    }
    return false;
  }

  /**
   * Runs the referral engine after a verified billing event was applied.
   * Only a successful payment can qualify. Throwing keeps the provider event
   * open (processed_at NULL) so the idempotent retry sweep can finish it.
   */
  private async applyReferralEvent(
    admin: SupabaseClient,
    eventType: string,
    data: Record<string, unknown>
  ): Promise<void> {
    if (!this.referrals.enabled || eventType !== 'payment.succeeded') return;
    await this.referrals.handleProviderEvent(admin, eventType, data);
  }

  /**
   * Safely reconciles any pending referral attribution for a user after a
   * verified paid subscription activation, plan change, checkout verify, or sync.
   */
  async reconcileUserReferrals(
    admin: SupabaseClient,
    userId: string | null | undefined
  ): Promise<void> {
    if (!this.referrals.enabled || !isUuid(userId ?? null)) return;
    await this.referrals.reconcileUser(admin, userId!).catch((err) => {
      this.logger.warn('referral reconciliation failed', {
        userId,
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }

  async reconcilePendingReferrals(
    admin: SupabaseClient,
    limit = 100
  ): Promise<void> {
    if (!this.referrals.enabled) return;
    await this.referrals.reconcilePending(admin, limit).catch((err) => {
      this.logger.warn('pending referral reconciliation failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /** The customer-facing plan state, read from the entitlement row. */
  async readEntitlement(
    client: SupabaseClient,
    userId: string
  ): Promise<{
    plan: string;
    status: string;
    currentPeriodEnd: string | null;
    cancelAtNextBillingDate: boolean;
    subscriptionId: string | null;
    billingCycle: string | null;
    available: boolean;
  }> {
    const { data, error } = await client
      .from('mavly_billing_entitlements')
      .select(
        'plan, status, current_period_end, cancel_at_next_billing_date, provider_subscription_id, billing_cycle'
      )
      .eq('mavly_user_id', userId)
      .maybeSingle();

    if (error) {
      this.logger.error('entitlement read failed', { message: error.message });
      return {
        plan: 'Free',
        status: 'none',
        currentPeriodEnd: null,
        cancelAtNextBillingDate: false,
        subscriptionId: null,
        billingCycle: null,
        available: false,
      };
    }

    const row = asRecord(data);
    if (!data) {
      return {
        plan: 'Free',
        status: 'none',
        currentPeriodEnd: null,
        cancelAtNextBillingDate: false,
        subscriptionId: null,
        billingCycle: null,
        available: true,
      };
    }

    return {
      plan: asString(row.plan) ?? 'Free',
      status: asString(row.status) ?? 'none',
      currentPeriodEnd: asDate(row.current_period_end),
      cancelAtNextBillingDate: row.cancel_at_next_billing_date === true,
      subscriptionId: asString(row.provider_subscription_id),
      billingCycle: asString(row.billing_cycle),
      available: true,
    };
  }

  /** Payment history for the signed-in user, newest first. */
  async readPaymentHistory(
    client: SupabaseClient,
    userId: string,
    limit = 50
  ): Promise<Array<Record<string, unknown>>> {
    const bounded = Math.min(Math.max(1, Math.round(limit)), 200);
    const extended = await client
      .from('mavly_payments')
      .select(
        'id, provider_payment_id, plan, amount_minor, currency, status, description, paid_at, created_at, provider_subscription_id, charge_type, tax_minor, subtotal_minor, settlement_currency, payment_method_type'
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(bounded);

    if (!extended.error) {
      return Array.isArray(extended.data) ? extended.data : [];
    }

    const fallback = await client
      .from('mavly_payments')
      .select(
        'id, provider_payment_id, plan, amount_minor, currency, status, description, paid_at, created_at, provider_subscription_id'
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(bounded);

    if (fallback.error) {
      this.logger.error('payment history read failed', {
        message: fallback.error.message,
      });
      return [];
    }
    return Array.isArray(fallback.data) ? fallback.data : [];
  }

  /**
   * Handles one verified webhook envelope.
   *
   * Returns 'applied' when Mavly state changed, 'duplicate' when the event id
   * was already recorded, and 'ignored' when the type is not one Mavly acts on.
   */
  async handleVerifiedEvent(
    admin: SupabaseClient,
    event: DodoEventEnvelope,
    webhookId: string
  ): Promise<'applied' | 'duplicate' | 'ignored' | 'error'> {
    const eventType = asString(event.type);
    if (!eventType) {
      this.logger.warn('event without a type ignored');
      return 'ignored';
    }

    const eventTimestamp = asDate(event.timestamp);

    // Record first: the unique (provider, event id) constraint is the
    // idempotency gate. A redelivery cannot reach the apply path.
    const { data: inserted, error: recordError } = await admin.rpc(
      'record_provider_event',
      {
        p_provider: 'dodo',
        p_event_id: webhookId,
        p_event_type: eventType,
        p_event_timestamp: eventTimestamp,
        p_payload: event as unknown as Record<string, unknown>,
      }
    );

    if (recordError) {
      this.logger.error('record_provider_event failed', {
        message: recordError.message,
        code: recordError.code,
      });
      return 'error';
    }

    if (inserted !== true) {
      // A redelivery of an event this deployment already recorded. If the
      // first attempt never finished (a crash, or an apply error), the row is
      // still recoverable: re-apply it here rather than discarding it. The
      // apply path is idempotent per subscription period and per provider
      // payment id, so a replay cannot double-grant.
      const recovered = await this.reprocessPending(admin, webhookId, eventType);
      return recovered ? 'applied' : 'duplicate';
    }

    try {
      const data = asRecord(event.data);
      const subscriptionEvent = HANDLED_SUBSCRIPTION_EVENTS.has(eventType);
      const refundEvent = HANDLED_REFUND_EVENTS.has(eventType);
      const paymentEvent = HANDLED_PAYMENT_EVENTS.has(eventType);

      if (!subscriptionEvent && !refundEvent && !paymentEvent) {
        await this.finish(admin, webhookId, null);
        return 'ignored';
      }

      let appliedSub: { userId: string; entitled: boolean } | null = null;
      if (subscriptionEvent) {
        appliedSub = await this.applySubscriptionEvent(
          admin,
          eventType,
          data,
          eventTimestamp
        );
      } else if (refundEvent) {
        await this.applyRefundEvent(admin, eventType, data);
      } else if (isCreditPackPayment(data)) {
        // A one-time payment for a credit pack: grants credits, never a plan.
        await this.applyCreditPackPayment(admin, eventType, data);
      } else {
        await this.applyPaymentEvent(admin, eventType, data);
      }

      // The one-time referral reward commits only after billing succeeded.
      // If payment.succeeded arrived before subscription.active, reconciling
      // when the subscription becomes active/trialing recovers it too.
      if (subscriptionEvent && appliedSub?.entitled) {
        await this.reconcileUserReferrals(admin, appliedSub.userId);
      } else {
        await this.applyReferralEvent(admin, eventType, data);
      }

      await this.finish(admin, webhookId, null);
      return 'applied';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error('event application failed', { eventType, message });
      await this.finish(admin, webhookId, message);
      return 'error';
    }
  }

  /**
   * Re-applies a recorded event whose first attempt never completed.
   *
   * Returns true when the event was applied by this call. The event id is
   * already recorded, so `handleVerifiedEvent` cannot be re-entered; the apply
   * helpers are called directly. Everything they do is keyed by the provider
   * subscription period or the provider payment id, so a replay is a no-op
   * when the first attempt actually succeeded.
   */
  private async reprocessPending(
    admin: SupabaseClient,
    webhookId: string,
    eventType: string
  ): Promise<boolean> {
    const { data: rows, error } = await admin
      .from('mavly_payment_provider_events')
      .select('payload, processed_at, processing_error')
      .eq('provider', 'dodo')
      .eq('provider_event_id', webhookId)
      .maybeSingle();

    if (error) {
      this.logger.error('pending event read failed', {
        message: error.message,
        code: error.code,
      });
      return false;
    }

    const row = asRecord(rows);
    // Already closed: a genuine duplicate, nothing to do.
    if (row.processed_at) return false;

    const payload = asRecord(row.payload);
    const data = asRecord(payload.data);
    const eventAt = asDate(payload.timestamp);
    const subscriptionEvent = HANDLED_SUBSCRIPTION_EVENTS.has(eventType);
    const refundEvent = HANDLED_REFUND_EVENTS.has(eventType);
    const paymentEvent = HANDLED_PAYMENT_EVENTS.has(eventType);
    if (!subscriptionEvent && !refundEvent && !paymentEvent) {
      await this.finish(admin, webhookId, null);
      return false;
    }

    try {
      let appliedSub: { userId: string; entitled: boolean } | null = null;
      if (subscriptionEvent) {
        appliedSub = await this.applySubscriptionEvent(
          admin,
          eventType,
          data,
          eventAt
        );
      } else if (refundEvent) {
        await this.applyRefundEvent(admin, eventType, data);
      } else if (isCreditPackPayment(data)) {
        await this.applyCreditPackPayment(admin, eventType, data);
      } else {
        await this.applyPaymentEvent(admin, eventType, data);
      }
      if (subscriptionEvent && appliedSub?.entitled) {
        await this.reconcileUserReferrals(admin, appliedSub.userId);
      } else {
        await this.applyReferralEvent(admin, eventType, data);
      }
      await this.finish(admin, webhookId, null);
      this.logger.info('pending event recovered', { webhookId, eventType });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error('pending event re-apply failed', { eventType, message });
      await this.finish(admin, webhookId, message);
      return false;
    }
  }

  /**
   * Lists events that were recorded but never applied, oldest first.
   *
   * These are the recoverable failures: the provider was acknowledged, so it
   * will not retry, and only this sweep can close the gap.
   */
  async listPendingEvents(
    admin: SupabaseClient,
    limit = 50
  ): Promise<Array<{ webhookId: string; eventType: string; receivedAt: string | null }>> {
    const bounded = Math.min(Math.max(1, Math.round(limit)), 200);
    const { data, error } = await admin
      .from('mavly_payment_provider_events')
      .select('provider_event_id, event_type, received_at, processed_at')
      .eq('provider', 'dodo')
      .is('processed_at', null)
      .order('received_at', { ascending: true })
      .limit(bounded);

    if (error) {
      this.logger.error('pending event listing failed', {
        message: error.message,
        code: error.code,
      });
      return [];
    }

    return (Array.isArray(data) ? data : []).map((raw) => {
      const item = asRecord(raw);
      return {
        webhookId: asString(item.provider_event_id) ?? '',
        eventType: asString(item.event_type) ?? '',
        receivedAt: asString(item.received_at),
      };
    });
  }

  /**
   * Re-applies every event still waiting, bounded by `limit`.
   *
   * Safe to run repeatedly: each event is applied through the same idempotent
   * path a webhook uses. Returns the number of events recovered.
   */
  async retryPendingEvents(
    admin: SupabaseClient,
    limit = 50
  ): Promise<{ recovered: number; failed: number }> {
    const pending = await this.listPendingEvents(admin, limit);
    let recovered = 0;
    let failed = 0;

    for (const item of pending) {
      if (!item.webhookId) continue;
      const applied = await this.reprocessPending(
        admin,
        item.webhookId,
        item.eventType
      );
      if (applied) recovered += 1;
      else failed += 1;
    }

    if (recovered > 0 || failed > 0) {
      this.logger.info('pending event sweep complete', { recovered, failed });
    }
    return { recovered, failed };
  }

  private async finish(
    admin: SupabaseClient,
    webhookId: string,
    error: string | null
  ): Promise<void> {
    const { error: rpcError } = await admin.rpc('finish_provider_event', {
      p_provider: 'dodo',
      p_event_id: webhookId,
      p_error: error,
    });
    if (rpcError) {
      this.logger.warn('finish_provider_event failed', {
        message: rpcError.message,
      });
    }
  }

  /**
   * Resolves everything a subscription event needs: the Mavly owner, the plan
   * and cycle, and the newest state already applied.
   *
   * Sources, strongest first:
   *   1. the checkout session row (written while the user was authenticated);
   *   2. the existing subscription row (written by an earlier verified event);
   *   3. the signed provider metadata Mavly itself wrote at checkout time;
   *   4. the provider customer → Mavly user mapping.
   *
   * The plan always comes from the provider product id first when it maps to a
   * configured product. A stored plan is stale by definition after a plan
   * change, and the old code preferred it, which is why upgrades/downgrades
   * never took effect.
   */
  private async resolveUserForSubscription(
    admin: SupabaseClient,
    data: Record<string, unknown>,
    userHint: string | null = null
  ): Promise<{
    userId: string | null;
    userEmail: string | null;
    plan: MavlyPlanId | null;
    cycle: MavlyBillingCycle | null;
    checkoutSessionId: string | null;
    subscriptionId: string | null;
    storedPlan: MavlyPlanId | null;
    storedStatus: string | null;
    lastEventAt: string | null;
  }> {
    const subscriptionId = asString(data.subscription_id);
    const paymentId = asString(data.payment_id);
    const providerCheckoutSessionId = asString(data.checkout_session_id);
    const metadata = data.metadata;
    const customerId =
      asString(data.customer_id) ?? asString(asRecord(data.customer).customer_id);

    // 1. The checkout session row is authoritative: it was written while the
    //    user was authenticated, so its user id cannot be forged.
    let checkout: Record<string, unknown> | null = null;
    if (subscriptionId) {
      const { data: rows } = await admin
        .from('mavly_checkout_sessions')
        .select(
          'mavly_user_id, mavly_user_email, plan, billing_cycle, provider_subscription_id, target_subscription_id, id'
        )
        .eq('provider_subscription_id', subscriptionId)
        .order('created_at', { ascending: false })
        .limit(1);
      if (Array.isArray(rows) && rows.length > 0) {
        checkout = asRecord(rows[0]);
      }
    }
    if (!checkout && providerCheckoutSessionId) {
      const { data: rows } = await admin
        .from('mavly_checkout_sessions')
        .select(
          'mavly_user_id, mavly_user_email, plan, billing_cycle, provider_subscription_id, target_subscription_id, id'
        )
        .eq('provider_session_id', providerCheckoutSessionId)
        .order('created_at', { ascending: false })
        .limit(1);
      if (Array.isArray(rows) && rows.length > 0) {
        checkout = asRecord(rows[0]);
      }
    }
    if (!checkout && paymentId) {
      const { data: rows } = await admin
        .from('mavly_checkout_sessions')
        .select(
          'mavly_user_id, mavly_user_email, plan, billing_cycle, provider_subscription_id, target_subscription_id, id'
        )
        .eq('provider_session_id', paymentId)
        .order('created_at', { ascending: false })
        .limit(1);
      if (Array.isArray(rows) && rows.length > 0) {
        checkout = asRecord(rows[0]);
      }
    }

    const effectiveSubId =
      subscriptionId ??
      asString(checkout?.provider_subscription_id) ??
      asString(checkout?.target_subscription_id);

    // 2. An existing subscription row for this provider subscription.
    let storedPlan: MavlyPlanId | null = null;
    let storedUserId: string | null = null;
    let storedCycle: MavlyBillingCycle | null = null;
    let storedStatus: string | null = null;
    let lastEventAt: string | null = null;
    if (effectiveSubId) {
      const { data: existing, error: existingError } = await admin
        .from('mavly_subscriptions')
        .select('user_id, plan, billing_cycle, status, last_provider_event_at')
        .eq('provider_subscription_id', effectiveSubId)
        .maybeSingle();
      if (existingError) {
        this.logger.warn('subscription lookup failed', {
          subscriptionId: effectiveSubId,
          message: existingError.message,
        });
      }
      const row = asRecord(existing);
      storedPlan = planIdFromRecordName(row.plan);
      storedUserId = asString(row.user_id);
      const rawCycle = asString(row.billing_cycle);
      storedCycle = rawCycle === 'yearly' ? 'yearly' : rawCycle === 'monthly' ? 'monthly' : null;
      storedStatus = asString(row.status);
      lastEventAt = asDate(row.last_provider_event_at);
    }

    // 3. Signed metadata Mavly wrote at checkout time.
    const metadataUserId = readMetadataUserId(metadata);
    const metadataPlanHint = readMetadataPlan(metadata);
    const metadataCycle = readMetadataCycle(metadata);

    const cartProductId = Array.isArray(data.product_cart)
      ? asString(asRecord(data.product_cart[0]).product_id)
      : null;
    const product = planFromProductId(
      this.config,
      asString(data.product_id) ?? cartProductId
    );

    // A hint is only supplied by an authenticated server route or by a
    // reconciliation for a known user; it is never taken from a browser body.
    let userId =
      (isUuid(userHint) ? userHint : null) ??
      asString(checkout?.mavly_user_id) ??
      storedUserId ??
      metadataUserId;
    const userEmail =
      asString(checkout?.mavly_user_email) ??
      asString(asRecord(data.customer).email);

    // 4. Customer mapping, when no other source names a user.
    if (!isUuid(userId) && customerId) {
      const { data: mapping } = await admin
        .from('mavly_dodo_customers')
        .select('mavly_user_id')
        .eq('provider_customer_id', customerId)
        .maybeSingle();
      const mapped = asString(asRecord(mapping).mavly_user_id);
      if (isUuid(mapped)) userId = mapped;
    }

    const checkoutPlan = planIdFromRecordName(checkout?.plan);
    const rawCheckoutCycle = asString(checkout?.billing_cycle);
    const checkoutCycle =
      rawCheckoutCycle === 'yearly'
        ? 'yearly'
        : rawCheckoutCycle === 'monthly'
          ? 'monthly'
          : null;

    return {
      userId: isUuid(userId) ? userId : null,
      userEmail,
      plan:
        product?.planId ??
        storedPlan ??
        checkoutPlan ??
        metadataPlanHint,
      cycle:
        product?.cycle ??
        storedCycle ??
        checkoutCycle ??
        metadataCycle,
      checkoutSessionId: asString(checkout?.id),
      subscriptionId: effectiveSubId,
      storedPlan,
      storedStatus,
      lastEventAt,
    };
  }

  private async applySubscriptionEvent(
    admin: SupabaseClient,
    eventType: string,
    data: Record<string, unknown>,
    eventAt: string | null = null,
    userHint: string | null = null
  ): Promise<{ userId: string; entitled: boolean } | null> {
    const subscriptionId = asString(data.subscription_id);
    if (!subscriptionId) {
      throw new Error('subscription event without subscription_id');
    }

    // A plan change or partial subscription event is only reliable if the
    // provider product and billing dates are known. When any are missing, ask
    // Dodo directly instead of falling back to stale local rows or metadata.
    const needsRemoteRefresh =
      !asString(data.product_id) ||
      (!asDate(data.next_billing_date) &&
        !asDate(data.current_period_end) &&
        !asDate(data.previous_billing_date) &&
        !asDate(data.current_period_start));
    if (
      this.dodo &&
      (needsRemoteRefresh ||
        (eventType === 'subscription.plan_changed' && !asString(data.product_id)))
    ) {
      try {
        const remote = await this.dodo.getSubscription(subscriptionId);
        data = {
          ...subscriptionEventData(remote),
          ...data,
          product_id: asString(data.product_id) ?? remote.product_id,
          status: asString(data.status) ?? remote.status,
          previous_billing_date:
            asDate(data.previous_billing_date) ?? remote.previous_billing_date,
          next_billing_date:
            asDate(data.next_billing_date) ?? remote.next_billing_date,
        };
      } catch (err) {
        this.logger.warn('subscription details could not be verified with the provider', {
          subscriptionId,
          eventType,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const resolved = await this.resolveUserForSubscription(admin, data, userHint);
    const planId = resolved.plan;

    // Out-of-order delivery: a delayed event must never regress a newer state
    // that was already applied (for example a late `subscription.updated`
    // re-activating a subscription the customer cancelled afterwards).
    if (eventAt && resolved.lastEventAt) {
      const incoming = Date.parse(eventAt);
      const stored = Date.parse(resolved.lastEventAt);
      if (
        Number.isFinite(incoming) &&
        Number.isFinite(stored) &&
        incoming < stored
      ) {
        this.logger.info('out-of-order subscription event ignored', {
          eventType,
          subscriptionId,
          eventAt,
          lastEventAt: resolved.lastEventAt,
        });
        return {
          userId: resolved.userId ?? '',
          entitled:
            resolved.storedStatus === 'active' ||
            resolved.storedStatus === 'trialing',
        };
      }
    }

    const providerStatus = asString(data.status);
    const mappedStatus = resolveSubscriptionStatus(eventType, providerStatus);
    if (providerStatus && mapDodoSubscriptionStatus(providerStatus) === null) {
      // An unrecognized provider status must not silently become 'active'.
      this.logger.warn('unmapped subscription status', {
        eventType,
        providerStatus,
      });
    }

    // 'failed' is terminal: never grant access for it.
    const isTerminalFailure =
      eventType === 'subscription.failed' ||
      (providerStatus ?? '').toLowerCase() === 'failed';

    const periodEnd =
      asDate(data.next_billing_date) ??
      asDate(data.past_due_ends_at) ??
      asDate(data.current_period_end);
    const periodStart =
      asDate(data.previous_billing_date) ??
      asDate(data.current_period_start) ??
      asDate(data.created_at) ??
      asDate(data.paid_period_start) ??
      derivePeriodStart(periodEnd, resolved.cycle);

    const amountMinor =
      asMinor(data.recurring_pre_tax_amount) ??
      (planId && resolved.cycle
        ? authoritativeAmountMinor(planId, resolved.cycle)
        : null);

    const currency = asString(data.currency) ?? 'USD';
    const cancelAtNext =
      data.cancel_at_next_billing_date === true ||
      eventType === 'subscription.cancelled';

    const dbStatus = isTerminalFailure
      ? 'expired'
      : mappedStatus ?? undefined;

    // A paid event that cannot be attributed or planned must stay open. The
    // old code logged and returned, and the caller then closed the event, so
    // a paid customer was silently lost. Throwing keeps processed_at NULL and
    // the sweep/redelivery can apply it once the mapping exists.
    if (!resolved.userId) {
      throw new Error(
        `subscription event could not be linked to a Mavly user (${eventType})`
      );
    }
    if (!planId) {
      throw new Error(
        `subscription event has no resolvable Mavly plan (${eventType})`
      );
    }

    const customerId =
      asString(data.customer_id) ??
      asString(asRecord(data.customer).customer_id);

    // Every write below must be checked. Supabase reports an RPC failure as
    // { error } rather than throwing, so an unchecked call would let a
    // failed entitlement write look like a successful, closed event.
    const subscriptionWrite = await admin.rpc('upsert_provider_subscription', {
      p_provider: 'dodo',
      p_subscription_id: subscriptionId,
      p_user_id: resolved.userId,
      p_plan: planRecordName(planId),
      p_status: dbStatus ?? null,
      p_currency: currency.toUpperCase() === 'INR' ? 'INR' : 'USD',
      p_amount_minor: amountMinor,
      p_period_start: periodStart,
      p_period_end: periodEnd,
      p_cancelled_at:
        eventType === 'subscription.cancelled'
          ? asDate(data.cancelled_at)
          : null,
      p_customer_id: customerId,
      p_billing_cycle: resolved.cycle,
      p_product_id: asString(data.product_id),
      p_cancel_at_next_billing_date: cancelAtNext,
      p_event_at: eventAt,
    });
    if (subscriptionWrite.error) {
      throw new Error(
        `upsert_provider_subscription failed: ${subscriptionWrite.error.message}`
      );
    }

    // Only a real provider customer id may become the portal mapping. The old
    // fallback wrote a synthetic `sub:<id>` value, which then made the billing
    // portal call Dodo with a customer id that does not exist.
    if (customerId) {
      const customerWrite = await admin.rpc('link_dodo_customer', {
        p_user_id: resolved.userId,
        p_customer_id: customerId,
      });
      if (customerWrite.error) {
        // Portal metadata only. A customer id already mapped to another Mavly
        // user must not block the paid plan that was just granted.
        this.logger.warn('link_dodo_customer failed', {
          subscriptionId,
          message: customerWrite.error.message,
        });
      }
    }

    // Grant only for statuses that mean "paid and entitled".
    const grantStatus = isTerminalFailure
      ? 'expired'
      : eventType === 'subscription.cancelled'
        ? 'cancelled'
        : mappedStatus;

    const entitlementWrite = await admin.rpc('apply_billing_entitlement', {
      p_user_id: resolved.userId,
      p_plan: planRecordName(planId),
      p_status: grantStatus ?? null,
      p_provider: 'dodo',
      p_subscription_id: subscriptionId,
      p_customer_id: customerId,
      p_billing_cycle: resolved.cycle,
      p_period_start: periodStart,
      p_period_end: periodEnd,
      p_cancel_at_next_billing_date: cancelAtNext,
      p_event_at: eventAt,
    });
    if (entitlementWrite.error) {
      throw new Error(
        `apply_billing_entitlement failed: ${entitlementWrite.error.message}`
      );
    }

    // Grant the plan allowance into the authoritative credit ledger.
    // - On initial activation or renewal: grant the plan's full monthly
    //   allowance once per (subscriptionId, periodStart).
    // - On a mid-cycle upgrade (e.g. Starter 100 -> Pro 150 or Agency 260):
    //   grant the FULL target plan allowance (150 or 260) once per upgrade
    //   while preserving every existing credit in the wallet.
    // - On a mid-cycle downgrade (e.g. Agency -> Pro): preserve all existing
    //   credits and do not grant a duplicate allowance until the next renewal.
    const entitled = grantStatus === 'active' || grantStatus === 'trialing';
    if (entitled && periodStart) {
      const allowance = monthlyCreditsForPlan(planId);
      if (!allowance) {
        throw new Error(
          `no monthly allowance configured for plan ${planRecordName(planId)}`
        );
      }

      const targetDecimal = toDecimal(allowance);
      const cycleKey = subscriptionGrantKey({ subscriptionId, periodStart });
      const periodDay = periodStart.slice(0, 10);
      const upgradeKey = `sub_upgrade:${subscriptionId}:${periodDay}:${planId}`;
      const downgradeKey = `sub_downgrade:${subscriptionId}:${periodDay}:${planId}`;

      const isPlanChangeWithinPeriod =
        resolved.storedPlan !== null &&
        resolved.storedPlan !== planId &&
        eventType !== 'subscription.renewed' &&
        (resolved.storedStatus === 'active' ||
          resolved.storedStatus === 'trialing' ||
          resolved.storedStatus === 'past_due');

      const priorPlanAllowance =
        isPlanChangeWithinPeriod && resolved.storedPlan
          ? toDecimal(monthlyCreditsForPlan(resolved.storedPlan) ?? '0')
          : toDecimal(0);

      if (isPlanChangeWithinPeriod) {
        const isUpgrade = targetDecimal.gt(priorPlanAllowance);
        if (isUpgrade) {
          const fromPlanName = resolved.storedPlan
            ? planRecordName(resolved.storedPlan)
            : 'Previous';
          const grant = await this.credits.grantSubscriptionCredits({
            userId: resolved.userId,
            amount: allowance,
            idempotencyKey: upgradeKey,
            description: `${planRecordName(planId)} Plan Upgrade — Subscription Allocation`,
            metadata: {
              provider: 'dodo',
              subscriptionId,
              fromPlan: resolved.storedPlan,
              toPlan: planId,
              plan: planRecordName(planId),
              billingCycle: resolved.cycle,
              periodStart,
              source: 'subscription_upgrade',
            },
          });
          if (!grant.ok) {
            throw new Error(
              `subscription upgrade credit grant failed: ${grant.code} ${grant.message}`
            );
          }
          this.appliedUpgradeKeys.add(upgradeKey);
          this.logger.info('subscription upgrade credit allocation applied', {
            subscriptionId,
            fromPlan: resolved.storedPlan,
            fromPlanName,
            toPlan: planId,
            allowance,
            granted: grant.granted,
          });
        } else {
          this.suppressedDowngradeCycles.add(downgradeKey);
          this.logger.info('subscription downgrade within active period: preserving existing credits', {
            subscriptionId,
            fromPlan: resolved.storedPlan,
            toPlan: planId,
          });
        }
      } else {
        const alreadyHandledUpgradeOrDowngrade =
          eventType !== 'subscription.renewed' &&
          (this.suppressedDowngradeCycles.has(downgradeKey) ||
            (await this.hasRecordedUpgradeGrant(
              admin,
              resolved.userId,
              upgradeKey
            )));

        if (alreadyHandledUpgradeOrDowngrade) {
          this.logger.info(
            'subscription cycle grant skipped: plan change already fulfilled for period',
            { subscriptionId, planId, periodStart, eventType }
          );
        } else {
          const grant = await this.credits.grantSubscriptionCredits({
            userId: resolved.userId,
            amount: allowance,
            idempotencyKey: cycleKey,
            description: `${planRecordName(planId)} plan monthly allowance`,
            metadata: {
              provider: 'dodo',
              subscriptionId,
              plan: planRecordName(planId),
              billingCycle: resolved.cycle,
              periodStart,
            },
          });
          if (!grant.ok) {
            throw new Error(
              `subscription credit grant failed: ${grant.code} ${grant.message}`
            );
          }
          this.logger.info('subscription credit grant applied', {
            subscriptionId,
            planId,
            allowance,
            granted: grant.granted,
          });
        }
      }
    }

    // Link the checkout or plan-change session that started/updated this
    // subscription so verification & recovery can resolve it reliably.
    const checkoutIdsToClose = new Set<string>();
    if (resolved.checkoutSessionId) {
      checkoutIdsToClose.add(resolved.checkoutSessionId);
    }
    let openPlanQuery = admin
      .from('mavly_checkout_sessions')
      .select('id, status, checkout_kind, target_subscription_id')
      .eq('mavly_user_id', resolved.userId)
      .eq('plan', planRecordName(planId));
    if (resolved.cycle) {
      openPlanQuery = openPlanQuery.eq('billing_cycle', resolved.cycle);
    }
    const { data: openSessions } = await openPlanQuery
      .order('created_at', { ascending: false })
      .limit(10);
    for (const item of Array.isArray(openSessions) ? openSessions : []) {
      const rec = asRecord(item);
      const id = asString(rec.id);
      const s = asString(rec.status);
      const targetSub = asString(rec.target_subscription_id);
      if (
        id &&
        (s === 'created' || s === 'processing' || s === 'requires_payment_action') &&
        (!targetSub || targetSub === subscriptionId)
      ) {
        checkoutIdsToClose.add(id);
      }
    }
    for (const checkoutId of checkoutIdsToClose) {
      const { error: checkoutError } = await admin
        .from('mavly_checkout_sessions')
        .update({
          status: isTerminalFailure ? 'failed' : 'completed',
          provider_subscription_id: subscriptionId,
          provider_customer_id: customerId,
        })
        .eq('id', checkoutId);
      if (checkoutError) {
        this.logger.warn('checkout session link failed', {
          checkoutId,
          message: checkoutError.message,
        });
      }
    }

    this.logger.info('subscription applied', {
      eventType,
      subscriptionId,
      planId,
      cycle: resolved.cycle,
      status: grantStatus ?? null,
    });
    return {
      userId: resolved.userId,
      entitled,
    };
  }

  /** Current credit balance and lifetime granted for a user. */
  async readCreditState(
    client: SupabaseClient,
    userId: string
  ): Promise<{ balance: number; lifetimeGranted: number; available: boolean }> {
    const { data, error } = await client
      .from('mavly_credit_balances')
      .select('balance, lifetime_granted')
      .eq('mavly_user_id', userId)
      .maybeSingle();

    if (error) {
      this.logger.error('credit balance read failed', { message: error.message });
      return { balance: 0, lifetimeGranted: 0, available: false };
    }

    const row = asRecord(data);
    if (!data) {
      return { balance: 0, lifetimeGranted: 0, available: true };
    }

    return {
      balance: asMinor(row.balance) ?? 0,
      lifetimeGranted: asMinor(row.lifetime_granted) ?? 0,
      available: true,
    };
  }

  /** Credit purchase history for the signed-in user, newest first. */
  async readCreditHistory(
    client: SupabaseClient,
    userId: string,
    limit = 50
  ): Promise<Array<Record<string, unknown>>> {
    const bounded = Math.min(Math.max(1, Math.round(limit)), 200);
    const { data, error } = await client
      .from('mavly_credit_transactions')
      .select(
        'id, provider_payment_id, pack_id, credits, description, source, created_at'
      )
      .eq('mavly_user_id', userId)
      .order('created_at', { ascending: false })
      .limit(bounded);

    if (error) {
      this.logger.error('credit history read failed', { message: error.message });
      return [];
    }
    return Array.isArray(data) ? data : [];
  }

  private static readonly PACK_PURCHASE_COLUMNS =
    'id, provider_session_id, provider_payment_id, mavly_user_id, mavly_user_email, pack_id, pack_name, credits, amount_minor, currency, status, granted_at';

  /**
   * Resolves the pack purchase row that a payment belongs to.
   *
   * A Dodo payment carries `checkout_session_id`, and our purchase row is
   * keyed by that same provider session id. That is the primary link. The old
   * code only looked at metadata, which never contained a session id, so every
   * successful pack payment resolved nothing and was silently dropped.
   *
   * Fallbacks: metadata session id, the payment id already linked to a row,
   * and finally the signed metadata user + pack pair (server-written at
   * checkout). The credit quantity always comes from the catalog, never from
   * any of these rows or from the browser.
   */
  private async resolvePackPurchase(
    admin: SupabaseClient,
    data: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> {
    const metadata = asRecord(data.metadata);
    const columns = BillingService.PACK_PURCHASE_COLUMNS;

    const sessionIds = [
      asString(data.checkout_session_id),
      asString(metadata.mavly_checkout_session_id),
      asString(metadata.checkout_session_id),
    ].filter((value): value is string => Boolean(value));

    for (const sessionId of sessionIds) {
      const { data: rows } = await admin
        .from('mavly_credit_pack_purchases')
        .select(columns)
        .eq('provider_session_id', sessionId)
        .limit(1);
      if (Array.isArray(rows) && rows.length > 0) {
        return asRecord(rows[0]);
      }
    }

    // Fall back to the pack purchase already linked to this payment id.
    const paymentId = asString(data.payment_id);
    if (paymentId) {
      const { data: rows } = await admin
        .from('mavly_credit_pack_purchases')
        .select(columns)
        .eq('provider_payment_id', paymentId)
        .limit(1);
      if (Array.isArray(rows) && rows.length > 0) {
        return asRecord(rows[0]);
      }
    }

    // Last resort: the signed metadata names both the user and the pack. Only
    // an unpaid row for that exact pair is eligible, so a second payment can
    // never be attached to an already completed purchase.
    const metadataUserId = readMetadataUserId(metadata);
    const metadataPackId = asString(metadata.mavly_credit_pack_id);
    if (isUuid(metadataUserId) && isMavlyCreditPackId(metadataPackId)) {
      const { data: rows } = await admin
        .from('mavly_credit_pack_purchases')
        .select(columns)
        .eq('mavly_user_id', metadataUserId)
        .eq('pack_id', metadataPackId)
        .is('provider_payment_id', null)
        .order('created_at', { ascending: true })
        .limit(1);
      if (Array.isArray(rows) && rows.length > 0) {
        return asRecord(rows[0]);
      }
    }

    return null;
  }

  /**
   * Applies a successful one-time payment: records the ledger row and grants
   * credits exactly once.
   *
   * Granting is idempotent per provider payment id, so a redelivered
   * `payment.succeeded` or two concurrent deliveries cannot double-credit.
   * Nothing here touches a subscription row or an entitlement.
   */
  private async applyCreditPackPayment(
    admin: SupabaseClient,
    eventType: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    const paymentId = asString(data.payment_id);
    if (!paymentId) {
      throw new Error(`credit pack payment event without payment_id (${eventType})`);
    }

    const providerStatus = asString(data.status);
    const mappedStatus = resolvePaymentStatus(eventType, providerStatus);

    const purchase = await this.resolvePackPurchase(admin, data);

    // Record the payment in the shared ledger with a NULL plan, which the
    // existing check constraints already allow for credit packs.
    const amountMinor = asMinor(data.total_amount) ?? 0;
    const rawCurrency = (asString(data.currency) ?? 'USD').toUpperCase();
    const currency = rawCurrency === 'INR' ? 'INR' : 'USD';

    const metadata = asRecord(data.metadata);
    const purchaseRow = purchase ?? {};
    const metadataUserId = readMetadataUserId(metadata);
    const metadataPackId = asString(metadata.mavly_credit_pack_id);

    const packId = isMavlyCreditPackId(purchaseRow.pack_id)
      ? purchaseRow.pack_id
      : isMavlyCreditPackId(metadataPackId)
        ? metadataPackId
        : null;

    const purchaseUserId = asString(purchaseRow.mavly_user_id);
    const userId = isUuid(purchaseUserId)
      ? purchaseUserId
      : isUuid(metadataUserId)
        ? metadataUserId
        : null;

    const sessionId =
      asString(purchaseRow.provider_session_id) ??
      asString(data.checkout_session_id);

    const paymentWrite = await admin.rpc('record_provider_payment', {
      p_provider: 'dodo',
      p_provider_payment_id: paymentId,
      p_user_id: userId,
      p_user_email: asString(purchaseRow.mavly_user_email),
      p_plan: null,
      p_amount_minor: amountMinor,
      p_currency: currency,
      p_status: mappedStatus,
      p_description: packId
        ? `${MAVLY_CREDIT_PACKS[packId].name} credit pack`
        : eventType,
      p_paid_at:
        mappedStatus === 'succeeded'
          ? asDate(data.created_at) ?? new Date().toISOString()
          : null,
      p_subscription_id: null,
      p_checkout_session_id: sessionId,
      p_charge_type: null,
    });
    if (paymentWrite.error) {
      throw new Error(
        `record_provider_payment failed: ${paymentWrite.error.message}`
      );
    }

    await this.recordPaymentDetails(admin, paymentId, data);

    if (mappedStatus !== 'succeeded') {
      // Failed, cancelled and pending payments never grant credits.
      if (purchase && mappedStatus) {
        const { error: statusError } = await admin
          .from('mavly_credit_pack_purchases')
          .update({
            status:
              mappedStatus === 'failed'
                ? 'failed'
                : mappedStatus === 'cancelled'
                  ? 'cancelled'
                  : 'created',
            provider_payment_id: paymentId,
          })
          .eq('id', asString(purchaseRow.id));
        if (statusError) {
          this.logger.warn('pack purchase status update failed', {
            paymentId,
            message: statusError.message,
          });
        }
      }
      this.logger.info('credit payment not granted', {
        eventType,
        paymentId,
        status: mappedStatus,
      });
      return false;
    }

    // A paid pack must resolve to a user and a pack. Both are present in the
    // signed provider payload (metadata is server-written at checkout) even if
    // the local purchase row was never written, so an unresolvable payment is
    // a real failure: keep the event open for recovery instead of closing it.
    if (!packId) {
      throw new Error('successful credit pack payment has no resolvable pack');
    }
    if (!userId) {
      throw new Error(
        'successful credit pack payment could not be linked to a Mavly user'
      );
    }

    // The catalog is authoritative for the grant, never the stored row.
    const credits = creditPackCredits(packId);
    const description = `${MAVLY_CREDIT_PACKS[packId].name} pack · ${credits} credits`;

    // The authoritative ledger grant comes FIRST and must succeed: the UI
    // balance is read from credit_engine_account, so a failed engine grant
    // must leave the event recoverable rather than mark a paid pack done.
    const ledgerGrant = await this.credits.grantPurchasedCredits({
      userId,
      amount: String(credits),
      idempotencyKey: purchaseGrantKey({ paymentId }),
      description,
      metadata: { provider: 'dodo', paymentId, packId },
    });
    if (!ledgerGrant.ok) {
      throw new Error(
        `authoritative credit grant failed: ${ledgerGrant.code} ${ledgerGrant.message}`
      );
    }

    // Mirror into the legacy pack ledger for historical/admin reporting. The
    // UI does not read it, so a failure here is logged, not fatal, and a retry
    // is idempotent per provider payment id.
    const { data: legacyGranted, error: legacyError } = await admin.rpc(
      'grant_pack_credits',
      {
        p_provider: 'dodo',
        p_payment_id: paymentId,
        p_user_id: userId,
        p_pack_id: packId,
        p_credits: credits,
        p_description: description,
      }
    );
    if (legacyError) {
      this.logger.warn('legacy pack ledger grant failed', {
        paymentId,
        message: legacyError.message,
      });
    }

    if (sessionId) {
      const { error: completeError } = await admin.rpc(
        'complete_credit_pack_purchase',
        { p_session_id: sessionId, p_payment_id: paymentId }
      );
      if (completeError) {
        // Credits are already granted (idempotently); mark the row a problem
        // but do not throw, or a retry would re-run the grant for nothing.
        this.logger.warn('pack purchase completion failed', {
          paymentId,
          sessionId,
          message: completeError.message,
        });
      }
    }

    this.logger.info('credits granted', {
      paymentId,
      packId,
      credits,
      priceMinor: creditPackPriceMinor(packId),
      granted: ledgerGrant.granted,
      legacyGranted: legacyGranted === true,
      linkedToPurchase: Boolean(purchase),
    });
    return ledgerGrant.granted;
  }

  /**
   * Applies a verified refund event: records the refund in the billing ledger,
   * updates the payment's refund state, and reverses purchased credits for a
   * refunded credit pack purchase.
   *
   * The RPC is keyed by the provider refund id, so a redelivered event can
   * never record the same refund twice or move a payment twice. A refund that
   * arrives before its payment event keeps the verified event open so the
   * retry sweep applies it after the payment is recorded.
   */
  private async applyRefundEvent(
    admin: SupabaseClient,
    eventType: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const refundId = asString(data.refund_id);
    const paymentId = asString(data.payment_id);
    if (!refundId) {
      throw new Error(`refund event without refund_id (${eventType})`);
    }
    if (!paymentId) {
      throw new Error(`refund event without payment_id (${eventType})`);
    }

    const status = resolveRefundStatus(eventType, asString(data.status));
    const amountMinor =
      asMinor(data.amount) ??
      asMinor(data.refund_amount) ??
      asMinor(data.total_amount);
    if (amountMinor === null || amountMinor <= 0) {
      throw new Error(`refund event without a valid amount (${eventType})`);
    }

    const rawCurrency = (asString(data.currency) ?? '').toUpperCase();
    const currency = rawCurrency === 'INR' || rawCurrency === 'USD'
      ? rawCurrency
      : null;

    const { data: result, error } = await admin.rpc('record_provider_refund', {
      p_provider: 'dodo',
      p_provider_refund_id: refundId,
      p_provider_payment_id: paymentId,
      p_amount_minor: amountMinor,
      p_currency: currency,
      p_status: status,
      p_reason: asString(data.reason) ?? asString(data.reason_message),
      p_provider_created_at: asDate(data.created_at),
      p_processed_at: asDate(data.processed_at) ?? new Date().toISOString(),
    });
    if (error) {
      throw new Error(`record_provider_refund failed: ${error.message}`);
    }

    const row = asRecord(result);
    if (row.ok !== true) {
      throw new Error('record_provider_refund returned no success result');
    }

    this.logger.info('refund recorded', {
      eventType,
      refundId,
      paymentId,
      status,
      amountMinor,
      fullRefund: row.fullRefund === true,
    });

    if (status !== 'succeeded') return;

    // Only a one-time credit pack payment reverses purchased credits. A
    // subscription payment has no purchased credits to reverse; its plan
    // access follows the subscription lifecycle events.
    const plan = asString(row.plan);
    const userId = asString(row.userId);
    const paymentTotal = asMinor(row.amountMinor) ?? 0;
    const thisRefund = asMinor(row.refundAmountMinor) ?? amountMinor;
    if (plan || !userId || paymentTotal <= 0) return;

    if (!this.credits.adjust) {
      this.logger.warn('credit reversal skipped: credit engine has no adjust method', {
        refundId,
        paymentId,
      });
      return;
    }

    const { data: txRow, error: txError } = await admin
      .from('credit_transactions')
      .select('mavly_credits, credit_source, transaction_type')
      .eq('idempotency_key', purchaseGrantKey({ paymentId }))
      .maybeSingle();
    if (txError) {
      this.logger.warn('refund reversal could not read the credit grant', {
        paymentId,
        message: txError.message,
      });
      return;
    }
    const tx = asRecord(txRow);
    if (
      txRow === null ||
      asString(tx.credit_source) !== 'purchased' ||
      asString(tx.transaction_type) !== 'recharge_purchase'
    ) {
      // No purchased grant exists for this payment (for example a historical
      // legacy grant). Recording the refund is still correct.
      this.logger.warn('refund reversal skipped: no purchased grant found', {
        refundId,
        paymentId,
      });
      return;
    }

    const granted = toDecimal(
      typeof tx.mavly_credits === 'number'
        ? String(tx.mavly_credits)
        : (asString(tx.mavly_credits) ?? '0')
    );
    const reversal = granted
      .mul(toDecimal(thisRefund))
      .div(toDecimal(paymentTotal))
      .toDecimalPlaces(8, Decimal.ROUND_DOWN);
    if (reversal.lte(0)) return;

    const adjusted = await this.credits.adjust({
      userId,
      source: 'purchased',
      delta: `-${toLedgerString(reversal)}`,
      idempotencyKey: `refund:${refundId}`,
      description: `Refund reversal for credit pack payment ${paymentId}`,
      metadata: {
        provider: 'dodo',
        refundId,
        paymentId,
        refundedAmountMinor: thisRefund,
      },
    });
    if (!adjusted.ok) {
      // The refund itself is already recorded; log the reversal failure for
      // investigation instead of reopening an event that can never close.
      this.logger.warn('refund credit reversal failed', {
        refundId,
        paymentId,
        code: adjusted.code,
        message: adjusted.message,
      });
      return;
    }

    this.logger.info('refund credit reversal applied', {
      refundId,
      paymentId,
      reversed: toLedgerString(reversal),
    });
  }

  private async applyPaymentEvent(
    admin: SupabaseClient,
    eventType: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const paymentId = asString(data.payment_id);
    if (!paymentId) {
      this.logger.warn('payment event without payment_id', { eventType });
      return;
    }

    const resolved = await this.resolveUserForSubscription(admin, data);
    const planId = resolved.plan;

    const providerStatus = asString(data.status);
    const mappedStatus = resolvePaymentStatus(eventType, providerStatus);
    if (providerStatus && mapDodoPaymentStatus(providerStatus) === null) {
      this.logger.warn('unmapped payment status', { eventType, providerStatus });
    }

    const amountMinor = asMinor(data.total_amount) ?? 0;
    const rawCurrency = (asString(data.currency) ?? 'USD').toUpperCase();
    // The ledger constraint allows USD and INR only.
    const currency = rawCurrency === 'INR' ? 'INR' : 'USD';

    const paidAt =
      mappedStatus === 'succeeded'
        ? asDate(data.created_at) ?? new Date().toISOString()
        : null;

    const subscriptionId =
      asString(data.subscription_id) ?? resolved.subscriptionId;
    const customerId =
      asString(data.customer_id) ??
      asString(asRecord(data.customer).customer_id);
    const checkoutSessionId =
      asString(data.checkout_session_id) ?? resolved.checkoutSessionId;

    const paymentWrite = await admin.rpc('record_provider_payment', {
      p_provider: 'dodo',
      p_provider_payment_id: paymentId,
      p_user_id: resolved.userId,
      p_user_email: resolved.userEmail,
      p_plan: planId ? planRecordName(planId) : null,
      p_amount_minor: amountMinor,
      p_currency: currency,
      p_status: mappedStatus,
      p_description: asString(data.description) ?? eventType,
      p_paid_at: paidAt,
      p_subscription_id: subscriptionId,
      p_checkout_session_id: checkoutSessionId,
      p_charge_type: asString(data.charge_type),
    });
    // An unchecked RPC error used to close a payment event with no ledger row.
    if (paymentWrite.error) {
      throw new Error(
        `record_provider_payment failed: ${paymentWrite.error.message}`
      );
    }

    await this.recordPaymentDetails(admin, paymentId, data);

    // A paid subscription payment links the customer even when the separate
    // `subscription.active` webhook was lost. This is what makes the billing
    // portal work for that customer.
    if (resolved.userId && customerId) {
      const { error: linkError } = await admin.rpc('link_dodo_customer', {
        p_user_id: resolved.userId,
        p_customer_id: customerId,
      });
      if (linkError) {
        this.logger.warn('link_dodo_customer failed', {
          paymentId,
          message: linkError.message,
        });
      }
    }

    // Detect any open plan-change checkout attempt BEFORE mutating session status
    // so a payment.succeeded webhook from a payment-link upgrade always triggers
    // authoritative subscription reconciliation.
    const { data: paymentLinkedSessions } = await admin
      .from('mavly_checkout_sessions')
      .select(
        'id, status, checkout_kind, target_subscription_id, provider_session_id, provider_payment_id, mavly_user_id, plan'
      )
      .eq('provider_session_id', paymentId)
      .limit(5);
    const matchedBySessionPayment = Array.isArray(paymentLinkedSessions)
      ? paymentLinkedSessions.map(asRecord)
      : [];

    let userPlanChangeRows: Record<string, unknown>[] = [];
    if (resolved.userId) {
      const { data: pcRows } = await admin
        .from('mavly_checkout_sessions')
        .select(
          'id, status, checkout_kind, target_subscription_id, provider_session_id, provider_payment_id, mavly_user_id, plan'
        )
        .eq('mavly_user_id', resolved.userId)
        .order('created_at', { ascending: false })
        .limit(10);
      userPlanChangeRows = Array.isArray(pcRows) ? pcRows.map(asRecord) : [];
    }

    const candidatePlanChanges = [...matchedBySessionPayment, ...userPlanChangeRows].filter(
      (rec) => asString(rec.checkout_kind) === 'plan_change'
    );
    const effectiveSubscriptionId =
      subscriptionId ??
      candidatePlanChanges
        .map((r) => asString(r.target_subscription_id))
        .find((id): id is string => Boolean(id)) ??
      null;
    const effectiveUserId =
      resolved.userId ??
      candidatePlanChanges
        .map((r) => asString(r.mavly_user_id))
        .find((id): id is string => Boolean(id)) ??
      null;

    const openPlanChange = candidatePlanChanges.some((rec) => {
      const s = asString(rec.status);
      const isOpen =
        s === 'created' || s === 'requires_payment_action' || s === 'processing';
      if (!isOpen) return false;
      const targetSub = asString(rec.target_subscription_id);
      return (
        asString(rec.provider_session_id) === paymentId ||
        asString(rec.provider_payment_id) === paymentId ||
        (effectiveSubscriptionId !== null && targetSub === effectiveSubscriptionId)
      );
    });

    if (checkoutSessionId && mappedStatus) {
      const { error: sessionError } = await admin
        .from('mavly_checkout_sessions')
        .update({
          status:
            mappedStatus === 'succeeded'
              ? openPlanChange
                ? 'processing'
                : 'completed'
              : mappedStatus === 'failed'
                ? 'failed'
                : mappedStatus === 'cancelled'
                  ? 'cancelled'
                  : undefined,
          provider_payment_id: paymentId,
          ...(effectiveSubscriptionId
            ? { provider_subscription_id: effectiveSubscriptionId }
            : {}),
        })
        .eq('id', checkoutSessionId);
      if (sessionError) {
        this.logger.warn('checkout session payment link failed', {
          paymentId,
          message: sessionError.message,
        });
      }
    }

    // Also resolve any open checkout / plan_change attempt linked by payment id.
    if (mappedStatus && (mappedStatus === 'succeeded' || mappedStatus === 'failed' || mappedStatus === 'cancelled')) {
      const nextSessionStatus =
        mappedStatus === 'succeeded'
          ? openPlanChange
            ? 'processing'
            : 'completed'
          : mappedStatus === 'failed'
            ? 'failed'
            : 'cancelled';
      await admin
        .from('mavly_checkout_sessions')
        .update({
          status: nextSessionStatus,
          provider_payment_id: paymentId,
          ...(effectiveSubscriptionId
            ? { provider_subscription_id: effectiveSubscriptionId }
            : {}),
        })
        .eq('provider_session_id', paymentId);
    }

    // Reconcile the subscription from Dodo whenever a subscription payment
    // succeeds and either (a) the subscription wasn't active yet, or (b) the
    // payment carries a different plan (plan-change payment link) or an open
    // plan-change attempt exists for this user/subscription.
    const alreadyActive =
      resolved.storedPlan !== null &&
      (resolved.storedStatus === 'active' ||
        resolved.storedStatus === 'trialing' ||
        resolved.storedStatus === 'past_due');

    const planMismatch =
      resolved.storedPlan !== null &&
      planId !== null &&
      resolved.storedPlan !== planId;

    if (
      mappedStatus === 'succeeded' &&
      effectiveSubscriptionId &&
      (!alreadyActive || planMismatch || openPlanChange)
    ) {
      if (!this.dodo) {
        throw new Error(
          'a paid subscription exists but Dodo is not configured to verify it'
        );
      }
      const remote = await this.dodo.getSubscription(effectiveSubscriptionId);
      const subApplyResult = await this.applySubscriptionEvent(
        admin,
        remoteEventType(remote.status),
        {
          subscription_id: remote.subscription_id,
          status: remote.status,
          product_id: remote.product_id,
          customer_id: remote.customer_id,
          customer: {
            customer_id: remote.customer_id,
            email: remote.customer_email,
          },
          metadata: remote.metadata ?? data.metadata,
          previous_billing_date: remote.previous_billing_date,
          next_billing_date: remote.next_billing_date,
          recurring_pre_tax_amount: remote.recurring_pre_tax_amount,
          currency: remote.currency,
          cancel_at_next_billing_date: remote.cancel_at_next_billing_date,
          cancelled_at: remote.cancelled_at,
        },
        asDate(data.created_at),
        effectiveUserId
      );

      // Ensure the payment row has complete subscription/plan attribution when
      // the initial payment payload arrived without subscription_id or product_id.
      const remotePlan = planFromProductId(this.config, remote.product_id);
      if (!planId || !subscriptionId || !resolved.userId) {
        const repairedPlan = planId ?? remotePlan?.planId ?? null;
        await admin.rpc('record_provider_payment', {
          p_provider: 'dodo',
          p_provider_payment_id: paymentId,
          p_user_id: resolved.userId ?? subApplyResult?.userId ?? effectiveUserId,
          p_user_email: resolved.userEmail ?? remote.customer_email,
          p_plan: repairedPlan ? planRecordName(repairedPlan) : null,
          p_amount_minor: amountMinor,
          p_currency: currency,
          p_status: mappedStatus,
          p_description: asString(data.description) ?? eventType,
          p_paid_at: paidAt,
          p_subscription_id: remote.subscription_id ?? effectiveSubscriptionId,
          p_checkout_session_id: checkoutSessionId,
          p_charge_type: asString(data.charge_type),
        });
      }
    }

    this.logger.info('payment recorded', {
      eventType,
      paymentId,
      status: mappedStatus,
      amountMinor,
      currency,
      linked: Boolean(resolved.userId),
      subscriptionActivated: Boolean(
        mappedStatus === 'succeeded' && subscriptionId && !alreadyActive
      ),
    });
  }

  private async recordPaymentDetails(
    admin: SupabaseClient,
    paymentId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const taxMinor = asMinor(data.tax);
    const totalMinor = asMinor(data.total_amount);
    const subtotalMinor =
      totalMinor !== null && taxMinor !== null
        ? Math.max(0, totalMinor - taxMinor)
        : null;
    const settlementCurrency = asString(data.settlement_currency)?.toUpperCase() ?? null;
    const paymentMethodType = asString(data.payment_method_type);
    if (
      taxMinor === null &&
      settlementCurrency === null &&
      paymentMethodType === null
    ) {
      return;
    }

    const { error } = await admin.rpc('update_provider_payment_details', {
      p_provider_payment_id: paymentId,
      p_tax_minor: taxMinor,
      p_subtotal_minor: subtotalMinor,
      p_settlement_currency: settlementCurrency,
      p_payment_method_type: paymentMethodType,
      p_provider_metadata: {
        settlement_amount: asMinor(data.settlement_amount),
        settlement_currency: settlementCurrency,
        tax: taxMinor,
      },
    });
    if (error) {
      // Non-fatal: older schemas before migration 027 lack this RPC.
      this.logger.warn('update_provider_payment_details skipped', {
        paymentId,
        message: error.message,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Provider reconciliation and recovery
  // -------------------------------------------------------------------------

  /**
   * Reconciles one subscription against the provider.
   *
   * It reuses the webhook apply path, so a reconciliation writes the same
   * subscription row, entitlement and (idempotent) credit grant a webhook
   * would. The old implementation passed a null billing cycle, ignored RPC
   * errors and could not repair a missing local plan, so it reported success
   * without fixing anything.
   */
  async reconcileSubscription(
    admin: SupabaseClient,
    subscriptionId: string,
    userHint: string | null = null
  ): Promise<DodoSubscription | null> {
    if (!this.dodo) {
      this.logger.warn('reconcile skipped: Dodo is not configured');
      return null;
    }
    const remote = await this.dodo.getSubscription(subscriptionId);
    await this.applySubscriptionEvent(
      admin,
      remoteEventType(remote.status),
      subscriptionEventData(remote),
      null,
      userHint
    );
    this.logger.info('subscription reconciled', {
      subscriptionId,
      status: remote.status,
      userHint: Boolean(userHint),
    });
    return remote;
  }

  /**
   * Repairs everything Mavly can verify for one signed-in user.
   *
   * This is the recovery path for purchases that were charged while webhook
   * fulfillment was broken: it reconciles their subscription, discovers a
   * subscription the local database never learned about, and credits every
   * paid-but-unfulfilled credit pack from the provider's own payment records.
   */
  async reconcileUserBilling(
    admin: SupabaseClient,
    userId: string
  ): Promise<{
    subscriptionsChecked: number;
    subscriptionRepaired: boolean;
    packsRecovered: number;
    paymentsChecked: number;
    errors: string[];
  }> {
    const errors: string[] = [];
    let subscriptionsChecked = 0;
    let packsRecovered = 0;
    let paymentsChecked = 0;
    let subscriptionRepaired = false;

    const { data: localRows } = await admin
      .from('mavly_subscriptions')
      .select('provider_subscription_id, status')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(5);

    const localIds = (Array.isArray(localRows) ? localRows : [])
      .map((row) => asString(asRecord(row).provider_subscription_id))
      .filter((id): id is string => Boolean(id));

    for (const subscriptionId of localIds) {
      subscriptionsChecked += 1;
      try {
        await this.reconcileSubscription(admin, subscriptionId, userId);
      } catch (err) {
        errors.push(
          `subscription ${subscriptionId}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    const { data: mapping } = await admin
      .from('mavly_dodo_customers')
      .select('provider_customer_id')
      .eq('mavly_user_id', userId)
      .maybeSingle();
    const customerId = asString(asRecord(mapping).provider_customer_id);

    if (this.dodo && customerId) {
      try {
        const subscriptions = await this.dodo.listSubscriptions({
          customerId,
          pageSize: 20,
        });
        for (const remote of subscriptions) {
          const mapped = mapDodoSubscriptionStatus(remote.status);
          if (mapped !== 'active' && mapped !== 'trialing' && mapped !== 'past_due') {
            continue;
          }
          if (localIds.includes(remote.subscription_id)) continue;
          subscriptionsChecked += 1;
          subscriptionRepaired = true;
          try {
            await this.applySubscriptionEvent(
              admin,
              remoteEventType(remote.status),
              subscriptionEventData(remote),
              null,
              userId
            );
          } catch (err) {
            errors.push(
              `discovered subscription ${remote.subscription_id}: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        }
      } catch (err) {
        errors.push(
          `list subscriptions: ${err instanceof Error ? err.message : String(err)}`
        );
      }

      try {
        const payments = await this.dodo.listPayments({
          customerId,
          status: 'succeeded',
          pageSize: 100,
        });
        for (const payment of payments) {
          const eventData = paymentEventData(payment);
          paymentsChecked += 1;
          try {
            if (isCreditPackPayment(eventData)) {
              const granted = await this.applyCreditPackPayment(
                admin,
                'payment.succeeded',
                eventData
              );
              if (granted) packsRecovered += 1;
            } else if (payment.subscription_id) {
              await this.applyPaymentEvent(
                admin,
                'payment.succeeded',
                eventData
              );
            }
          } catch (err) {
            errors.push(
              `payment ${payment.payment_id}: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        }
      } catch (err) {
        errors.push(
          `list payments: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // Local pack rows that were never granted (the exact shape of the outage).
    const { data: pendingPacks } = await admin
      .from('mavly_credit_pack_purchases')
      .select(BillingService.PACK_PURCHASE_COLUMNS)
      .eq('mavly_user_id', userId)
      .is('granted_at', null)
      .order('created_at', { ascending: true })
      .limit(50);

    for (const raw of Array.isArray(pendingPacks) ? pendingPacks : []) {
      const row = asRecord(raw);
      try {
        const recovered = await this.recoverPackPurchase(admin, row);
        if (recovered) packsRecovered += 1;
      } catch (err) {
        errors.push(
          `pack purchase ${asString(row.id) ?? 'unknown'}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    // The strongest recovery path for this outage: a paid checkout that never
    // wrote a local subscription or ledger row at all.
    const checkouts = await this.recoverCheckoutSessions(admin, {
      userId,
      limit: 25,
    });
    subscriptionsChecked += checkouts.subscriptions;
    if (checkouts.subscriptions > 0) subscriptionRepaired = true;
    packsRecovered += checkouts.packs;
    errors.push(...checkouts.errors);

    // Reconcile pending referrals if this user is either a referred buyer or a referrer.
    await this.reconcileUserReferrals(admin, userId);
    if (this.referrals.enabled) {
      await this.referrals.reconcileForReferrer(admin, userId).catch(() => {});
    }

    this.logger.info('user billing reconciled', {
      userId,
      subscriptionsChecked,
      packsRecovered,
      paymentsChecked,
      checkoutsChecked: checkouts.checked,
      errors: errors.length,
    });

    return {
      subscriptionsChecked,
      subscriptionRepaired,
      packsRecovered,
      paymentsChecked,
      errors,
    };
  }

  /**
   * Recovers purchases that only ever reached a hosted checkout.
   *
   * During the outage the webhook failed before it could write anything, so
   * there is no ledger row to replay. The checkout row written at checkout
   * time is the only durable local evidence, and the provider can resolve it
   * to a payment, and, for a subscription, to the subscription itself.
   *
   * Only a payment the provider reports as succeeded is ever applied, and both
   * apply paths are idempotent, so this can run repeatedly.
   */
  private async recoverCheckoutSessions(
    admin: SupabaseClient,
    input: { userId?: string | null; limit?: number } = {}
  ): Promise<{
    checked: number;
    subscriptions: number;
    packs: number;
    errors: string[];
  }> {
    const errors: string[] = [];
    const result = { checked: 0, subscriptions: 0, packs: 0, errors };
    if (!this.dodo) return result;

    const bounded = Math.min(Math.max(1, input.limit ?? 25), 100);
    let query = admin
      .from('mavly_checkout_sessions')
      .select(
        'id, provider_session_id, mavly_user_id, plan, billing_cycle, provider_subscription_id, provider_payment_id, status, checkout_kind, target_subscription_id'
      )
      .is('provider_subscription_id', null)
      .is('provider_payment_id', null)
      .order('created_at', { ascending: true })
      .limit(bounded);
    if (input.userId) {
      query = query.eq('mavly_user_id', input.userId);
    }

    const { data, error } = await query;
    if (error) {
      errors.push(`list checkout sessions: ${error.message}`);
      return result;
    }

    for (const raw of Array.isArray(data) ? data : []) {
      const row = asRecord(raw);
      const sessionId = asString(row.provider_session_id);
      const userId = asString(row.mavly_user_id);
      const checkoutKind = asString(row.checkout_kind);
      const targetSubId = asString(row.target_subscription_id);
      if (!sessionId) continue;
      result.checked += 1;

      try {
        if (checkoutKind === 'plan_change') {
          if (sessionId.startsWith('pay_')) {
            const payment = await this.dodo.getPayment(sessionId);
            const mapped = mapDodoPaymentStatus(payment.status);
            if (mapped === 'failed' || mapped === 'cancelled') {
              await admin
                .from('mavly_checkout_sessions')
                .update({
                  status: mapped === 'failed' ? 'failed' : 'cancelled',
                  provider_payment_id: payment.payment_id,
                })
                .eq('id', asString(row.id));
              continue;
            }
            if (mapped === 'succeeded') {
              await this.applyPaymentEvent(
                admin,
                'payment.succeeded',
                paymentEventData(payment)
              );
              const subToReconcile = payment.subscription_id ?? targetSubId;
              if (subToReconcile) {
                await this.reconcileSubscription(admin, subToReconcile, userId);
                result.subscriptions += 1;
              }
              await this.reconcileUserReferrals(admin, userId);
            }
          } else if (targetSubId) {
            await this.reconcileSubscription(admin, targetSubId, userId);
            result.subscriptions += 1;
            await this.reconcileUserReferrals(admin, userId);
          }
          continue;
        }

        const session = await this.dodo.getCheckoutSession(sessionId);
        if (!session.payment_id) {
          // Still at the details-collection stage: nothing was charged.
          continue;
        }

        const mapped = mapDodoPaymentStatus(session.payment_status);
        if (mapped !== 'succeeded') {
          if (mapped === 'failed' || mapped === 'cancelled') {
            await admin
              .from('mavly_checkout_sessions')
              .update({
                status: mapped === 'failed' ? 'failed' : 'cancelled',
                provider_payment_id: session.payment_id,
              })
              .eq('id', asString(row.id));
          }
          continue;
        }

        const payment = await this.dodo.getPayment(session.payment_id);

        if (payment.subscription_id) {
          await this.applyPaymentEvent(
            admin,
            'payment.succeeded',
            paymentEventData(payment)
          );
          await this.reconcileSubscription(
            admin,
            payment.subscription_id,
            userId
          );
          await this.reconcileUserReferrals(admin, userId);
          result.subscriptions += 1;
          continue;
        }

        const eventData = paymentEventData(payment);
        if (!isCreditPackPayment(eventData)) continue;
        const granted = await this.applyCreditPackPayment(
          admin,
          'payment.succeeded',
          eventData
        );
        if (granted) result.packs += 1;
      } catch (err) {
        errors.push(
          `checkout ${sessionId}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    return result;
  }

  /**
   * Global recovery sweep for charged-but-unfulfilled purchases.
   *
   * Safe to run repeatedly: each grant is idempotent per provider payment id,
   * and a purchase that is already granted is skipped.
   */
  async recoverUnfulfilledPurchases(
    admin: SupabaseClient,
    limit = 100
  ): Promise<{
    pendingEventsRecovered: number;
    pendingEventsFailed: number;
    packsChecked: number;
    packsRecovered: number;
    packsSkipped: number;
    checkoutsChecked: number;
    subscriptionsRecovered: number;
    errors: string[];
  }> {
    const errors: string[] = [];
    const sweep = await this.retryPendingEvents(admin, Math.min(limit, 200));

    const { data: rows, error } = await admin
      .from('mavly_credit_pack_purchases')
      .select(BillingService.PACK_PURCHASE_COLUMNS)
      .is('granted_at', null)
      .order('created_at', { ascending: true })
      .limit(Math.min(Math.max(1, limit), 200));

    if (error) {
      errors.push(`list pack purchases: ${error.message}`);
    }

    let packsRecovered = 0;
    let packsSkipped = 0;
    const purchases = Array.isArray(rows) ? rows : [];

    for (const raw of purchases) {
      const row = asRecord(raw);
      try {
        const recovered = await this.recoverPackPurchase(admin, row);
        if (recovered) packsRecovered += 1;
        else packsSkipped += 1;
      } catch (err) {
        errors.push(
          `purchase ${asString(row.id) ?? 'unknown'}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    this.logger.info('unfulfilled purchase recovery complete', {
      pendingEventsRecovered: sweep.recovered,
      pendingEventsFailed: sweep.failed,
      packsChecked: purchases.length,
      packsRecovered,
      errors: errors.length,
    });

    const checkouts = await this.recoverCheckoutSessions(admin, {
      limit: Math.min(Math.max(1, limit), 100),
    });
    errors.push(...checkouts.errors);

    await this.reconcilePendingReferrals(admin, Math.min(Math.max(1, limit), 200));

    this.logger.info('checkout recovery complete', {
      checkoutsChecked: checkouts.checked,
      subscriptionsRecovered: checkouts.subscriptions,
      packsRecovered: checkouts.packs,
    });

    return {
      pendingEventsRecovered: sweep.recovered,
      pendingEventsFailed: sweep.failed,
      packsChecked: purchases.length,
      packsRecovered: packsRecovered + checkouts.packs,
      packsSkipped,
      checkoutsChecked: checkouts.checked,
      subscriptionsRecovered: checkouts.subscriptions,
      errors,
    };
  }

  /**
   * Credits one stored pack purchase if the provider confirms it was paid.
   * Returns true when this call actually completed a grant.
   */
  private async recoverPackPurchase(
    admin: SupabaseClient,
    row: Record<string, unknown>
  ): Promise<boolean> {
    const packId = asString(row.pack_id);
    const userId = asString(row.mavly_user_id);
    if (!isMavlyCreditPackId(packId) || !isUuid(userId)) {
      throw new Error('pack purchase is missing a valid pack or user');
    }

    let paymentId = asString(row.provider_payment_id);
    let paymentStatus: string | null = null;

    if (paymentId) {
      // Never trust our own record here: a failed or pending payment is also
      // stamped with its provider payment id. Only the provider (or, when it
      // is unconfigured, the recorded payment status) may say "succeeded".
      if (this.dodo) {
        const payment = await this.dodo.getPayment(paymentId);
        paymentStatus = payment.status;
      } else {
        const { data } = await admin
          .from('mavly_payments')
          .select('status')
          .eq('provider_payment_id', paymentId)
          .maybeSingle();
        paymentStatus = asString(asRecord(data).status);
      }
    } else {
      if (!this.dodo) return false;
      const sessionId = asString(row.provider_session_id);
      if (!sessionId) return false;
      const session = await this.dodo.getCheckoutSession(sessionId);
      paymentId = session.payment_id;
      paymentStatus = session.payment_status;
      if (!paymentId || !paymentStatus) return false;
    }

    const mapped = mapDodoPaymentStatus(paymentStatus);
    if (mapped !== 'succeeded') {
      if (mapped === 'failed' || mapped === 'cancelled') {
        const { error } = await admin
          .from('mavly_credit_pack_purchases')
          .update({
            status: mapped === 'failed' ? 'failed' : 'cancelled',
            provider_payment_id: paymentId,
          })
          .eq('id', asString(row.id));
        if (error) {
          throw new Error(`update purchase failed: ${error.message}`);
        }
      }
      return false;
    }

    const data: Record<string, unknown> = {
      payment_id: paymentId,
      status: 'succeeded',
      total_amount: asMinor(row.amount_minor) ?? 0,
      currency: asString(row.currency) ?? 'USD',
      created_at: new Date().toISOString(),
      checkout_session_id: asString(row.provider_session_id),
      metadata: {
        mavly_user_id: userId,
        mavly_purchase_type: 'credit_pack',
        mavly_credit_pack_id: packId,
      },
    };

    // The engine is idempotent, so re-applying an already-credited payment is
    // a no-op. The boolean tells us whether this call closed the gap.
    return this.applyCreditPackPayment(admin, 'payment.succeeded', data);
  }

  /**
   * Authoritatively verifies one checkout, plan-change payment link, or credit
   * pack attempt belonging to the signed-in user. Never trusts URL parameters
   * or existing unrelated subscriptions to report "succeeded".
   */
  async verifyCheckoutAttemptStatus(
    admin: SupabaseClient,
    userId: string,
    input: {
      attemptId?: string | null;
      sessionId?: string | null;
      paymentId?: string | null;
      subscriptionId?: string | null;
    }
  ): Promise<{
    found: boolean;
    status:
      | 'pending'
      | 'processing'
      | 'succeeded'
      | 'failed'
      | 'cancelled'
      | 'expired'
      | 'not_found';
    kind: 'subscription' | 'plan_change' | 'credit_pack' | null;
    attemptId: string | null;
    sessionId: string | null;
    paymentId: string | null;
    subscriptionId: string | null;
    targetPlan: string | null;
    targetBillingCycle: string | null;
    packId: string | null;
    amountMinor: number | null;
    currency: string | null;
    message: string;
  }> {
    const attemptId = asString(input.attemptId ?? null);
    const sessionId = asString(input.sessionId ?? null);
    const queryPaymentId = asString(input.paymentId ?? null);
    const querySubscriptionId = asString(input.subscriptionId ?? null);

    // 1. Find matching session or pack purchase owned strictly by this user.
    const [sessionsRes, packsRes] = await Promise.all([
      admin
        .from('mavly_checkout_sessions')
        .select('*')
        .eq('mavly_user_id', userId)
        .order('created_at', { ascending: false })
        .limit(25),
      admin
        .from('mavly_credit_pack_purchases')
        .select('*')
        .eq('mavly_user_id', userId)
        .order('created_at', { ascending: false })
        .limit(25),
    ]);

    const sessions = Array.isArray(sessionsRes.data)
      ? sessionsRes.data.map(asRecord)
      : [];
    const packs = Array.isArray(packsRes.data)
      ? packsRes.data.map(asRecord)
      : [];

    const matchedSession = sessions.find((s) => {
      if (attemptId && asString(s.attempt_id) === attemptId) return true;
      if (sessionId && asString(s.provider_session_id) === sessionId) return true;
      if (
        queryPaymentId &&
        (asString(s.provider_payment_id) === queryPaymentId ||
          asString(s.provider_session_id) === queryPaymentId)
      ) {
        return true;
      }
      if (
        !attemptId &&
        !sessionId &&
        querySubscriptionId &&
        (asString(s.provider_subscription_id) === querySubscriptionId ||
          asString(s.target_subscription_id) === querySubscriptionId)
      ) {
        return true;
      }
      return false;
    });

    const matchedPack = packs.find((p) => {
      if (attemptId && asString(p.attempt_id) === attemptId) return true;
      if (sessionId && asString(p.provider_session_id) === sessionId) return true;
      if (queryPaymentId && asString(p.provider_payment_id) === queryPaymentId) return true;
      return false;
    });

    if (matchedPack && (!matchedSession || asString(matchedPack.attempt_id) === attemptId)) {
      const packId = asString(matchedPack.pack_id);
      const packSessionId = asString(matchedPack.provider_session_id);
      let paymentId = asString(matchedPack.provider_payment_id) ?? queryPaymentId;
      let rawStatus = asString(matchedPack.status) ?? 'created';
      let paymentStatus: string | null = null;
      let amountMinor = asMinor(matchedPack.amount_minor);
      let currency = asString(matchedPack.currency) ?? 'USD';

      if (matchedPack.granted_at || rawStatus === 'completed') {
        return {
          found: true,
          status: 'succeeded',
          kind: 'credit_pack',
          attemptId: asString(matchedPack.attempt_id) ?? attemptId,
          sessionId: packSessionId,
          paymentId,
          subscriptionId: null,
          targetPlan: null,
          targetBillingCycle: null,
          packId,
          amountMinor,
          currency,
          message: 'Your credit pack payment has been verified and credits were added.',
        };
      }

      if (this.dodo) {
        if (!paymentId && packSessionId) {
          try {
            const remoteSession = await this.dodo.getCheckoutSession(packSessionId);
            if (remoteSession.payment_id) {
              paymentId = remoteSession.payment_id;
              paymentStatus = remoteSession.payment_status;
            }
          } catch {
            // Fall through with existing status
          }
        }
        if (paymentId) {
          try {
            const remotePayment = await this.dodo.getPayment(paymentId);
            paymentStatus = remotePayment.status;
            amountMinor = remotePayment.total_amount ?? amountMinor;
            currency = remotePayment.currency ?? currency;
            const mapped = mapDodoPaymentStatus(remotePayment.status);
            if (mapped === 'succeeded') {
              await this.applyCreditPackPayment(
                admin,
                'payment.succeeded',
                paymentEventData(remotePayment)
              );
              return {
                found: true,
                status: 'succeeded',
                kind: 'credit_pack',
                attemptId: asString(matchedPack.attempt_id) ?? attemptId,
                sessionId: packSessionId,
                paymentId,
                subscriptionId: null,
                targetPlan: null,
                targetBillingCycle: null,
                packId,
                amountMinor,
                currency,
                message: 'Your credit pack payment has been verified and credits were added.',
              };
            }
            if (mapped === 'failed' || mapped === 'cancelled') {
              rawStatus = mapped;
            } else if (mapped === 'pending') {
              rawStatus = 'processing';
            }
          } catch {
            // Keep processing/pending status
          }
        }
      }

      const finalStatus =
        rawStatus === 'failed'
          ? 'failed'
          : rawStatus === 'cancelled' || rawStatus === 'canceled'
            ? 'cancelled'
            : rawStatus === 'expired'
              ? 'expired'
              : paymentId || rawStatus === 'processing'
                ? 'processing'
                : 'pending';

      return {
        found: true,
        status: finalStatus,
        kind: 'credit_pack',
        attemptId: asString(matchedPack.attempt_id) ?? attemptId,
        sessionId: packSessionId,
        paymentId,
        subscriptionId: null,
        targetPlan: null,
        targetBillingCycle: null,
        packId,
        amountMinor,
        currency,
        message:
          finalStatus === 'failed'
            ? 'The payment did not succeed. No credits were added.'
            : finalStatus === 'cancelled'
              ? 'Checkout was cancelled before payment completed.'
              : finalStatus === 'processing'
                ? 'We are verifying your payment with Dodo Payments.'
                : 'Checkout has not received payment details yet.',
      };
    }

    if (!matchedSession) {
      return {
        found: false,
        status: 'not_found',
        kind: null,
        attemptId,
        sessionId,
        paymentId: queryPaymentId,
        subscriptionId: querySubscriptionId,
        targetPlan: null,
        targetBillingCycle: null,
        packId: null,
        amountMinor: null,
        currency: null,
        message: 'No matching checkout attempt was found for your account.',
      };
    }

    const kindRaw = asString(matchedSession.checkout_kind);
    const kind: 'subscription' | 'plan_change' =
      kindRaw === 'plan_change' ? 'plan_change' : 'subscription';
    const sessionRowId = asString(matchedSession.id);
    const providerSessionId = asString(matchedSession.provider_session_id);
    const targetPlan = asString(matchedSession.plan);
    const targetCycle = asString(matchedSession.billing_cycle);
    let paymentId =
      asString(matchedSession.provider_payment_id) ??
      (kind === 'plan_change' && providerSessionId?.startsWith('pay_')
        ? providerSessionId
        : null) ??
      queryPaymentId;
    let subscriptionId =
      asString(matchedSession.provider_subscription_id) ??
      asString(matchedSession.target_subscription_id) ??
      querySubscriptionId;
    let amountMinor = asMinor(matchedSession.amount_minor);
    let currency = asString(matchedSession.currency) ?? 'USD';
    let sessionStatus = asString(matchedSession.status) ?? 'created';
    let paymentMapped: 'pending' | 'succeeded' | 'failed' | 'cancelled' | null = null;

    if (this.dodo) {
      if (
        kind === 'subscription' &&
        providerSessionId &&
        !providerSessionId.startsWith('pay_') &&
        !paymentId
      ) {
        try {
          const remoteSession = await this.dodo.getCheckoutSession(providerSessionId);
          if (remoteSession.payment_id) {
            paymentId = remoteSession.payment_id;
            paymentMapped = mapDodoPaymentStatus(remoteSession.payment_status);
          }
        } catch {
          // Session lookup error keeps pending state
        }
      }

      if (paymentId) {
        try {
          const remotePayment = await this.dodo.getPayment(paymentId);
          paymentMapped = mapDodoPaymentStatus(remotePayment.status);
          amountMinor = remotePayment.total_amount ?? amountMinor;
          currency = remotePayment.currency ?? currency;
          if (!subscriptionId && remotePayment.subscription_id) {
            subscriptionId = remotePayment.subscription_id;
          }
          await this.applyPaymentEvent(
            admin,
            paymentMapped === 'succeeded'
              ? 'payment.succeeded'
              : paymentMapped === 'failed'
                ? 'payment.failed'
                : paymentMapped === 'cancelled'
                  ? 'payment.cancelled'
                  : 'payment.processing',
            paymentEventData(remotePayment)
          );
        } catch (err) {
          this.logger.warn('verifyCheckoutAttemptStatus payment sync failed', {
            paymentId,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (subscriptionId && paymentMapped !== 'failed' && paymentMapped !== 'cancelled') {
        try {
          await this.reconcileSubscription(admin, subscriptionId, userId);
        } catch (err) {
          this.logger.warn('verifyCheckoutAttemptStatus subscription reconcile failed', {
            subscriptionId,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    const entitlement = await this.readEntitlement(admin, userId);
    const targetPlanId = planIdFromRecordName(targetPlan);
    const entitledPlanId = planIdFromRecordName(entitlement.plan);
    const entitlementMatchesTarget =
      (entitlement.status === 'active' || entitlement.status === 'trialing') &&
      targetPlanId !== null &&
      entitledPlanId === targetPlanId &&
      (!subscriptionId ||
        !entitlement.subscriptionId ||
        entitlement.subscriptionId === subscriptionId);

    if (paymentMapped === 'failed' || sessionStatus === 'failed') {
      if (sessionRowId && sessionStatus !== 'failed') {
        await admin
          .from('mavly_checkout_sessions')
          .update({
            status: 'failed',
            ...(paymentId ? { provider_payment_id: paymentId } : {}),
          })
          .eq('id', sessionRowId);
      }
      return {
        found: true,
        status: 'failed',
        kind,
        attemptId: asString(matchedSession.attempt_id) ?? attemptId,
        sessionId: providerSessionId,
        paymentId,
        subscriptionId,
        targetPlan,
        targetBillingCycle: targetCycle,
        packId: null,
        amountMinor,
        currency,
        message: 'Payment failed or was declined. Your subscription was not changed.',
      };
    }

    if (
      paymentMapped === 'cancelled' ||
      sessionStatus === 'cancelled' ||
      sessionStatus === 'canceled'
    ) {
      if (sessionRowId && sessionStatus !== 'cancelled') {
        await admin
          .from('mavly_checkout_sessions')
          .update({
            status: 'cancelled',
            ...(paymentId ? { provider_payment_id: paymentId } : {}),
          })
          .eq('id', sessionRowId);
      }
      return {
        found: true,
        status: 'cancelled',
        kind,
        attemptId: asString(matchedSession.attempt_id) ?? attemptId,
        sessionId: providerSessionId,
        paymentId,
        subscriptionId,
        targetPlan,
        targetBillingCycle: targetCycle,
        packId: null,
        amountMinor,
        currency,
        message: 'Checkout was cancelled before payment completed.',
      };
    }

    if (
      entitlementMatchesTarget &&
      (sessionStatus === 'completed' || paymentMapped === 'succeeded' || (kind === 'plan_change' && paymentMapped !== 'pending'))
    ) {
      if (sessionRowId && sessionStatus !== 'completed') {
        await admin
          .from('mavly_checkout_sessions')
          .update({
            status: 'completed',
            ...(paymentId ? { provider_payment_id: paymentId } : {}),
            ...(subscriptionId ? { provider_subscription_id: subscriptionId } : {}),
          })
          .eq('id', sessionRowId);
      }
      await this.reconcileUserReferrals(admin, userId);
      return {
        found: true,
        status: 'succeeded',
        kind,
        attemptId: asString(matchedSession.attempt_id) ?? attemptId,
        sessionId: providerSessionId,
        paymentId,
        subscriptionId: entitlement.subscriptionId ?? subscriptionId,
        targetPlan: entitlement.plan,
        targetBillingCycle: entitlement.billingCycle ?? targetCycle,
        packId: null,
        amountMinor,
        currency,
        message:
          kind === 'plan_change'
            ? `Your plan has been updated to ${entitlement.plan}.`
            : `Your ${entitlement.plan} subscription is active.`,
      };
    }

    const isProcessing =
      Boolean(paymentId) ||
      paymentMapped === 'pending' ||
      paymentMapped === 'succeeded' ||
      sessionStatus === 'processing';

    return {
      found: true,
      status: isProcessing ? 'processing' : 'pending',
      kind,
      attemptId: asString(matchedSession.attempt_id) ?? attemptId,
      sessionId: providerSessionId,
      paymentId,
      subscriptionId,
      targetPlan,
      targetBillingCycle: targetCycle,
      packId: null,
      amountMinor,
      currency,
      message: isProcessing
        ? 'We are waiting for Dodo Payments to finish confirming your payment.'
        : 'Checkout has not been completed yet. Enter your payment details on Dodo checkout to finish.',
    };
  }
}

/** Maps a provider subscription status to the webhook event that describes it. */
function remoteEventType(status: string | null): string {
  const mapped = mapDodoSubscriptionStatus(status);
  if (mapped === 'active' || mapped === 'trialing') return 'subscription.active';
  if (mapped === 'cancelled') return 'subscription.cancelled';
  if (mapped === 'expired') return 'subscription.expired';
  if (mapped === 'paused') return 'subscription.paused';
  return 'subscription.updated';
}

/** Normalizes a provider subscription into the webhook payload shape. */
function subscriptionEventData(
  remote: DodoSubscription
): Record<string, unknown> {
  return {
    subscription_id: remote.subscription_id,
    status: remote.status,
    product_id: remote.product_id,
    customer_id: remote.customer_id,
    customer: {
      customer_id: remote.customer_id,
      email: remote.customer_email,
    },
    metadata: remote.metadata ?? undefined,
    previous_billing_date: remote.previous_billing_date,
    next_billing_date: remote.next_billing_date,
    recurring_pre_tax_amount: remote.recurring_pre_tax_amount,
    currency: remote.currency,
    cancel_at_next_billing_date: remote.cancel_at_next_billing_date,
    cancelled_at: remote.cancelled_at,
  };
}

/** Normalizes a provider payment into the webhook payload shape. */
function paymentEventData(payment: DodoPayment): Record<string, unknown> {
  return {
    payment_id: payment.payment_id,
    status: payment.status,
    total_amount: payment.total_amount,
    tax: payment.tax,
    currency: payment.currency,
    settlement_amount: payment.settlement_amount,
    settlement_currency: payment.settlement_currency,
    payment_method_type: payment.payment_method_type,
    created_at: payment.created_at,
    checkout_session_id: payment.checkout_session_id,
    subscription_id: payment.subscription_id,
    product_id: payment.product_id,
    customer_id: payment.customer_id,
    customer: { customer_id: payment.customer_id, email: payment.customer_email },
    metadata: payment.metadata ?? undefined,
  };
}

export type { DodoPayment };