import { Router, type Response } from 'express';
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
    if (!['starter', 'pro', 'agency'].includes(planKey)) {
      sendAdminError(
        res,
        400,
        'INVALID_PLAN',
        'Limits apply to starter, pro or agency. Custom limits are set per user.'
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
    if (!reason) {
      sendAdminError(res, 400, 'REASON_REQUIRED', 'A reason is required.');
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

  router.put('/users/:userId/custom', async (req: AdminRequest, res) => {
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
    if (!reason) {
      sendAdminError(res, 400, 'REASON_REQUIRED', 'A reason is required.');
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

  router.put('/users/:userId/plan', async (req: AdminRequest, res) => {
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
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason =
      typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!actorId) {
      sendAdminError(res, 401, 'UNAUTHORIZED', 'Admin identity required.');
      return;
    }
    if (!reason) {
      sendAdminError(res, 400, 'REASON_REQUIRED', 'A reason is required.');
      return;
    }
    // Paid plans are activated only by verified Dodo payments. Administrators
    // may assign the offline Custom contract, which still needs an active
    // custom grant.
    if (body.planKey !== 'custom') {
      sendAdminError(
        res,
        400,
        'PLAN_PAYMENT_REQUIRED',
        'Starter, Pro and Agency are activated only by a verified payment.'
      );
      return;
    }
    const periodStart =
      typeof body.periodStart === 'string' ? body.periodStart : '';
    const periodEnd =
      typeof body.periodEnd === 'string' ? body.periodEnd : '';
    const start = new Date(periodStart);
    const end = new Date(periodEnd);
    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end.getTime() <= start.getTime()
    ) {
      sendAdminError(
        res,
        400,
        'INVALID_PERIOD',
        'A valid period start and a later period end are required.'
      );
      return;
    }

    const grant = await admin
      .from('custom_entitlement_grants')
      .select('status')
      .eq('user_id', userId)
      .maybeSingle();
    if (grant.error || grant.data?.status !== 'active') {
      sendAdminError(
        res,
        400,
        'CUSTOM_GRANT_REQUIRED',
        'Configure and activate the custom entitlement before assigning the plan.'
      );
      return;
    }

    const previous = await admin
      .from('mavly_billing_entitlements')
      .select('plan, status, current_period_start, current_period_end')
      .eq('mavly_user_id', userId)
      .maybeSingle();

    const { error } = await admin.from('mavly_billing_entitlements').upsert({
      mavly_user_id: userId,
      plan: 'Custom',
      status: 'active',
      billing_cycle: 'monthly',
      current_period_start: start.toISOString(),
      current_period_end: end.toISOString(),
      cancel_at_next_billing_date: false,
    });
    if (error) {
      sendAdminError(
        res,
        500,
        'PLAN_ASSIGN_FAILED',
        'The custom plan was not assigned.'
      );
      return;
    }

    const audited = await writeAudit(admin, res, {
      actorId,
      targetUserId: userId,
      action: 'custom_plan_assigned',
      reason,
      previousValue: previous.data ?? null,
      newValue: {
        plan: 'Custom',
        periodStart: start.toISOString(),
        periodEnd: end.toISOString(),
      },
    });
    if (!audited) return;

    res.json({
      errors: null,
      data: {
        userId,
        planKey: 'custom',
        periodStart: start.toISOString(),
        periodEnd: end.toISOString(),
      },
    });
  });

  return router;
}
