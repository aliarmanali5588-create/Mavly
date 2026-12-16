import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import {
  isDodoConfigured,
  isDuplicatePlanProductId,
  productIdForCycle,
} from '../config.ts';
import { verifySupabaseRequestUser } from '../supabaseAdmin.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import { DodoClient, DodoApiError, DodoNotConfiguredError } from '../payments/dodoClient.ts';
import { BillingService } from '../payments/billingService.ts';
import { getCreditEngine } from '../credits/creditEngine.ts';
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
  getPublicPlanCatalog,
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
 *   POST /sync                  verify and repair this user's purchases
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

function makeAttemptId(candidate?: unknown): string {
  if (typeof candidate === 'string' && SAFE_CONTEXT_ID.test(candidate.trim())) {
    return candidate.trim();
  }
  return crypto.randomUUID();
}

const SAFE_CONTEXT_ID = /^[A-Za-z0-9_-]{1,120}$/;

/**
 * Builds the post-checkout return URL from the server success URL. The browser
 * may only pass opaque job/project/checkout reference ids; the host and path
 * always come from server config, so this cannot become an open redirect.
 */
function billingReturnUrl(
  config: ServerConfig,
  body: Record<string, unknown>,
  serverContext: {
    attemptId?: string;
    kind?: 'subscription' | 'plan_change' | 'credit_pack';
  } = {}
): string | undefined {
  const raw =
    body.returnContext && typeof body.returnContext === 'object'
      ? (body.returnContext as Record<string, unknown>)
      : {};
  const resumeJob =
    typeof raw.resumeJob === 'string' && SAFE_CONTEXT_ID.test(raw.resumeJob)
      ? raw.resumeJob
      : null;
  const project =
    typeof raw.project === 'string' && SAFE_CONTEXT_ID.test(raw.project)
      ? raw.project
      : null;
  const checkoutRef =
    typeof raw.checkoutRef === 'string' && SAFE_CONTEXT_ID.test(raw.checkoutRef)
      ? raw.checkoutRef
      : null;

  let success: URL;
  try {
    success = new URL(config.dodo.successUrl);
  } catch {
    return undefined;
  }
  // A paused job always returns to the credit purchase page so the Resume
  // Work action is shown next to the verified credit result.
  const target = resumeJob
    ? `${success.origin}/dashboard/pricing`
    : success.toString();
  const url = new URL(target);
  url.searchParams.set('payment', 'return');
  if (serverContext.attemptId) url.searchParams.set('attemptId', serverContext.attemptId);
  if (serverContext.kind) url.searchParams.set('kind', serverContext.kind);
  if (resumeJob) url.searchParams.set('resumeJob', resumeJob);
  if (project) url.searchParams.set('project', project);
  if (checkoutRef) url.searchParams.set('checkoutRef', checkoutRef);
  return url.toString();
}

export function createBillingRouter(config: ServerConfig): Router {
  const router = Router();
  const billing = new BillingService(config);

  // -------------------------------------------------------------------------
  // Public authoritative plan catalog (never exposes Dodo product IDs)
  // -------------------------------------------------------------------------

  router.get('/plans', (_req, res) => {
    const plans = getPublicPlanCatalog().map((plan) => ({
      ...plan,
      monthlyAvailable:
        Boolean(config.dodo.productIds[plan.id]) &&
        !isDuplicatePlanProductId(config.dodo, plan.id, 'monthly'),
      yearlyAvailable:
        Boolean(config.dodo.yearlyProductIds[plan.id]) &&
        !isDuplicatePlanProductId(config.dodo, plan.id, 'yearly'),
    }));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        plans,
        billingConfigured: isDodoConfigured(config.dodo),
      },
    });
  });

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
    if (isDuplicatePlanProductId(config.dodo, plan, cycle)) {
      sendError(
        res,
        503,
        'PLAN_MISCONFIGURED',
        `${MAVLY_PLANS[plan].name} has a duplicate provider product configuration. Please contact support.`
      );
      return;
    }

    // Block duplicate subscriptions cleanly: an active/trialing subscriber on
    // ANY plan must change their existing subscription rather than creating a
    // second overlapping Dodo subscription.
    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const [{ data: existingSub }, { data: existingEntitlement }, { data: customerMap }] =
      await Promise.all([
        db
          .from('mavly_subscriptions')
          .select('provider_subscription_id, status, plan, billing_cycle, current_period_end')
          .eq('user_id', auth.user.id)
          .in('status', ['active', 'trialing'])
          .order('created_at', { ascending: false })
          .limit(1),
        db
          .from('mavly_billing_entitlements')
          .select('plan, status, billing_cycle, provider_subscription_id, current_period_end')
          .eq('mavly_user_id', auth.user.id)
          .maybeSingle(),
        db
          .from('mavly_dodo_customers')
          .select('provider_customer_id')
          .eq('mavly_user_id', auth.user.id)
          .maybeSingle(),
      ]);

    const subRow = Array.isArray(existingSub)
      ? (existingSub[0] as Record<string, unknown> | undefined)
      : undefined;
    const entRow = existingEntitlement as Record<string, unknown> | null;
    const activeSubRow = subRow ?? (
      entRow && (entRow.status === 'active' || entRow.status === 'trialing')
        ? entRow
        : undefined
    );

    if (activeSubRow) {
      const existingPlan = String(activeSubRow.plan ?? '').toLowerCase();
      const existingCycle = String(activeSubRow.billing_cycle ?? '').toLowerCase();
      const periodEnd = activeSubRow.current_period_end;
      const subscriptionId = String(activeSubRow.provider_subscription_id ?? '');
      const stillCurrent =
        !periodEnd || new Date(String(periodEnd)).getTime() > Date.now();
      if (stillCurrent && existingPlan !== 'free' && existingPlan !== '') {
        if (existingPlan === plan && (!existingCycle || existingCycle === cycle)) {
          sendError(
            res,
            409,
            'SUBSCRIPTION_ALREADY_ACTIVE',
            `Your ${MAVLY_PLANS[plan].name} subscription is already active.`
          );
          return;
        }
        if (subscriptionId && isMavlyPlanId(plan)) {
          try {
            const currentCycle: MavlyBillingCycle =
              existingCycle === 'yearly' ? 'yearly' : 'monthly';
            const targetCycle: MavlyBillingCycle = isMavlyBillingCycle(body.cycle)
              ? body.cycle
              : currentCycle;
            const cycleProductId = productIdForCycle(config.dodo, plan, targetCycle);
            if (!cycleProductId || isDuplicatePlanProductId(config.dodo, plan, targetCycle)) {
              sendError(
                res,
                503,
                'PLAN_UNAVAILABLE',
                `${MAVLY_PLANS[plan].name} is not available for ${targetCycle} billing right now.`
              );
              return;
            }
            const currentMinor = isMavlyPlanId(existingPlan)
              ? authoritativeAmountMinor(existingPlan, currentCycle)
              : 0;
            const nextMinor = authoritativeAmountMinor(plan, targetCycle);
            const isUpgrade = nextMinor >= currentMinor;
            const prorationBillingMode = isUpgrade
              ? 'prorated_immediately'
              : 'prorated_immediately_keep_cycle';
            const attemptId = makeAttemptId(body.attemptId);
            const returnUrl = billingReturnUrl(config, body, {
              attemptId,
              kind: 'plan_change',
            });
            const dodo = new DodoClient(config.dodo);
            const changeResult = await dodo.changePlan({
              subscriptionId,
              productId: cycleProductId,
              prorationBillingMode,
              onPaymentFailure: 'prevent_change',
              collectViaPaymentLink: isUpgrade,
              cancelOlderPaymentLink: isUpgrade,
              effectiveAt: 'immediately',
              returnUrl,
              idempotencyKey: makeIdempotencyKey('mavly_change_plan', [
                auth.user.id,
                attemptId,
                subscriptionId,
                plan,
                targetCycle,
              ]),
            });

            if (changeResult.payment_link) {
              const sessionKey = changeResult.payment_id ?? `pc_${attemptId}`;
              try {
                await db.rpc('record_checkout_session_v2', {
                  p_provider: 'dodo',
                  p_session_id: sessionKey,
                  p_user_id: auth.user.id,
                  p_user_email: auth.user.email,
                  p_plan: MAVLY_PLANS[plan].recordName,
                  p_billing_cycle: targetCycle,
                  p_amount_minor: nextMinor,
                  p_currency: 'USD',
                  p_attempt_id: attemptId,
                  p_checkout_kind: 'plan_change',
                  p_product_id: cycleProductId,
                  p_checkout_url: changeResult.payment_link,
                  p_target_subscription_id: subscriptionId,
                  p_expires_at: changeResult.expires_on,
                });
              } catch {
                // ignore
              }

              res.setHeader('Cache-Control', 'no-store');
              res.json({
                errors: null,
                data: {
                  requiresPaymentAction: true,
                  checkoutUrl: changeResult.payment_link,
                  sessionId: sessionKey,
                  attemptId,
                  plan,
                  billingCycle: targetCycle,
                  amountMinor: nextMinor,
                  currency: 'USD',
                },
              });
              return;
            }

            const remote = await billing
              .reconcileSubscription(db, subscriptionId, auth.user.id)
              .catch((reconcileErr) => {
                console.warn('[billing] checkout plan-switch reconcile failed', {
                  subscriptionId,
                  error:
                    reconcileErr instanceof Error
                      ? reconcileErr.message
                      : String(reconcileErr),
                });
                return null;
              });
            if (remote && remote.product_id && remote.product_id !== cycleProductId) {
              sendError(
                res,
                402,
                'PLAN_CHANGE_PAYMENT_REQUIRED',
                'Payment did not succeed, so your existing plan was kept unchanged.'
              );
              return;
            }
            const entitlement = await billing.readEntitlement(db, auth.user.id);
            res.setHeader('Cache-Control', 'no-store');
            res.json({
              errors: null,
              data: {
                requiresPaymentAction: false,
                attemptId,
                plan: entitlement.plan,
                status: entitlement.status,
                billingCycle: entitlement.billingCycle,
              },
            });
            return;
          } catch (err) {
            if (err instanceof DodoApiError && (err.status === 402 || err.status === 400)) {
              sendError(
                res,
                402,
                'PLAN_CHANGE_PAYMENT_FAILED',
                err.message || 'Payment could not be completed. Your current plan was kept.'
              );
              return;
            }
            console.error('[billing] checkout plan switch failed', {
              error: err instanceof Error ? err.message : String(err),
            });
            sendError(
              res,
              502,
              'CHANGE_PLAN_FAILED',
              'Your existing subscription could not be switched right now. Please try again.'
            );
            return;
          }
        }

        // An active subscription that cannot be switched (missing provider
        // subscription id, or an unrecognised plan) must never fall through to
        // a fresh checkout: that would open a second, overlapping subscription
        // and charge the customer twice. Return a clear, actionable error.
        sendError(
          res,
          409,
          'SUBSCRIPTION_CHANGE_UNAVAILABLE',
          'Your current subscription cannot be switched automatically right now. Please contact support and we will move you to the new plan without charging you twice.'
        );
        return;
      }
    }

    const amountMinor = authoritativeAmountMinor(plan, cycle);
    const dodo = new DodoClient(config.dodo);
    const attemptId = makeAttemptId(body.attemptId);
    const customerId =
      customerMap && typeof customerMap === 'object'
        ? String((customerMap as Record<string, unknown>).provider_customer_id ?? '') || null
        : null;

    try {
      // Verify the configured Dodo product actually exists as a positive-priced
      // recurring subscription product (prevents $0/non-recurring misconfigs).
      try {
        const productInfo = await dodo.getProduct(productId);
        if (!productInfo.is_recurring) {
          sendError(
            res,
            422,
            'PRODUCT_MISCONFIGURED',
            'The selected plan product is not configured as a recurring subscription in Dodo Payments.'
          );
          return;
        }
        if (productInfo.price !== null && productInfo.price <= 0) {
          sendError(
            res,
            422,
            'PRODUCT_MISCONFIGURED',
            'The selected plan product must have a positive recurring price.'
          );
          return;
        }
      } catch (err) {
        if (err instanceof DodoApiError && err.status === 404) {
          console.warn('[billing] product metadata lookup returned 404, continuing', {
            productId,
          });
        } else {
          throw err;
        }
      }

      const idempotencyKey = makeIdempotencyKey('mavly_checkout', [
        auth.user.id,
        attemptId,
        plan,
        cycle,
      ]);

      const returnUrl = billingReturnUrl(config, body, {
        attemptId,
        kind: 'subscription',
      });

      const session = await dodo.createSubscriptionCheckout({
        productId,
        customerId,
        customerEmail: auth.user.email,
        customerName: auth.user.email.split('@')[0] ?? null,
        metadata: {
          mavly_user_id: auth.user.id,
          mavly_plan: plan,
          mavly_billing_cycle: cycle,
          mavly_attempt_id: attemptId,
        },
        idempotencyKey,
        returnUrl,
      });

      // The checkout session row links a verified webhook and attempt status
      // polling to the authenticated user. Fall back to v1 RPC on older DBs.
      let recordError = (
        await db.rpc('record_checkout_session_v2', {
          p_provider: 'dodo',
          p_session_id: session.session_id,
          p_user_id: auth.user.id,
          p_user_email: auth.user.email,
          p_plan: MAVLY_PLANS[plan].recordName,
          p_billing_cycle: cycle satisfies MavlyBillingCycle,
          p_amount_minor: amountMinor,
          p_currency: 'USD',
          p_attempt_id: attemptId,
          p_checkout_kind: 'subscription',
          p_product_id: productId,
          p_checkout_url: session.checkout_url,
          p_target_subscription_id: null,
          p_expires_at: null,
        })
      ).error;

      if (recordError) {
        recordError = (
          await db.rpc('record_checkout_session', {
            p_provider: 'dodo',
            p_session_id: session.session_id,
            p_user_id: auth.user.id,
            p_user_email: auth.user.email,
            p_plan: MAVLY_PLANS[plan].recordName,
            p_billing_cycle: cycle satisfies MavlyBillingCycle,
            p_amount_minor: amountMinor,
            p_currency: 'USD',
          })
        ).error;
      }

      if (recordError) {
        console.error('[billing] checkout session record failed', {
          message: recordError.message,
        });
        sendError(
          res,
          502,
          'CHECKOUT_FAILED',
          'Checkout could not be started. Please try again.'
        );
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          checkoutUrl: session.checkout_url,
          sessionId: session.session_id,
          attemptId,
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

    let entitlement = await billing.readEntitlement(db, auth.user.id);

    // A provider reconciliation keeps the stored plan, status, and renewal date
    // authoritative without ever trusting client redirects.
    let renewalDate = entitlement.currentPeriodEnd;
    if (config.dodo.apiKey && entitlement.subscriptionId) {
      try {
        const remote = await billing.reconcileSubscription(
          db,
          entitlement.subscriptionId,
          auth.user.id
        );
        entitlement = await billing.readEntitlement(db, auth.user.id);
        renewalDate = entitlement.currentPeriodEnd;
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
  // Provider reconciliation (self-service recovery)
  // -------------------------------------------------------------------------

  /**
   * Verifies this user's purchases against Dodo and repairs anything Mavly
   * missed. Unauthenticated callers cannot reach it, and the user id comes
   * from the verified access token — never from the body.
   */
  router.post('/sync', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    if (!adminClient) {
      sendError(
        res,
        503,
        'BILLING_STORAGE_UNAVAILABLE',
        'Billing storage is not configured.'
      );
      return;
    }

    try {
      const result = await billing.reconcileUserBilling(
        adminClient,
        auth.user.id
      );
      const entitlement = await billing.readEntitlement(
        adminClient,
        auth.user.id
      );
      const ledger = await getCreditEngine(config).readSummary(auth.user.id);

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          ...result,
          entitlement: {
            plan: entitlement.plan,
            status: entitlement.status,
            currentPeriodEnd: entitlement.currentPeriodEnd,
            billingCycle: entitlement.billingCycle,
          },
          credits: ledger.ok
            ? Number(ledger.summary.totalAvailableCredits)
            : null,
        },
      });
    } catch (err) {
      console.error('[billing] sync failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        502,
        'SYNC_FAILED',
        'Your purchases could not be verified with the payment provider. Please try again.'
      );
    }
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

    let customerId =
      mapping && typeof mapping === 'object'
        ? String((mapping as Record<string, unknown>).provider_customer_id ?? '')
        : '';

    // A webhook that ran before the customer mapping existed still stored the
    // provider customer id on the subscription/entitlement. Recovering it here
    // is what makes the portal work instead of returning NO_BILLING_ACCOUNT
    // for a customer who is clearly paying.
    if (!customerId) {
      const { data: subRow } = await db
        .from('mavly_subscriptions')
        .select('provider_customer_id')
        .eq('user_id', auth.user.id)
        .not('provider_customer_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1);
      const fromSubscription = Array.isArray(subRow)
        ? String((subRow[0] as Record<string, unknown>)?.provider_customer_id ?? '')
        : '';
      if (fromSubscription) {
        customerId = fromSubscription;
        await db.rpc('link_dodo_customer', {
          p_user_id: auth.user.id,
          p_customer_id: customerId,
        });
      }
    }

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

      await billing
        .reconcileSubscription(db, subscriptionId, auth.user.id)
        .catch(() => null);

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
  // Authoritative checkout / payment verification
  // -------------------------------------------------------------------------

  router.get('/checkout-status', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const attemptId =
      typeof req.query.attemptId === 'string' ? req.query.attemptId : null;
    const sessionId =
      typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
    const paymentId =
      typeof req.query.paymentId === 'string' ? req.query.paymentId : null;
    const subscriptionId =
      typeof req.query.subscriptionId === 'string' ? req.query.subscriptionId : null;

    try {
      const verification = await billing.verifyCheckoutAttemptStatus(
        db,
        auth.user.id,
        { attemptId, sessionId, paymentId, subscriptionId }
      );
      const [entitlement, ledger] = await Promise.all([
        billing.readEntitlement(db, auth.user.id),
        getCreditEngine(config).readSummary(auth.user.id),
      ]);

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          ...verification,
          entitlement: {
            plan: entitlement.plan,
            status: entitlement.status,
            currentPeriodEnd: entitlement.currentPeriodEnd,
            billingCycle: entitlement.billingCycle,
            subscriptionId: entitlement.subscriptionId,
          },
          credits: ledger.ok
            ? Number(ledger.summary.totalAvailableCredits)
            : null,
        },
      });
    } catch (err) {
      console.error('[billing] checkout-status failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendError(
        res,
        502,
        'STATUS_CHECK_FAILED',
        'Could not verify checkout status with the payment provider.'
      );
    }
  });

  // -------------------------------------------------------------------------
  // Upgrade / downgrade preview & execution
  // -------------------------------------------------------------------------

  router.post('/change-plan/preview', async (req, res) => {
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

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const { data: subRow } = await db
      .from('mavly_subscriptions')
      .select('provider_subscription_id, status, plan, billing_cycle')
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
        'A plan change requires an active subscription.'
      );
      return;
    }

    const currentPlan = String(row?.plan ?? '').toLowerCase();
    if (currentPlan === plan) {
      sendError(res, 409, 'PLAN_UNCHANGED', 'You are already on this plan.');
      return;
    }

    const currentCycle: MavlyBillingCycle =
      String(row?.billing_cycle ?? '').toLowerCase() === 'yearly'
        ? 'yearly'
        : 'monthly';
    const cycleProductId = productIdForCycle(config.dodo, plan, currentCycle);
    if (!cycleProductId || isDuplicatePlanProductId(config.dodo, plan, currentCycle)) {
      sendError(
        res,
        503,
        'PLAN_UNAVAILABLE',
        `${MAVLY_PLANS[plan].name} is not available for ${currentCycle} billing right now.`
      );
      return;
    }

    const currentMinor = isMavlyPlanId(currentPlan)
      ? authoritativeAmountMinor(currentPlan, currentCycle)
      : 0;
    const nextMinor = authoritativeAmountMinor(plan, currentCycle);
    const isUpgrade = nextMinor >= currentMinor;
    const prorationBillingMode = isUpgrade
      ? 'prorated_immediately'
      : 'prorated_immediately_keep_cycle';

    const dodo = new DodoClient(config.dodo);
    let immediateCharge: {
      totalAmountMinor: number;
      currency: string;
      taxMinor: number | null;
      settlementAmountMinor: number | null;
      settlementCurrency: string | null;
    } | null = null;
    let previewAvailable = false;

    try {
      const preview = await dodo.previewChangePlan({
        subscriptionId,
        productId: cycleProductId,
        prorationBillingMode,
      });
      previewAvailable = true;
      immediateCharge = {
        totalAmountMinor: preview.immediate_charge.summary.total_amount,
        currency: preview.immediate_charge.summary.currency,
        taxMinor: preview.immediate_charge.summary.tax,
        settlementAmountMinor: preview.immediate_charge.summary.settlement_amount,
        settlementCurrency: preview.immediate_charge.summary.settlement_currency,
      };
    } catch (err) {
      console.warn('[billing] change-plan preview unavailable', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        currentPlan: isMavlyPlanId(currentPlan) ? MAVLY_PLANS[currentPlan].recordName : row?.plan,
        targetPlan: MAVLY_PLANS[plan].recordName,
        targetPlanId: plan,
        billingCycle: currentCycle,
        isUpgrade,
        prorationBillingMode,
        currentAmountMinor: currentMinor,
        targetAmountMinor: nextMinor,
        currentCredits: isMavlyPlanId(currentPlan) ? MAVLY_PLANS[currentPlan].monthlyCredits : 0,
        targetCredits: MAVLY_PLANS[plan].monthlyCredits,
        previewAvailable,
        immediateCharge,
      },
    });
  });

  router.post('/change-plan', async (req, res) => {
    if (!isSameOriginRequest(req)) {
      sendError(res, 403, 'CROSS_ORIGIN_DENIED', 'This request is not allowed.');
      return;
    }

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

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;

    const { data: subRow } = await db
      .from('mavly_subscriptions')
      .select('provider_subscription_id, status, plan, billing_cycle')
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

    // A plan change stays on the customer's current billing cycle.
    const currentCycle: MavlyBillingCycle =
      String(row?.billing_cycle ?? '').toLowerCase() === 'yearly'
        ? 'yearly'
        : 'monthly';
    const cycleProductId = productIdForCycle(config.dodo, plan, currentCycle);
    if (!cycleProductId || isDuplicatePlanProductId(config.dodo, plan, currentCycle)) {
      sendError(
        res,
        503,
        'PLAN_UNAVAILABLE',
        `${MAVLY_PLANS[plan].name} is not available for ${currentCycle} billing right now.`
      );
      return;
    }

    // Proration is decided here, never by the client.
    const currentPlan = String(row?.plan ?? '').toLowerCase();
    const currentMinor = isMavlyPlanId(currentPlan)
      ? authoritativeAmountMinor(currentPlan, currentCycle)
      : 0;
    const nextMinor = authoritativeAmountMinor(plan, currentCycle);
    const isUpgrade = nextMinor >= currentMinor;
    const prorationBillingMode = isUpgrade
      ? 'prorated_immediately'
      : 'prorated_immediately_keep_cycle';

    const attemptId = makeAttemptId(body.attemptId);
    const returnUrl = billingReturnUrl(config, body, {
      attemptId,
      kind: 'plan_change',
    });

    try {
      const dodo = new DodoClient(config.dodo);
      const changeResult = await dodo.changePlan({
        subscriptionId,
        productId: cycleProductId,
        prorationBillingMode,
        onPaymentFailure: 'prevent_change',
        collectViaPaymentLink: isUpgrade,
        cancelOlderPaymentLink: isUpgrade,
        effectiveAt: 'immediately',
        returnUrl,
        idempotencyKey: makeIdempotencyKey('mavly_change_plan', [
          auth.user.id,
          attemptId,
          subscriptionId,
          plan,
          currentCycle,
        ]),
      });

      // When Dodo issues a payment link (e.g. 3DS/UPI/mandate or no card charge),
      // DO NOT switch the plan locally yet. Record the open attempt and hand
      // the customer to Dodo Checkout so payment completion drives activation.
      if (changeResult.payment_link) {
        const sessionKey = changeResult.payment_id ?? `pc_${attemptId}`;
        await db
          .rpc('record_checkout_session_v2', {
            p_provider: 'dodo',
            p_session_id: sessionKey,
            p_user_id: auth.user.id,
            p_user_email: auth.user.email,
            p_plan: MAVLY_PLANS[plan].recordName,
            p_billing_cycle: currentCycle,
            p_amount_minor: nextMinor,
            p_currency: 'USD',
            p_attempt_id: attemptId,
            p_checkout_kind: 'plan_change',
            p_product_id: cycleProductId,
            p_checkout_url: changeResult.payment_link,
            p_target_subscription_id: subscriptionId,
            p_expires_at: changeResult.expires_on,
          })
          .then(async (resRpc) => {
            if (resRpc.error) {
              console.warn('[billing] record_checkout_session_v2 fallback', {
                message: resRpc.error.message,
              });
              const v1 = await db.rpc('record_checkout_session', {
                p_provider: 'dodo',
                p_session_id: sessionKey,
                p_user_id: auth.user.id,
                p_user_email: auth.user.email,
                p_plan: MAVLY_PLANS[plan].recordName,
                p_billing_cycle: currentCycle,
                p_amount_minor: nextMinor,
                p_currency: 'USD',
              });
              if (v1.error) {
                console.error('[billing] record_checkout_session failed', {
                  message: v1.error.message,
                });
              }
            }
          });

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          errors: null,
          data: {
            requiresPaymentAction: true,
            checkoutUrl: changeResult.payment_link,
            paymentId: changeResult.payment_id,
            expiresOn: changeResult.expires_on,
            attemptId,
            subscriptionId,
            targetPlan: MAVLY_PLANS[plan].recordName,
            billingCycle: currentCycle,
          },
        });
        return;
      }

      // Immediate charge or no-bill downgrade: reconcile from Dodo and confirm
      // the remote subscription actually transitioned to the requested product.
      const remote = await billing.reconcileSubscription(
        db,
        subscriptionId,
        auth.user.id
      );

      if (remote && remote.product_id && remote.product_id !== cycleProductId) {
        sendError(
          res,
          402,
          'PLAN_CHANGE_PAYMENT_REQUIRED',
          'Payment did not succeed, so your existing plan was kept unchanged.'
        );
        return;
      }

      const entitlement = await billing.readEntitlement(db, auth.user.id);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          requiresPaymentAction: false,
          attemptId,
          plan: entitlement.plan,
          status: entitlement.status,
          billingCycle: entitlement.billingCycle,
          currentPeriodEnd: entitlement.currentPeriodEnd,
        },
      });
    } catch (err) {
      if (err instanceof DodoApiError && (err.status === 402 || err.status === 400)) {
        sendError(
          res,
          402,
          'PLAN_CHANGE_PAYMENT_FAILED',
          err.message || 'Payment could not be completed. Your current plan was kept.'
        );
        return;
      }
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
    const attemptId = makeAttemptId(body.attemptId);

    const { data: customerMap } = await db
      .from('mavly_dodo_customers')
      .select('provider_customer_id')
      .eq('mavly_user_id', auth.user.id)
      .maybeSingle();
    const customerId =
      customerMap && typeof customerMap === 'object'
        ? String((customerMap as Record<string, unknown>).provider_customer_id ?? '') || null
        : null;

    try {
      const dodo = new DodoClient(config.dodo);
      const returnUrl = billingReturnUrl(config, body, {
        attemptId,
        kind: 'credit_pack',
      });
      const session = await dodo.createOneTimeCheckout({
        productId,
        customerId,
        customerEmail: auth.user.email,
        customerName: auth.user.email.split('@')[0] ?? null,
        metadata: {
          mavly_user_id: auth.user.id,
          mavly_purchase_type: 'credit_pack',
          mavly_credit_pack_id: packId,
          mavly_attempt_id: attemptId,
        },
        idempotencyKey: makeIdempotencyKey('mavly_credit_checkout', [
          auth.user.id,
          attemptId,
          packId,
        ]),
        returnUrl,
      });

      let recordError = (
        await db.rpc('record_credit_pack_purchase_v2', {
          p_provider: 'dodo',
          p_session_id: session.session_id,
          p_user_id: auth.user.id,
          p_user_email: auth.user.email,
          p_pack_id: pack.id,
          p_pack_name: pack.name,
          p_credits: pack.credits,
          p_amount_minor: pack.priceMinor,
          p_currency: 'USD',
          p_attempt_id: attemptId,
          p_product_id: productId,
          p_checkout_url: session.checkout_url,
        })
      ).error;

      if (recordError) {
        recordError = (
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
          })
        ).error;
      }

      if (recordError) {
        console.error('[billing] credit pack purchase record failed', {
          message: recordError.message,
        });
        sendError(
          res,
          502,
          'CHECKOUT_FAILED',
          'Checkout could not be started. Please try again.'
        );
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          checkoutUrl: session.checkout_url,
          sessionId: session.session_id,
          attemptId,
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

    // Apply before acknowledging. The old handler replied 200 first, which is
    // fatal on a serverless platform: the response ends the invocation and the
    // remaining async work can be frozen, so a paid event was never applied.
    // The apply path is idempotent, so a provider retry after a 5xx is safe.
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

    if (outcome === 'error') {
      // A non-2xx makes Dodo redeliver, which is exactly what a paid event
      // whose fulfillment failed needs. The event row stays open, so the
      // retry sweep applies it even if the redelivery never arrives.
      console.error('[billing] webhook application failed', { eventId });
      sendError(
        res,
        500,
        'WEBHOOK_APPLY_FAILED',
        'The event could not be applied yet. Retry the delivery.'
      );
      return;
    }

    if (outcome !== 'ignored') {
      console.log('[billing] webhook outcome', { eventId, outcome });
    }

    res.status(200).json({ received: true, outcome });
  });

  return router;
}