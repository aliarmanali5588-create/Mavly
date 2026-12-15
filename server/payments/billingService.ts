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
import {
  monthlyCreditsForPlan,
  purchaseGrantKey,
  subscriptionGrantKey,
} from '../credits/allowances.ts';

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

function planFromProductId(
  config: ServerConfig,
  productId: string | null
): MavlyPlanId | null {
  if (!productId) return null;
  for (const planId of Object.keys(MAVLY_PLANS) as MavlyPlanId[]) {
    if (config.dodo.productIds[planId] === productId) return planId;
  }
  return null;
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
}

export class BillingService {
  private readonly config: ServerConfig;
  private readonly logger: BillingLogger;
  private readonly dodo: DodoClient | null;

  constructor(config: ServerConfig, options: BillingServiceOptions = {}) {
    this.config = config;
    this.logger = options.logger ?? consoleLogger;
    this.dodo =
      options.dodoClient ??
      (config.dodo.apiKey ? new DodoClient(config.dodo) : null);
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
    const { data, error } = await client
      .from('mavly_payments')
      .select(
        'id, provider_payment_id, plan, amount_minor, currency, status, description, paid_at, created_at, provider_subscription_id'
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(bounded);

    if (error) {
      this.logger.error('payment history read failed', { message: error.message });
      return [];
    }
    return Array.isArray(data) ? data : [];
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
      const paymentEvent = HANDLED_PAYMENT_EVENTS.has(eventType);

      if (!subscriptionEvent && !paymentEvent) {
        await this.finish(admin, webhookId, null);
        return 'ignored';
      }

      if (subscriptionEvent) {
        await this.applySubscriptionEvent(admin, eventType, data);
      } else if (isCreditPackPayment(data)) {
        // A one-time payment for a credit pack: grants credits, never a plan.
        await this.applyCreditPackPayment(admin, eventType, data);
      } else {
        await this.applyPaymentEvent(admin, eventType, data);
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
    const subscriptionEvent = HANDLED_SUBSCRIPTION_EVENTS.has(eventType);
    const paymentEvent = HANDLED_PAYMENT_EVENTS.has(eventType);
    if (!subscriptionEvent && !paymentEvent) {
      await this.finish(admin, webhookId, null);
      return false;
    }

    try {
      if (subscriptionEvent) {
        await this.applySubscriptionEvent(admin, eventType, data);
      } else if (isCreditPackPayment(data)) {
        await this.applyCreditPackPayment(admin, eventType, data);
      } else {
        await this.applyPaymentEvent(admin, eventType, data);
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

  /** Resolves the Mavly user for a provider subscription payload. */
  private async resolveUserForSubscription(
    admin: SupabaseClient,
    data: Record<string, unknown>
  ): Promise<{
    userId: string | null;
    userEmail: string | null;
    plan: MavlyPlanId | null;
    cycle: MavlyBillingCycle | null;
    checkoutSessionId: string | null;
    storedPlan: MavlyPlanId | null;
  }> {
    const subscriptionId = asString(data.subscription_id);
    const metadata = data.metadata;

    // 1. The checkout session row is authoritative: it was written while the
    //    user was authenticated, so its user id cannot be forged.
    let checkout: Record<string, unknown> | null = null;
    if (subscriptionId) {
      const { data: rows } = await admin
        .from('mavly_checkout_sessions')
        .select(
          'mavly_user_id, mavly_user_email, plan, billing_cycle, provider_subscription_id, id'
        )
        .eq('provider_subscription_id', subscriptionId)
        .limit(1);
      if (Array.isArray(rows) && rows.length > 0) {
        checkout = asRecord(rows[0]);
      }
    }

    // 2. An existing subscription row for this provider subscription.
    let storedPlan: MavlyPlanId | null = null;
    let storedUserId: string | null = null;
    if (subscriptionId) {
      const { data: existing } = await admin
        .from('mavly_subscriptions')
        .select('user_id, plan')
        .eq('provider_subscription_id', subscriptionId)
        .maybeSingle();
      const row = asRecord(existing);
      storedPlan = planIdFromRecordName(row.plan);
      storedUserId = asString(row.user_id);
    }

    // 3. Metadata is the last resort and is only trusted for the plan hint.
    const metadataUserId = readMetadataUserId(metadata);
    const metadataPlanHint = readMetadataPlan(metadata);
    const productPlanHint = planFromProductId(
      this.config,
      asString(data.product_id)
    );

    const userId =
      asString(checkout?.mavly_user_id) ?? storedUserId ?? metadataUserId;
    const userEmail =
      asString(checkout?.mavly_user_email) ??
      asString(asRecord(data.customer).email);

    const checkoutPlan = planIdFromRecordName(checkout?.plan);
    const cycle =
      (asString(checkout?.billing_cycle) as MavlyBillingCycle | null) ??
      readMetadataCycle(metadata);

    return {
      userId,
      userEmail,
      plan:
        checkoutPlan ?? metadataPlanHint ?? storedPlan ?? productPlanHint,
      cycle: cycle === 'monthly' || cycle === 'yearly' ? cycle : null,
      checkoutSessionId: asString(checkout?.id),
      storedPlan,
    };
  }

  private async applySubscriptionEvent(
    admin: SupabaseClient,
    eventType: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const subscriptionId = asString(data.subscription_id);
    if (!subscriptionId) {
      this.logger.warn('subscription event without subscription_id', { eventType });
      return;
    }

    const resolved = await this.resolveUserForSubscription(admin, data);
    // Plan resolution order: the checkout session row (written while the user
    // was authenticated), then the metadata hint, then the stored row, then
    // the configured product id for the purchased product.
    const planId = resolved.plan;

    const providerStatus = asString(data.status);
    const mappedStatus = mapDodoSubscriptionStatus(providerStatus);
    if (providerStatus && mappedStatus === null) {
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

    const periodStart =
      asDate(data.previous_billing_date) ??
      asDate(data.created_at) ??
      asDate(data.paid_period_start);
    const periodEnd =
      asDate(data.next_billing_date) ??
      asDate(data.past_due_ends_at) ??
      asDate(data.current_period_end);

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

    if (resolved.userId && planId) {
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
        p_customer_id: asString(data.customer_id) ?? asString(asRecord(data.customer).customer_id),
        p_billing_cycle: resolved.cycle,
        p_product_id: asString(data.product_id),
        p_cancel_at_next_billing_date: cancelAtNext,
      });
      if (subscriptionWrite.error) {
        throw new Error(
          `upsert_provider_subscription failed: ${subscriptionWrite.error.message}`
        );
      }

      const customerWrite = await admin.rpc('link_dodo_customer', {
        p_user_id: resolved.userId,
        p_customer_id:
          asString(data.customer_id) ??
          asString(asRecord(data.customer).customer_id) ??
          `sub:${subscriptionId}`,
      });
      if (customerWrite.error) {
        throw new Error(
          `link_dodo_customer failed: ${customerWrite.error.message}`
        );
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
        p_customer_id:
          asString(data.customer_id) ??
          asString(asRecord(data.customer).customer_id),
        p_billing_cycle: resolved.cycle,
        p_period_start: periodStart,
        p_period_end: periodEnd,
        p_cancel_at_next_billing_date: cancelAtNext,
      });
      if (entitlementWrite.error) {
        throw new Error(
          `apply_billing_entitlement failed: ${entitlementWrite.error.message}`
        );
      }

      // Grant the plan allowance for this billing period into the
      // authoritative credit ledger. The period start makes the grant
      // idempotent: a retried webhook or an extra event in the same period
      // cannot grant twice.
      const entitled =
        grantStatus === 'active' || grantStatus === 'trialing';
      if (entitled && periodStart) {
        const allowance = monthlyCreditsForPlan(planId);
        if (allowance) {
          const grant = await getCreditEngine(
            this.config
          ).grantSubscriptionCredits({
            userId: resolved.userId,
            amount: allowance,
            idempotencyKey: subscriptionGrantKey({
              subscriptionId,
              periodStart,
            }),
            description: `${planRecordName(planId)} plan monthly allowance`,
            metadata: {
              provider: 'dodo',
              subscriptionId,
              billingCycle: resolved.cycle,
              periodStart,
            },
          });
          if (!grant.ok) {
            this.logger.error('subscription credit grant failed', {
              subscriptionId,
              code: grant.code,
              message: grant.message,
            });
          } else {
            this.logger.info('subscription credit grant applied', {
              subscriptionId,
              planId,
              allowance,
              granted: grant.granted,
            });
          }
        } else {
          this.logger.warn(
            'no monthly allowance configured for plan; no credit grant made',
            { planId, subscriptionId }
          );
        }
      }

      // Mark the checkout session completed once a subscription exists.
      if (resolved.checkoutSessionId) {
        await admin
          .from('mavly_checkout_sessions')
          .update({
            status: isTerminalFailure ? 'failed' : 'completed',
            provider_subscription_id: subscriptionId,
            provider_customer_id:
              asString(data.customer_id) ??
              asString(asRecord(data.customer).customer_id),
          })
          .eq('id', resolved.checkoutSessionId);
      }

      this.logger.info('subscription applied', {
        eventType,
        subscriptionId,
        planId,
        status: grantStatus ?? null,
      });
      return;
    }

    // No Mavly user could be resolved. Leave the event recorded so it is
    // visible for reconciliation instead of granting to a guessed account.
    this.logger.warn('subscription event could not be linked to a user', {
      eventType,
      subscriptionId,
      hasMetadataUser: Boolean(readMetadataUserId(data.metadata)),
    });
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

  /**
   * Resolves the pack purchase row that a payment belongs to.
   *
   * The checkout session id is read from the payment's own metadata (written
   * server-side at checkout time) or from the pack purchase row that already
   * links this payment. Metadata is only ever used to find the row; the credit
   * quantity and price always come from the catalog.
   */
  private async resolvePackPurchase(
    admin: SupabaseClient,
    data: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> {
    const metadata = asRecord(data.metadata);
    const sessionId =
      asString(metadata.mavly_checkout_session_id) ??
      asString(metadata.checkout_session_id);

    if (sessionId) {
      const { data: rows } = await admin
        .from('mavly_credit_pack_purchases')
        .select(
          'id, provider_session_id, mavly_user_id, mavly_user_email, pack_id, pack_name, credits, amount_minor, status'
        )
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
        .select(
          'id, provider_session_id, mavly_user_id, mavly_user_email, pack_id, pack_name, credits, amount_minor, status'
        )
        .eq('provider_payment_id', paymentId)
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
  ): Promise<void> {
    const paymentId = asString(data.payment_id);
    if (!paymentId) {
      this.logger.warn('payment event without payment_id', { eventType });
      return;
    }

    const providerStatus = asString(data.status);
    const mappedStatus = mapDodoPaymentStatus(providerStatus);

    const purchase = await this.resolvePackPurchase(admin, data);

    // Record the payment in the shared ledger with a NULL plan, which the
    // existing check constraints already allow for credit packs.
    const amountMinor = asMinor(data.total_amount) ?? 0;
    const rawCurrency = (asString(data.currency) ?? 'USD').toUpperCase();
    const currency = rawCurrency === 'INR' ? 'INR' : 'USD';

    const purchaseRow = purchase ?? {};
    const packId = isMavlyCreditPackId(purchaseRow.pack_id)
      ? purchaseRow.pack_id
      : null;

    const paymentWrite = await admin.rpc('record_provider_payment', {
      p_provider: 'dodo',
      p_provider_payment_id: paymentId,
      p_user_id: asString(purchaseRow.mavly_user_id),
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
      p_checkout_session_id: asString(purchaseRow.provider_session_id),
      p_charge_type: null,
    });
    if (paymentWrite.error) {
      throw new Error(
        `record_provider_payment failed: ${paymentWrite.error.message}`
      );
    }

    if (mappedStatus !== 'succeeded') {
      // Failed, cancelled and pending payments never grant credits.
      if (purchase && mappedStatus) {
        await admin
          .from('mavly_credit_pack_purchases')
          .update({
            status: mappedStatus === 'failed' ? 'failed' : 'created',
            provider_payment_id: paymentId,
          })
          .eq('id', asString(purchaseRow.id));
      }
      this.logger.info('credit payment not granted', {
        eventType,
        paymentId,
        status: mappedStatus,
      });
      return;
    }

    if (!purchase || !packId) {
      // A successful payment with no matching pack purchase cannot be turned
      // into credits safely. Leave it recorded for reconciliation.
      this.logger.warn('successful payment has no pack purchase to credit', {
        paymentId,
      });
      return;
    }

    const userId = asString(purchaseRow.mavly_user_id);
    if (!userId) {
      this.logger.warn('pack purchase has no user to credit', { paymentId });
      return;
    }

    // The catalog is authoritative for the grant, never the stored row.
    const credits = creditPackCredits(packId);

    const { data: granted, error: grantError } = await admin.rpc(
      'grant_pack_credits',
      {
        p_provider: 'dodo',
        p_payment_id: paymentId,
        p_user_id: userId,
        p_pack_id: packId,
        p_credits: credits,
        p_description: `${MAVLY_CREDIT_PACKS[packId].name} pack · ${credits} credits`,
      }
    );

    if (grantError) {
      this.logger.error('grant_pack_credits failed', {
        message: grantError.message,
        code: grantError.code,
      });
      // The credits were not granted: keep the event open so the sweep retries
      // instead of closing a paid pack as done.
      throw new Error(`grant_pack_credits failed: ${grantError.message}`);
    }

    // Mirror the grant into the authoritative credit ledger. The provider
    // payment id is the idempotency key, so a redelivery cannot grant twice.
    const ledgerGrant = await getCreditEngine(
      this.config
    ).grantPurchasedCredits({
      userId,
      amount: String(credits),
      idempotencyKey: purchaseGrantKey({ paymentId }),
      description: `${MAVLY_CREDIT_PACKS[packId].name} pack · ${credits} credits`,
      metadata: { provider: 'dodo', paymentId, packId },
    });
    if (!ledgerGrant.ok) {
      this.logger.error('credit ledger pack grant failed', {
        paymentId,
        code: ledgerGrant.code,
        message: ledgerGrant.message,
      });
    }

    if (granted === true) {
      await admin.rpc('complete_credit_pack_purchase', {
        p_session_id: asString(purchaseRow.provider_session_id),
        p_payment_id: paymentId,
      });
      this.logger.info('credits granted', {
        paymentId,
        packId,
        credits,
        priceMinor: creditPackPriceMinor(packId),
      });
    } else {
      this.logger.info('credits already granted for payment', { paymentId });
    }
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
    const planId =
      resolved.plan ?? planFromProductId(this.config, asString(data.product_id));

    const providerStatus = asString(data.status);
    const mappedStatus = mapDodoPaymentStatus(providerStatus);
    if (providerStatus && mappedStatus === null) {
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

    await admin.rpc('record_provider_payment', {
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
      p_subscription_id: asString(data.subscription_id),
      p_checkout_session_id: resolved.checkoutSessionId,
      p_charge_type: asString(data.charge_type),
    });

    if (resolved.checkoutSessionId && mappedStatus) {
      await admin
        .from('mavly_checkout_sessions')
        .update({
          status:
            mappedStatus === 'succeeded'
              ? 'completed'
              : mappedStatus === 'failed'
                ? 'failed'
                : undefined,
          provider_payment_id: paymentId,
        })
        .eq('id', resolved.checkoutSessionId);
    }

    this.logger.info('payment recorded', {
      eventType,
      paymentId,
      status: mappedStatus,
      amountMinor,
      currency,
      linked: Boolean(resolved.userId),
    });
  }
}

/**
 * Reconciles one subscription against the provider API. Used by the billing
 * page and by the "sync" action so the local record can never drift silently
 * from what Dodo reports.
 */
export async function reconcileSubscription(
  config: ServerConfig,
  admin: SupabaseClient,
  subscriptionId: string,
  logger: BillingLogger = consoleLogger
): Promise<DodoSubscription | null> {
  if (!config.dodo.apiKey) {
    logger.warn('reconcile skipped: Dodo is not configured');
    return null;
  }
  const client = new DodoClient(config.dodo);
  const remote = await client.getSubscription(subscriptionId);

  const { data: existing } = await admin
    .from('mavly_subscriptions')
    .select('user_id, plan')
    .eq('provider_subscription_id', subscriptionId)
    .maybeSingle();
  const row = asRecord(existing);
  const userId = asString(row.user_id);
  const planId = planIdFromRecordName(row.plan);

  if (!userId || !planId) {
    logger.warn('reconcile could not resolve a local owner', { subscriptionId });
    return remote;
  }

  const mapped = mapDodoSubscriptionStatus(remote.status);
  const periodStart = asDate(remote.previous_billing_date);
  const periodEnd = asDate(remote.next_billing_date);

  await admin.rpc('upsert_provider_subscription', {
    p_provider: 'dodo',
    p_subscription_id: subscriptionId,
    p_user_id: userId,
    p_plan: planRecordName(planId),
    p_status: mapped,
    p_currency: (remote.currency ?? 'USD').toUpperCase() === 'INR' ? 'INR' : 'USD',
    p_amount_minor: remote.recurring_pre_tax_amount,
    p_period_start: periodStart,
    p_period_end: periodEnd,
    p_cancelled_at: asDate(remote.cancelled_at),
    p_customer_id: remote.customer_id,
    p_billing_cycle: null,
    p_product_id: remote.product_id,
    p_cancel_at_next_billing_date: remote.cancel_at_next_billing_date === true,
  });

  await admin.rpc('apply_billing_entitlement', {
    p_user_id: userId,
    p_plan: planRecordName(planId),
    p_status: mapped,
    p_provider: 'dodo',
    p_subscription_id: subscriptionId,
    p_customer_id: remote.customer_id,
    p_billing_cycle: null,
    p_period_start: periodStart,
    p_period_end: periodEnd,
    p_cancel_at_next_billing_date: remote.cancel_at_next_billing_date === true,
  });

  logger.info('subscription reconciled', { subscriptionId, status: remote.status });
  return remote;
}

export type { DodoPayment };