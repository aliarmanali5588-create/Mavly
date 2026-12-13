import type { NextFunction, Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedSupabaseUser } from '../supabaseAdmin.ts';
import {
  minimumPlanForFeature,
  type MavlyFeature,
  type MavlyLimitResource,
} from './catalog.ts';
import { loadUserEntitlements } from './entitlementsService.ts';
import type { EffectiveEntitlements } from './resolver.ts';

/**
 * Reusable server-side entitlement guards.
 *
 * Every guard loads the current records from the database. There is no shared
 * permission cache, so a cancelled or downgraded subscription cannot keep
 * working from stale state.
 */

export interface EntitledRequest extends Request {
  verifiedUser?: VerifiedSupabaseUser;
  supabaseAdmin?: SupabaseClient;
  mavlyEntitlements?: EffectiveEntitlements;
}

function sendGuardError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string,
  extra?: Record<string, unknown>
): void {
  res.status(status).json({
    errors: { errorCode, errorMessage, errorDetails: extra ?? null },
    data: null,
  });
}

async function resolveForRequest(
  req: EntitledRequest
): Promise<
  | { ok: true; entitlements: EffectiveEntitlements }
  | { ok: false; status: number; code: string; message: string }
> {
  if (req.mavlyEntitlements) {
    return { ok: true, entitlements: req.mavlyEntitlements };
  }
  const userId = req.verifiedUser?.id;
  const client = req.supabaseAdmin ?? null;
  if (!userId || !client) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication required.',
    };
  }
  const result = await loadUserEntitlements(client, userId);
  if (!result.ok) {
    return {
      ok: false,
      status: 503,
      code: result.code,
      message: result.message,
    };
  }
  req.mavlyEntitlements = result.entitlements;
  return { ok: true, entitlements: result.entitlements };
}

/** Requires an active verified subscription, regardless of plan. */
export function requireActiveSubscription() {
  return async (req: EntitledRequest, res: Response, next: NextFunction) => {
    try {
      const resolved = await resolveForRequest(req);
      if (!resolved.ok) {
        sendGuardError(res, resolved.status, resolved.code, resolved.message);
        return;
      }
      if (!resolved.entitlements.entitled) {
        sendGuardError(
          res,
          403,
          'SUBSCRIPTION_REQUIRED',
          'An active Mavly subscription is required for this action.',
          { reason: resolved.entitlements.denialReason }
        );
        return;
      }
      next();
    } catch (err) {
      console.error('[entitlements] guard failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendGuardError(
        res,
        503,
        'ENTITLEMENT_UNAVAILABLE',
        'Entitlements could not be verified. Please try again.'
      );
    }
  };
}

/** Requires one feature from the verified plan. */
export function requireEntitlement(feature: MavlyFeature) {
  return async (req: EntitledRequest, res: Response, next: NextFunction) => {
    try {
      const resolved = await resolveForRequest(req);
      if (!resolved.ok) {
        sendGuardError(res, resolved.status, resolved.code, resolved.message);
        return;
      }
      const ent = resolved.entitlements;
      if (ent.entitled && ent.entitlements.includes(feature)) {
        next();
        return;
      }
      sendGuardError(
        res,
        403,
        'FEATURE_NOT_IN_PLAN',
        `${minimumPlanForFeature(feature)} plan or higher is required for this feature.`,
        {
          feature,
          requiredPlan: minimumPlanForFeature(feature),
          currentPlan: ent.planName,
          reason: ent.denialReason ?? 'FEATURE_NOT_ENTITLED',
        }
      );
    } catch (err) {
      console.error('[entitlements] feature guard failed', {
        feature,
        error: err instanceof Error ? err.message : String(err),
      });
      sendGuardError(
        res,
        503,
        'ENTITLEMENT_UNAVAILABLE',
        'Entitlements could not be verified. Please try again.'
      );
    }
  };
}

/**
 * Checks a configured numeric limit after the caller has counted current
 * usage. An unconfigured limit is not enforced and is reported as such; the
 * server never invents a quota.
 */
export async function checkLimit(
  req: EntitledRequest,
  resource: MavlyLimitResource,
  currentUsage: number
): Promise<
  | { ok: true; limit: number | null }
  | { ok: false; code: string; message: string; limit: number }
> {
  const resolved = await resolveForRequest(req);
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.code,
      message: resolved.message,
      limit: 0,
    };
  }
  const limit = resolved.entitlements.limits[resource];
  if (limit === undefined) {
    return { ok: true, limit: null };
  }
  if (currentUsage >= limit) {
    return {
      ok: false,
      code: 'LIMIT_REACHED',
      message: `Your ${resolved.entitlements.planName} plan limit for ${resource.replace(/_/g, ' ')} has been reached.`,
      limit,
    };
  }
  return { ok: true, limit };
}

/** Concurrency counter used to enforce concurrent generation limits. */
export class ActiveOperationCounter {
  private active = new Map<string, number>();

  enter(userId: string): number {
    const next = (this.active.get(userId) ?? 0) + 1;
    this.active.set(userId, next);
    return next;
  }

  leave(userId: string): void {
    const next = (this.active.get(userId) ?? 1) - 1;
    if (next <= 0) this.active.delete(userId);
    else this.active.set(userId, next);
  }

  count(userId: string): number {
    return this.active.get(userId) ?? 0;
  }
}
