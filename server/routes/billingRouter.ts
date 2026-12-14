import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import { isDodoConfigured, productIdForCycle } from '../config.ts';
import { verifySupabaseRequestUser } from '../supabaseAdmin.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import { DodoClient, DodoApiError, DodoNotConfiguredError } from '../payments/dodoClient.ts';
import { BillingService, reconcileSubscription } from '../payments/billingService.ts';
import { getCreditEngine } from '../credits/creditEngine.ts';
import { ReferralService } from '../referrals/service.ts';
import { verifyDodoWebhookRequest } from '../payments/dodoWebhooks.ts';
import {
  DEFAULT_CREDIT_PACK_ID,
  MAVLY_CREDIT_PACKS,
  MAVLY_CREDIT_PACK_LIST,
  isMavlyCreditPackId,
  type MavlyCreditPackId,
} from '../payments/creditPacks.ts';
import {
  MAVLY_PLANS,
  authoritativeAmountMinor,
  isMavlyBillingCycle,
  isMavlyPlanId,
  type MavlyBillingCycle,
  type MavlyPlanId,
} from '../payments/plans.ts';

/**
 * Mavly billing API.
 *
 * Route map (mounted at /api/billing):
 *   POST /checkout              create a hosted Dodo checkout for the signed-in user
 *   GET  /subscription          current plan, status, renewal date
 *   GET  /payments              the signed-in user's payment history
 *   POST /portal                create a Dodo customer portal session
 *   POST /cancel                cancel the current subscription
 *   POST /change-plan           upgrade/downgrade with server-chosen proration
 *   POST /webhook               verified Dodo event receiver (no bearer token)
 *
 * Every user route resolves the user from the Supabase access token. A plan,
 * price or product id is never read from the request body.
 */

function sendError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string
): void {
  if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
  res.status(status).json({ errors: { errorCode, errorMessage }, data: null });
}

/** Only same-origin browser clients may open a checkout for a user. */
function isSameOriginRequest(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser caller (CLI, server-to-server)
  const expected = `${req.protocol}://${req.headers.host}`;
  try {
    return new URL(origin).origin === new URL(expected).origin;
  } catch {
    return false;
  }
}

function makeIdempotencyKey(prefix: string, parts: unknown[]): string {
  return `${prefix}_${crypto
    .createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex')
    .slice(0, 32)}`;
}

export function createBillingRouter(config: ServerConfig): Router {
  const router = Router();
  const billing = new BillingService(config);
  const referrals = new ReferralService(config.referrals, config.hmacSecret);

  // -------------------------------------------------------------------------
  // Checkout
  // -------------------------------------------------------------------------

  router.post('/checkout', async (req, res) => {
    if (!isDodoConfigured(config.dodo)) {
      sendError(
        res,
        503,
        'BILLING_NOT_CONFIGURED',
        'Payments are not available yet. Please try again later.'
      );
      return;
    }

    if (!isSameOriginRequest(req)) {
      sendError(res, 403, 'CROSS_ORIGIN_DENIED', 'This request is not allowed.');
      return;
    }

    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    const body =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};

    const plan = body.plan;
    const cycle = body.cycle ?? 'monthly';

    if (!isMavlyPlanId(plan)) {
      sendError(
        res,
        400,
        'INVALID_PLAN',
        'Choose a valid Mavly plan to continue.'
      );
      return;
    }
    if (!isMavlyBillingCycle(cycle)) {
      sendError(res, 400, 'INVALID_BILLING_CYCLE', 'Choose monthly or yearly billing.');
      return;
    }

    const productId = productIdForCycle(config.dodo, plan, cycle);
    if (!productId) {
      sendError(
        res,
        503,
        'PLAN_UNAVAILABLE',
        `${MAVLY_PLANS[plan].name} checkout is not available yet. Please choose another plan.`
      );
      return;
    }

    // An existing active subscription on the same plan is not re-opened.
    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const { data: existingSub } = await db
      .from('mavly_subscriptions')
      .select('provider_subscription_id, status, plan, current_period_end')
      .eq('user_id', auth.user.id)
      .in('status', ['active', 'trialing'])
      .order('created_at', { ascending: false })
      .limit(1);

    const existing = Array.isArray(existingSub) ? existingSub[0] : null;
    if (existing) {
      const existingRow = existing as Record<string, unknown>;
      const existingPlan = String(existingRow.plan ?? '').toLowerCase();
      const periodEnd = existingRow.current_period_end;
      const stillCurrent =
        !periodEnd || new Date(String(periodEnd)).getTime() > Date.now();
      if (existingPlan === plan && stillCurrent) {
        sendError(
          res,
          409,
          'SUBSCRIPTION_ALREADY_ACTIVE',
          `Your ${MAVLY_PLANS[plan].name} subscription is already active.`
        );
        return;
      }
    }

    const amountMinor = authoritativeAmountMinor(plan, cycle);
    const dodo = new DodoClient(config.dodo);

    try {
      // The key is derived from the user and the requested plan/cycle, so a
      // double click or a retried request returns the same session rather than
      // opening a second one.
      const idempotencyKey = makeIdempotencyKey('mavly_checkout', [
        auth.user.id,
        plan,
        cycle,
      ]);

      const session = await dodo.createSubscriptionCheckout({
        productId,
        customerEmail: auth.user.email,
        customerName: auth.user.email.split('@')[0] ?? null,
        metadata: {
          mavly_user_id: auth.user.id,
          mavly_plan: plan,
          mavly_billing_cycle: cycle,
        },
        idempotencyKey,
      });

      await db.rpc('record_checkout_session', {
        p_provider: 'dodo',
        p_session_id: session.session_id,
        p_user_id: auth.user.id,
        p_user_email: auth.user.email,
        p_plan: MAVLY_PLANS[plan].recordName,
        p_billing_cycle: cycle satisfies MavlyBillingCycle,
        p_amount_minor: amountMinor,
        p_currency: 'USD',
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          checkoutUrl: session.checkout_url,
          sessionId: session.session_id,
          plan,
          billingCycle: cycle,
          amountMinor,
          currency: 'USD',
        },
      });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError) {
        sendError(res, 503, 'BILLING_NOT_CONFIGURED', err.message);
        return;
      }
      if (err instanceof DodoApiError) {
        console.error('[billing] checkout failed', {
          status: err.status,
          message: err.message,
        });
        sendError(
          res,
          502,
          'CHECKOUT_FAILED',
          'The payment provider could not start checkout. Please try again.'
        );
        return;
      }
      console.error('[billing] checkout error', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        500,
        'CHECKOUT_FAILED',
        'Checkout could not be started. Please try again.'
      );
    }
  });

  // -------------------------------------------------------------------------
  // Subscription state
  // -------------------------------------------------------------------------

  router.get('/subscription', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const entitlement = await billing.readEntitlement(db, auth.user.id);

    // A provider reconciliation keeps the stored renewal date honest without
    // ever granting access on its own.
    let renewalDate = entitlement.currentPeriodEnd;
    if (config.dodo.apiKey && entitlement.subscriptionId) {
      try {
        const remote = await reconcileSubscription(config, db, entitlement.subscriptionId);
        if (remote?.next_billing_date) {
          const parsed = new Date(remote.next_billing_date);
          if (!Number.isNaN(parsed.getTime())) {
            renewalDate = parsed.toISOString();
          }
        }
      } catch (err) {
        console.warn('[billing] reconcile failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        plan: entitlement.plan,
        status: entitlement.status,
        currentPeriodEnd: renewalDate,
        cancelAtNextBillingDate: entitlement.cancelAtNextBillingDate,
        subscriptionId: entitlement.subscriptionId,
        billingCycle: entitlement.billingCycle,
        provider: config.dodo.apiKey ? 'dodo' : null,
        billingConfigured: isDodoConfigured(config.dodo),
      },
    });
  });

  // -------------------------------------------------------------------------
  // Payment history
  // -------------------------------------------------------------------------

  router.get('/payments', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;
    const payments = await billing.readPaymentHistory(db, auth.user.id);

    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: { payments } });
  });

  // -------------------------------------------------------------------------
  // Customer billing portal
  // -------------------------------------------------------------------------

  router.post('/portal', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    if (!isDodoConfigured(config.dodo)) {
      sendError(res, 503, 'BILLING_NOT_CONFIGURED', 'Billing is not available yet.');
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const { data: mapping } = await db
      .from('mavly_dodo_customers')
      .select('provider_customer_id')
      .eq('mavly_user_id', auth.user.id)
      .maybeSingle();

    const customerId =
      mapping && typeof mapping === 'object'
        ? String((mapping as Record<string, unknown>).provider_customer_id ?? '')
        : '';

    if (!customerId) {
      sendError(
        res,
        404,
        'NO_BILLING_ACCOUNT',
        'You do not have a billing account yet. Choose a plan first.'
      );
      return;
    }

    try {
      const dodo = new DodoClient(config.dodo);
      const session = await dodo.createCustomerPortalSession({
        customerId,
        returnUrl: `${config.dodo.successUrl.split('?')[0]}`,
      });
      res.json({ errors: null, data: { portalUrl: session.link } });
    } catch (err) {
      console.error('[billing] portal failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        502,
        'PORTAL_FAILED',
        'The billing portal could not be opened. Please try again.'
      );
    }
  });

  // -------------------------------------------------------------------------
  // Cancellation
  // -------------------------------------------------------------------------

  router.post('/cancel', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    if (!isDodoConfigured(config.dodo)) {
      sendError(res, 503, 'BILLING_NOT_CONFIGURED', 'Billing is not available yet.');
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const { data: subRow } = await db
      .from('mavly_subscriptions')
      .select('provider_subscription_id, status')
      .eq('user_id', auth.user.id)
      .in('status', ['active', 'trialing', 'past_due'])
      .order('created_at', { ascending: false })
      .limit(1);

    const row = (Array.isArray(subRow) ? subRow[0] : null) as Record<
      string,
      unknown
    > | null;
    const subscriptionId = row ? String(row.provider_subscription_id ?? '') : '';

    if (!subscriptionId) {
      sendError(res, 404, 'NO_ACTIVE_SUBSCRIPTION', 'You have no active subscription.');
      return;
    }

    try {
      const dodo = new DodoClient(config.dodo);
      const updated = await dodo.cancelSubscription({
        subscriptionId,
        // Keep access until the paid period ends.
        cancelAtNextBillingDate: true,
        idempotencyKey: makeIdempotencyKey('mavly_cancel', [auth.user.id, subscriptionId]),
      });

      await reconcileSubscription(config, db, subscriptionId).catch(() => null);

      res.json({
        errors: null,
        data: {
          status: updated.status,
          cancelAtNextBillingDate: updated.cancel_at_next_billing_date === true,
          currentPeriodEnd: updated.next_billing_date,
        },
      });
    } catch (err) {
      console.error('[billing] cancel failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        502,
        'CANCEL_FAILED',
        'The subscription could not be cancelled. Please try again.'
      );
    }
  });

  // -------------------------------------------------------------------------
  // Upgrade / downgrade
  // -------------------------------------------------------------------------

  router.post('/change-plan', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    if (!isDodoConfigured(config.dodo)) {
      sendError(res, 503, 'BILLING_NOT_CONFIGURED', 'Billing is not available yet.');
      return;
    }

    const body =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};
    const plan = body.plan;
    if (!isMavlyPlanId(plan)) {
      sendError(res, 400, 'INVALID_PLAN', 'Choose a valid Mavly plan.');
      return;
    }

    const productId = config.dodo.productIds[plan];
    if (!productId) {
      sendError(
        res,
        503,
        'PLAN_UNAVAILABLE',
        `${MAVLY_PLANS[plan].name} is not available right now.`
      );
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const { data: subRow } = await db
      .from('mavly_subscriptions')
      .select('provider_subscription_id, status, plan')
      .eq('user_id', auth.user.id)
      .in('status', ['active', 'trialing'])
      .order('created_at', { ascending: false })
      .limit(1);

    const row = (Array.isArray(subRow) ? subRow[0] : null) as Record<
      string,
      unknown
    > | null;
    const subscriptionId = row ? String(row.provider_subscription_id ?? '') : '';

    if (!subscriptionId) {
      sendError(
        res,
        409,
        'NO_ACTIVE_SUBSCRIPTION',
        'A plan change needs an active subscription. Start a new subscription instead.'
      );
      return;
    }

    if (String(row?.plan ?? '').toLowerCase() === plan) {
      sendError(res, 409, 'PLAN_UNCHANGED', 'You are already on this plan.');
      return;
    }

    // Proration is decided here, never by the client.
    const currentPlan = String(row?.plan ?? '').toLowerCase();
    const currentMinor = isMavlyPlanId(currentPlan)
      ? authoritativeAmountMinor(currentPlan, 'monthly')
      : 0;
    const nextMinor = authoritativeAmountMinor(plan, 'monthly');
    const prorationBillingMode =
      nextMinor >= currentMinor
        ? 'prorated_immediately'
        : 'prorated_immediately_keep_cycle';

    try {
      const dodo = new DodoClient(config.dodo);
      await dodo.changePlan({
        subscriptionId,
        productId,
        prorationBillingMode,
        idempotencyKey: makeIdempotencyKey('mavly_change_plan', [
          auth.user.id,
          subscriptionId,
          plan,
        ]),
      });

      await reconcileSubscription(config, db, subscriptionId).catch(() => null);

      const entitlement = await billing.readEntitlement(db, auth.user.id);
      res.json({
        errors: null,
        data: {
          plan: entitlement.plan,
          status: entitlement.status,
          currentPeriodEnd: entitlement.currentPeriodEnd,
        },
      });
    } catch (err) {
      console.error('[billing] change-plan failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        502,
        'CHANGE_PLAN_FAILED',
        'The plan change could not be completed. Please try again.'
      );
    }
  });

  // -------------------------------------------------------------------------
  // Credit packs (one-time purchases)
  // -------------------------------------------------------------------------

  router.get('/credit-packs', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    // The new credit ledger is the single source of truth for the balance.
    const creditEngine = getCreditEngine(config);
    const ledger = await creditEngine.readSummary(auth.user.id);
    const creditState = ledger.ok
      ? {
          balance: Number(ledger.summary.totalAvailableCredits),
          lifetimeGranted: 0,
          available: true,
        }
      : { balance: 0, lifetimeGranted: 0, available: false };

    // Only the pack id, price and credit count are exposed. Product ids stay
    // server-side.
    const packs = MAVLY_CREDIT_PACK_LIST.map((pack) => ({
      id: pack.id,
      name: pack.name,
      priceMinor: pack.priceMinor,
      credits: pack.credits,
      mostPopular: pack.mostPopular === true,
      available: Boolean(config.dodo.creditPackProductIds[pack.id]),
    }));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        packs,
        defaultPackId: DEFAULT_CREDIT_PACK_ID,
        balance: creditState.balance,
        lifetimeGranted: creditState.lifetimeGranted,
        provider: config.dodo.apiKey ? 'dodo' : null,
        billingConfigured: isDodoConfigured(config.dodo),
      },
    });
  });

  router.post('/credit-packs/checkout', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    if (!isDodoConfigured(config.dodo)) {
      sendError(
        res,
        503,
        'BILLING_NOT_CONFIGURED',
        'Payments are not available yet.'
      );
      return;
    }

    if (!isSameOriginRequest(req)) {
      sendError(res, 403, 'CROSS_ORIGIN_DENIED', 'This request is not allowed.');
      return;
    }

    const body =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};

    // The browser sends only the pack id. Price, credits and product id are
    // resolved here.
    const packId = body.packId;
    if (!isMavlyCreditPackId(packId)) {
      sendError(res, 400, 'INVALID_PACK', 'Choose a valid credit pack.');
      return;
    }

    const pack = MAVLY_CREDIT_PACKS[packId];
    const productId = config.dodo.creditPackProductIds[packId];
    if (!productId) {
      sendError(
        res,
        503,
        'PACK_UNAVAILABLE',
        `${pack.name} credit pack is not available right now.`
      );
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    try {
      const dodo = new DodoClient(config.dodo);
      const session = await dodo.createOneTimeCheckout({
        productId,
        customerEmail: auth.user.email,
        customerName: auth.user.email.split('@')[0] ?? null,
        metadata: {
          mavly_user_id: auth.user.id,
          mavly_purchase_type: 'credit_pack',
          mavly_credit_pack_id: packId,
        },
        idempotencyKey: makeIdempotencyKey('mavly_credit_checkout', [
          auth.user.id,
          packId,
        ]),
      });

      await db.rpc('record_credit_pack_purchase', {
        p_provider: 'dodo',
        p_session_id: session.session_id,
        p_user_id: auth.user.id,
        p_user_email: auth.user.email,
        p_pack_id: pack.id,
        p_pack_name: pack.name,
        p_credits: pack.credits,
        p_amount_minor: pack.priceMinor,
        p_currency: 'USD',
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          checkoutUrl: session.checkout_url,
          sessionId: session.session_id,
          packId: pack.id,
          priceMinor: pack.priceMinor,
          credits: pack.credits,
          currency: 'USD',
        },
      });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError) {
        sendError(res, 503, 'BILLING_NOT_CONFIGURED', err.message);
        return;
      }
      console.error('[billing] credit checkout failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        502,
        'CHECKOUT_FAILED',
        'Checkout could not be started. Please try again.'
      );
    }
  });

  router.get('/credits', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    // Read the authoritative ledger, never the retired legacy cache.
    const creditEngine = getCreditEngine(config);
    const summary = await creditEngine.readSummary(auth.user.id);
    if (!summary.ok) {
      sendError(
        res,
        503,
        summary.code,
        'The credit ledger is not available.'
      );
      return;
    }
    const history = await creditEngine.listTransactions(auth.user.id, 50);
    if (!history.ok) {
      sendError(res, 503, history.code, 'The credit history is not available.');
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        balance: Number(summary.summary.totalAvailableCredits),
        lifetimeGranted: 0,
        transactions: history.transactions,
      },
    });
  });

  // -------------------------------------------------------------------------
  // Webhook (signature-verified, no bearer token)
  // -------------------------------------------------------------------------

  router.post('/webhook', async (req, res) => {
    if (!config.dodo.webhookKey) {
      console.error('[billing] webhook rejected: DODO_PAYMENTS_WEBHOOK_KEY is not set');
      sendError(
        res,
        503,
        'WEBHOOK_NOT_CONFIGURED',
        'The webhook receiver is not configured.'
      );
      return;
    }

    const verification = verifyDodoWebhookRequest({
      rawBody: (req as Request & { rawBody?: Buffer }).rawBody,
      headers: req.headers as Record<string, unknown>,
      secret: config.dodo.webhookKey,
    });

    if (!verification.ok) {
      console.warn('[billing] webhook signature rejected', {
        reason: verification.reason,
      });
      sendError(res, 400, 'INVALID_SIGNATURE', 'Webhook signature verification failed.');
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    if (!adminClient) {
      console.error('[billing] webhook cannot be stored: service-role client unavailable');
      sendError(
        res,
        503,
        'DATABASE_NOT_CONFIGURED',
        'Billing storage is not configured.'
      );
      return;
    }

    const webhookId = req.headers['webhook-id'];
    const eventId = Array.isArray(webhookId) ? webhookId[0] : webhookId;
    if (!eventId) {
      sendError(res, 400, 'MISSING_EVENT_ID', 'webhook-id header is required.');
      return;
    }

    const payload =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};

    // Acknowledge immediately; Dodo retries on any non-2xx.
    res.status(200).json({ received: true });

    const outcome = await billing.handleVerifiedEvent(
      adminClient,
      {
        business_id: typeof payload.business_id === 'string' ? payload.business_id : null,
        type: String(payload.type ?? ''),
        timestamp: typeof payload.timestamp === 'string' ? payload.timestamp : null,
        data:
          payload.data && typeof payload.data === 'object'
            ? (payload.data as Record<string, unknown>)
            : {},
      },
      String(eventId)
    );

    // The referral engine runs on the same verified event. It is idempotent
    // (`referral:reward:<referred_user_id>`), so a duplicate delivery, a
    // renewal or an upgrade can never create a second reward. Failures here
    // must not turn an acknowledged billing webhook into a retry loop.
    try {
      await referrals.handleProviderEvent(
        adminClient,
        String(payload.type ?? ''),
        payload.data && typeof payload.data === 'object'
          ? (payload.data as Record<string, unknown>)
          : {}
      );
    } catch (err) {
      console.error('[billing] referral hook failed', {
        eventId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if (outcome === 'error') {
      console.error('[billing] webhook application failed', { eventId });
    } else if (outcome !== 'ignored') {
      console.log('[billing] webhook outcome', { eventId, outcome });
    }
  });

  return router;
}