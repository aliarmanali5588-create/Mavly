import { Router, type NextFunction, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import {
  requireMavlyAdmin,
  sendAdminError,
  type AdminRequest,
} from '../adminAuth.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import {
  LIMIT_RESOURCES,
  MAVLY_FEATURES,
  PLAN_FEATURES,
  isLimitResource,
  isMavlyFeature,
} from '../entitlements/catalog.ts';
import { loadUserEntitlements } from '../entitlements/entitlementsService.ts';
import { reconcilePlanAllowance } from '../credits/planAllowance.ts';
import {
  assignmentPeriod,
  normalizeDurationDays,
  normalizePlanKey,
  readActiveAssignment,
  readAssignmentHistory,
  readPeriodPlanAllowance,
  readPlanLimits,
  validateCustomConfig,
} from '../entitlements/adminPlanAssignment.ts';
import {
  assignPlan,
  clearAssignment,
  describeAssignment,
} from '../entitlements/planAssignmentService.ts';
import type { MavlyFeature, MavlyLimitResource } from '../entitlements/catalog.ts';

/** Categories an administrator may correct. Never a plan change. */
const CREDIT_CORRECTION_CATEGORIES = [
  'subscription_allowance',
  'purchased_credit',
  'referral_reward',
  'manual_compensation',
] as const;

const ADMIN_MUTATION_WINDOW_MS = 60_000;
const ADMIN_MUTATION_MAX = 20;
const adminMutationHits = new Map<
  string,
  { count: number; resetAt: number }
>();

function rateLimitAdminMutation(
  req: AdminRequest,
  res: Response,
  next: NextFunction
): void {
  const adminId = req.mavlyAdmin?.id;
  if (!adminId) {
    sendAdminError(res, 401, 'UNAUTHORIZED', 'Admin identity required.');
    return;
  }

  const now = Date.now();
  const current = adminMutationHits.get(adminId);
  if (!current || current.resetAt <= now) {
    adminMutationHits.set(adminId, {
      count: 1,
      resetAt: now + ADMIN_MUTATION_WINDOW_MS,
    });
    next();
    return;
  }

  current.count += 1;
  if (current.count > ADMIN_MUTATION_MAX) {
    sendAdminError(
      res,
      429,
      'RATE_LIMITED',
      'Too many administrative changes. Please wait a minute.'
    );
    return;
  }
  next();
}

/**
 * Admin-only entitlement management.
 *
 * Every write requires an authorized administrator, validates its input, and
 * records an audit row with the previous and new value.
 */

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value
  );
}

function readInteger(value: unknown): number | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return Math.floor(numeric);
}

async function writeAudit(
  admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>['client']>,
  res: Response,
  input: {
    actorId: string;
    targetUserId: string | null;
    action: string;
    reason: string;
    previousValue: unknown;
    newValue: unknown;
  }
): Promise<boolean> {
  const { error } = await admin.from('entitlement_audit_log').insert({
    actor_id: input.actorId,
    target_user_id: input.targetUserId,
    action: input.action,
    reason: input.reason,
    previous_value: input.previousValue,
    new_value: input.newValue,
  });
  if (error) {
    console.error('[admin-entitlements] audit write failed', {
      message: error.message,
      code: error.code,
    });
    sendAdminError(
      res,
      500,
      'AUDIT_WRITE_FAILED',
      'The change could not be audited, so it was not confirmed.'
    );
    return false;
  }
  return true;
}

export function createAdminEntitlementsRouter(config: ServerConfig): Router {
  const router = Router();
  router.use(requireMavlyAdmin(config));

  router.get('/plans', async (_req, res) => {
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }
    const [{ data: limits, error }, { data: customs }] = await Promise.all([
      admin
        .from('plan_entitlement_limits')
        .select('plan_key, resource, limit_value'),
      admin
        .from('custom_entitlement_grants')
        .select('user_id, status, features, credit_allocation, limits, approved_at'),
    ]);
    if (error) {
      sendAdminError(
        res,
        500,
        'LIMITS_READ_FAILED',
        'Plan limits could not be read.'
      );
      return;
    }
    res.json({
      errors: null,
      data: {
        features: MAVLY_FEATURES,
        limitResources: LIMIT_RESOURCES,
        planFeatures: PLAN_FEATURES,
        limits: limits ?? [],
        customGrants: customs ?? [],
      },
    });
  });

  router.get('/users/:userId', async (req: AdminRequest, res) => {
    const userId = String(req.params.userId ?? '');
    if (!isUuid(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'Invalid user id.');
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }

    const [resolved, entitlementRes, customRes, auditRes, paymentsRes] =
      await Promise.all([
        loadUserEntitlements(admin, userId),
        admin
          .from('mavly_billing_entitlements')
          .select(
            'plan, status, billing_cycle, current_period_start, current_period_end, cancel_at_next_billing_date, provider_subscription_id'
          )
          .eq('mavly_user_id', userId)
          .maybeSingle(),
        admin
          .from('custom_entitlement_grants')
          .select('status, features, credit_allocation, limits, approved_at')
          .eq('user_id', userId)
          .maybeSingle(),
        admin
          .from('entitlement_audit_log')
          .select(
            'id, actor_id, action, reason, previous_value, new_value, created_at'
          )
          .eq('target_user_id', userId)
          .order('created_at', { ascending: false })
          .limit(50),
        admin
          .from('mavly_payments')
          .select(
            'id, provider_payment_id, plan, amount_minor, currency, status, paid_at, created_at'
          )
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(20),
      ]);

    if (!resolved.ok) {
      sendAdminError(res, 503, resolved.code, resolved.message);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        userId,
        entitlements: resolved.entitlements,
        entitlementRecord: entitlementRes.data ?? null,
        customGrant: customRes.data ?? null,
        audit: auditRes.data ?? [],
        payments: paymentsRes.data ?? [],
      },
    });
  });

  router.put('/plans/:planKey/limits', async (req: AdminRequest, res) => {
    const planKey = String(req.params.planKey ?? '').toLowerCase();
    if (!['free', 'starter', 'pro', 'agency'].includes(planKey)) {
      sendAdminError(
        res,
        400,
        'INVALID_PLAN',
        'Limits apply to Free, Starter, Pro or Agency. Custom limits are set per user.'
      );
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }
    const actorId = req.mavlyAdmin?.id;
    if (!actorId) {
      sendAdminError(res, 401, 'UNAUTHORIZED', 'Admin identity required.');
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const limits = (body.limits ?? {}) as Record<string, unknown>;
    const reason =
      typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3) {
      sendAdminError(
        res,
        400,
        'REASON_REQUIRED',
        'A reason of at least three characters is required.'
      );
      return;
    }

    const previous = await admin
      .from('plan_entitlement_limits')
      .select('resource, limit_value')
      .eq('plan_key', planKey);

    const applied: Array<{ resource: string; value: number | null }> = [];
    for (const [resource, raw] of Object.entries(limits)) {
      if (!isLimitResource(resource)) {
        sendAdminError(
          res,
          400,
          'INVALID_LIMIT_RESOURCE',
          `Unknown limit resource: ${resource}`
        );
        return;
      }
      if (
        (planKey === 'free' && resource !== 'monthly_usage_credits') ||
        (planKey !== 'free' && resource === 'monthly_usage_credits')
      ) {
        sendAdminError(
          res,
          400,
          'INVALID_LIMIT_RESOURCE',
          planKey === 'free'
            ? 'Free may configure only its monthly usage credit allowance.'
            : 'Paid plan monthly credit allowances are fixed by the official plan catalog.'
        );
        return;
      }
      if (raw === null || raw === undefined || raw === '') {
        const { error } = await admin
          .from('plan_entitlement_limits')
          .delete()
          .eq('plan_key', planKey)
          .eq('resource', resource);
        if (error) {
          sendAdminError(res, 500, 'LIMIT_WRITE_FAILED', 'Not saved.');
          return;
        }
        applied.push({ resource, value: null });
        continue;
      }
      const value = readInteger(raw);
      if (value === null) {
        sendAdminError(
          res,
          400,
          'INVALID_LIMIT_VALUE',
          `${resource} must be a non-negative whole number.`
        );
        return;
      }
      const { error } = await admin
        .from('plan_entitlement_limits')
        .upsert({
          plan_key: planKey,
          resource,
          limit_value: value,
          updated_by: actorId,
          updated_at: new Date().toISOString(),
        });
      if (error) {
        sendAdminError(res, 500, 'LIMIT_WRITE_FAILED', 'Not saved.');
        return;
      }
      applied.push({ resource, value });
    }

    const audited = await writeAudit(admin, res, {
      actorId,
      targetUserId: null,
      action: 'plan_limits_updated',
      reason,
      previousValue: { planKey, limits: previous.data ?? [] },
      newValue: { planKey, limits: applied },
    });
    if (!audited) return;

    res.json({ errors: null, data: { planKey, limits: applied } });
  });

  router.put('/users/:userId/custom', rateLimitAdminMutation, async (req: AdminRequest, res) => {
    const userId = String(req.params.userId ?? '');
    if (!isUuid(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'Invalid user id.');
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }
    const actorId = req.mavlyAdmin?.id;
    if (!actorId) {
      sendAdminError(res, 401, 'UNAUTHORIZED', 'Admin identity required.');
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason =
      typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3) {
      sendAdminError(
        res,
        400,
        'REASON_REQUIRED',
        'A reason of at least three characters is required.'
      );
      return;
    }
    const status = body.status === 'revoked' ? 'revoked' : 'active';
    const rawFeatures = Array.isArray(body.features) ? body.features : [];
    const features: string[] = [];
    for (const value of rawFeatures) {
      if (!isMavlyFeature(value)) {
        sendAdminError(
          res,
          400,
          'INVALID_FEATURE',
          `Unknown feature: ${String(value)}`
        );
        return;
      }
      if (!features.includes(value)) features.push(value);
    }

    const creditAllocation =
      body.creditAllocation === null || body.creditAllocation === undefined
        ? null
        : readInteger(body.creditAllocation);
    if (body.creditAllocation !== null && body.creditAllocation !== undefined) {
      if (creditAllocation === null) {
        sendAdminError(
          res,
          400,
          'INVALID_CREDIT_ALLOCATION',
          'Credit allocation must be a non-negative whole number.'
        );
        return;
      }
    }

    const rawLimits = (body.limits ?? {}) as Record<string, unknown>;
    const limits: Record<string, number> = {};
    for (const [resource, raw] of Object.entries(rawLimits)) {
      if (!isLimitResource(resource)) {
        sendAdminError(
          res,
          400,
          'INVALID_LIMIT_RESOURCE',
          `Unknown limit resource: ${resource}`
        );
        return;
      }
      const value = readInteger(raw);
      if (value === null) {
        sendAdminError(
          res,
          400,
          'INVALID_LIMIT_VALUE',
          `${resource} must be a non-negative whole number.`
        );
        return;
      }
      limits[resource] = value;
    }

    const previous = await admin
      .from('custom_entitlement_grants')
      .select('status, features, credit_allocation, limits')
      .eq('user_id', userId)
      .maybeSingle();

    const { error } = await admin.from('custom_entitlement_grants').upsert({
      user_id: userId,
      status,
      features,
      credit_allocation: creditAllocation,
      limits,
      approved_by: actorId,
      approved_at: new Date().toISOString(),
    });
    if (error) {
      sendAdminError(
        res,
        500,
        'CUSTOM_GRANT_WRITE_FAILED',
        'The custom entitlement was not saved.'
      );
      return;
    }

    const audited = await writeAudit(admin, res, {
      actorId,
      targetUserId: userId,
      action: status === 'active' ? 'custom_entitlement_set' : 'custom_entitlement_revoked',
      reason,
      previousValue: previous.data ?? null,
      newValue: { status, features, creditAllocation, limits },
    });
    if (!audited) return;

    res.json({
      errors: null,
      data: { userId, status, features, creditAllocation, limits },
    });
  });

  /**
   * Read one user's administrator plan assignment and its history.
   */
  router.get('/users/:userId/plan-assignment', async (req: AdminRequest, res) => {
    const userId = String(req.params.userId ?? '');
    if (!isUuid(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'Invalid user id.');
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }

    try {
      const now = new Date();
      const period = assignmentPeriod(now);
      const [resolved, assignment, history, planLimits, periodState] =
        await Promise.all([
        loadUserEntitlements(admin, userId),
        readActiveAssignment(admin, userId, now),
        readAssignmentHistory(admin, userId),
        readPlanLimits(admin),
        readPeriodPlanAllowance(admin, { userId, period: period.key }),
      ]);
      if (!resolved.ok) {
        sendAdminError(res, 503, resolved.code, resolved.message);
        return;
      }

      const allowanceState = reconcilePlanAllowance({
        newPlanAllowance: resolved.entitlements.planMonthlyCredits,
        consumedInPeriod: periodState?.consumed ?? '0',
        currentPlanAllowance: periodState?.granted ?? '0',
      });
      if (!allowanceState.ok) {
        sendAdminError(res, 500, allowanceState.code, allowanceState.message);
        return;
      }

      const assignmentView = assignment
        ? describeAssignment(
            assignment,
            resolved.entitlements.planMonthlyCredits,
            planLimits,
            userId
          )
        : null;

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          userId,
          effectivePlan: resolved.entitlements.planKey,
          effectivePlanName: resolved.entitlements.planName,
          planSource: resolved.entitlements.planSource,
          paidSubscriptionActive: resolved.entitlements.paidSubscriptionActive,
          effectiveFeatures: resolved.entitlements.entitlements,
          effectiveLimits: resolved.entitlements.limits,
          planMonthlyCredits: resolved.entitlements.planMonthlyCredits,
          configuredFreeAllowance:
            planLimits.find(
              (row) =>
                row.plan_key === 'free' &&
                row.resource === 'monthly_usage_credits'
            )?.limit_value ?? null,
          credits: {
            period: period.key,
            granted: periodState?.granted ?? '0',
            consumed: periodState?.consumed ?? '0',
            remaining: allowanceState.targetAllowance,
          },
          assignment: assignmentView,
          history,
        },
      });
    } catch (err) {
      console.error('[admin-entitlements] plan assignment read failed', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'PLAN_ASSIGNMENT_READ_FAILED',
        'The plan assignment could not be read.'
      );
    }
  });

  /**
   * Assign a plan. This is an administrative override, never a payment: no
   * Dodo subscription, payment id or paid status is written.
   */
  router.post('/users/:userId/plan-assignment', rateLimitAdminMutation, async (req: AdminRequest, res) => {
    const userId = String(req.params.userId ?? '');
    if (!isUuid(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'Invalid user id.');
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }
    const actorId = req.mavlyAdmin?.id;
    if (!actorId) {
      sendAdminError(res, 401, 'UNAUTHORIZED', 'Admin identity required.');
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3) {
      sendAdminError(
        res,
        400,
        'REASON_REQUIRED',
        'A reason of at least three characters is required.'
      );
      return;
    }

    const planKey = normalizePlanKey(body.planKey);
    if (!planKey) {
      sendAdminError(
        res,
        400,
        'INVALID_PLAN',
        'Plan must be free, starter, pro, agency or custom.'
      );
      return;
    }

    const durationDays = normalizeDurationDays(body.durationDays);
    if (durationDays === undefined) {
      sendAdminError(
        res,
        400,
        'INVALID_DURATION',
        'Duration must be 7, 30 or 90 days, or null for a permanent grant.'
      );
      return;
    }

    const idempotencyKey =
      typeof body.idempotencyKey === 'string'
        ? body.idempotencyKey.trim()
        : '';
    if (!idempotencyKey || idempotencyKey.length > 200) {
      sendAdminError(
        res,
        400,
        'INVALID_IDEMPOTENCY_KEY',
        'A unique idempotency key of 200 characters or fewer is required.'
      );
      return;
    }

    let custom: { features: MavlyFeature[]; creditAllocation: string | null; limits: Partial<Record<MavlyLimitResource, number>> } | null = null;
    if (planKey === 'custom') {
      const raw = (body.custom ?? {}) as Record<string, unknown>;
      const validated = validateCustomConfig({
        features: raw.features,
        creditAllocation: raw.creditAllocation,
        limits: raw.limits,
      });
      if (!validated.ok) {
        sendAdminError(res, 400, validated.code, validated.message);
        return;
      }
      custom = {
        features: validated.features,
        creditAllocation: validated.creditAllocation,
        limits: validated.limits,
      };
    }

    const result = await assignPlan(admin, {
      userId,
      actorId,
      planKey,
      durationDays,
      reason,
      idempotencyKey,
      custom,
    });
    if (!result.ok) {
      console.error('[admin-entitlements] plan assignment failed', {
        userId,
        code: result.code,
      });
      sendAdminError(res, result.status, result.code, result.message);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        userId,
        assignment: result.assignment,
        credits: result.credits,
        planSource: 'admin_grant' as const,
        paidSubscriptionModified: false,
      },
    });
  });

  /**
   * Clear an assignment. The history row is kept; the user falls back to the
   * plan their verified billing actually supports.
   */
  router.delete('/users/:userId/plan-assignment', rateLimitAdminMutation, async (req: AdminRequest, res) => {
    const userId = String(req.params.userId ?? '');
    if (!isUuid(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'Invalid user id.');
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }
    const actorId = req.mavlyAdmin?.id;
    if (!actorId) {
      sendAdminError(res, 401, 'UNAUTHORIZED', 'Admin identity required.');
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3) {
      sendAdminError(
        res,
        400,
        'REASON_REQUIRED',
        'A reason of at least three characters is required.'
      );
      return;
    }

    try {
      const cleared = await clearAssignment(admin, { userId, actorId, reason });
      if (!cleared.ok) {
        sendAdminError(res, cleared.status, cleared.code, cleared.message);
        return;
      }
      const resolved = await loadUserEntitlements(admin, userId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          userId,
          cleared: cleared.cleared,
          effectivePlan: resolved.ok ? resolved.entitlements.planKey : 'none',
          planSource: resolved.ok ? resolved.entitlements.planSource : 'default_free',
        },
      });
    } catch (err) {
      console.error('[admin-entitlements] plan assignment clear failed', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'PLAN_ASSIGNMENT_CLEAR_FAILED',
        'The assignment could not be cleared.'
      );
    }
  });

  /** Immutable assignment history for one user. */
  router.get('/users/:userId/plan-history', async (req: AdminRequest, res) => {
    const userId = String(req.params.userId ?? '');
    if (!isUuid(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'Invalid user id.');
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }
    try {
      const history = await readAssignmentHistory(admin, userId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ errors: null, data: { userId, history } });
    } catch (err) {
      console.error('[admin-entitlements] plan history read failed', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'PLAN_HISTORY_READ_FAILED',
        'The assignment history could not be read.'
      );
    }
  });

  /**
   * Compensating credit correction. Separate from a plan change: this never
   * alters the plan and always writes an immutable ledger row.
   */
  router.post('/users/:userId/credit-adjustments', rateLimitAdminMutation, async (req: AdminRequest, res) => {
    const userId = String(req.params.userId ?? '');
    if (!isUuid(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'Invalid user id.');
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }
    const actorId = req.mavlyAdmin?.id;
    if (!actorId) {
      sendAdminError(res, 401, 'UNAUTHORIZED', 'Admin identity required.');
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3) {
      sendAdminError(
        res,
        400,
        'REASON_REQUIRED',
        'A reason of at least three characters is required.'
      );
      return;
    }
    const amount = readInteger(body.amount);
    if (amount === null || amount <= 0) {
      sendAdminError(
        res,
        400,
        'INVALID_CREDIT_AMOUNT',
        'The credit amount must be a positive whole number.'
      );
      return;
    }
    const categoryRaw =
      typeof body.category === 'string' ? body.category.trim().toLowerCase() : '';
    if (
      !(CREDIT_CORRECTION_CATEGORIES as readonly string[]).includes(categoryRaw)
    ) {
      sendAdminError(
        res,
        400,
        'INVALID_CREDIT_CATEGORY',
        `Category must be one of: ${CREDIT_CORRECTION_CATEGORIES.join(', ')}.`
      );
      return;
    }
    const reference =
      typeof body.reference === 'string' && body.reference.trim()
        ? body.reference.trim()
        : null;
    if (reference && reference.length > 200) {
      sendAdminError(
        res,
        400,
        'INVALID_REFERENCE',
        'The payment or event reference must be 200 characters or fewer.'
      );
      return;
    }
    const idempotencyKey =
      typeof body.idempotencyKey === 'string'
        ? body.idempotencyKey.trim()
        : '';
    if (!idempotencyKey || idempotencyKey.length > 200) {
      sendAdminError(
        res,
        400,
        'INVALID_IDEMPOTENCY_KEY',
        'A unique idempotency key of 200 characters or fewer is required.'
      );
      return;
    }

    const source =
      categoryRaw === 'subscription_allowance' ? 'subscription' : 'purchased';
    let adjustment: unknown = null;
    let adjustmentError: { code?: string; message?: string } | null = null;
    try {
      const result = await admin.rpc('admin_credit_adjustment_atomic', {
        p_user_id: userId,
        p_actor_id: actorId,
        p_amount: amount,
        p_source: source,
        p_category: categoryRaw,
        p_reason: reason,
        p_reference: reference,
        p_idempotency_key: idempotencyKey,
      });
      adjustment = result.data;
      adjustmentError = result.error;
    } catch (error) {
      console.error('[admin-entitlements] credit adjustment RPC unavailable', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (adjustmentError || !adjustment) {
      console.error('[admin-entitlements] credit adjustment failed', {
        userId,
        code: adjustmentError?.code ?? null,
      });
      sendAdminError(
        res,
        502,
        'CREDIT_ADJUSTMENT_FAILED',
        'The credit correction could not be applied.'
      );
      return;
    }
    const adjustmentResult = adjustment as {
      ok?: boolean;
      code?: string;
      applied?: number | string;
    };
    if (!adjustmentResult.ok) {
      const conflict = adjustmentResult.code === 'IDEMPOTENCY_KEY_CONFLICT';
      sendAdminError(
        res,
        conflict ? 409 : 502,
        adjustmentResult.code ?? 'CREDIT_ADJUSTMENT_FAILED',
        conflict
          ? 'That idempotency key was already used for a different correction.'
          : 'The credit correction could not be applied.'
      );
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        userId,
        amount,
        category: categoryRaw,
        applied: String(adjustmentResult.applied ?? 0),
        planModified: false,
      },
    });
  });

  /**
   * Assign a plan as an administrator.
   *
   * This replaces the earlier payment-only behaviour. An administrator may now
   * grant Free, Starter, Pro, Agency or a configured Custom plan without a Dodo
   * payment. It writes only `admin_plan_assignments`, its history row and the
   * plan-period ledger entry; `mavly_billing_entitlements` is never touched, so
   * a real subscription keeps its own record and the user's paid status is
   * never faked.
   */
  router.put('/users/:userId/plan', rateLimitAdminMutation, async (req: AdminRequest, res) => {
    const userId = String(req.params.userId ?? '');
    if (!isUuid(userId)) {
      sendAdminError(res, 400, 'INVALID_USER_ID', 'Invalid user id.');
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendAdminError(res, 503, 'ENTITLEMENT_UNAVAILABLE', 'Not configured.');
      return;
    }
    const actorId = req.mavlyAdmin?.id;
    if (!actorId) {
      sendAdminError(res, 401, 'UNAUTHORIZED', 'Admin identity required.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3) {
      sendAdminError(
        res,
        400,
        'REASON_REQUIRED',
        'A reason of at least three characters is required.'
      );
      return;
    }
    const planKey = normalizePlanKey(body.planKey);
    if (!planKey) {
      sendAdminError(
        res,
        400,
        'INVALID_PLAN',
        'Plan must be free, starter, pro, agency or custom.'
      );
      return;
    }
    const durationDays = normalizeDurationDays(body.durationDays);
    if (durationDays === undefined) {
      sendAdminError(
        res,
        400,
        'INVALID_DURATION',
        'Duration must be 7, 30 or 90 days, or null for a permanent grant.'
      );
      return;
    }

    let custom: { features: MavlyFeature[]; creditAllocation: string | null; limits: Partial<Record<MavlyLimitResource, number>> } | null = null;
    if (planKey === 'custom') {
      const raw = (body.custom ?? {}) as Record<string, unknown>;
      const validated = validateCustomConfig({
        features: raw.features,
        creditAllocation: raw.creditAllocation,
        limits: raw.limits,
      });
      if (!validated.ok) {
        sendAdminError(res, 400, validated.code, validated.message);
        return;
      }
      custom = {
        features: validated.features,
        creditAllocation: validated.creditAllocation,
        limits: validated.limits,
      };
    }

    const idempotencyKey =
      typeof body.idempotencyKey === 'string'
        ? body.idempotencyKey.trim()
        : '';
    if (!idempotencyKey || idempotencyKey.length > 200) {
      sendAdminError(
        res,
        400,
        'INVALID_IDEMPOTENCY_KEY',
        'A unique idempotency key of 200 characters or fewer is required.'
      );
      return;
    }

    const result = await assignPlan(admin, {
      userId,
      actorId,
      planKey,
      durationDays,
      reason,
      idempotencyKey,
      custom,
    });
    if (!result.ok) {
      console.error('[admin-entitlements] plan assignment failed', {
        userId,
        code: result.code,
      });
      sendAdminError(res, result.status, result.code, result.message);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        userId,
        planKey,
        assignment: result.assignment,
        credits: result.credits,
        planSource: 'admin_grant' as const,
        paidSubscriptionModified: false,
      },
    });
  });

  return router;
}
