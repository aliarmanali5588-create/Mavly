import type { ServerConfig } from '../config.ts';
import type { CreditEngine } from './creditEngine.ts';
import { resolveFixedActionPrice } from './totalumMetering.ts';
import { toLedgerString } from './creditMath.ts';

/**
 * Fixed-price action billing helpers.
 *
 * Flow: read the current price from Totalum /credit-costs, reserve it, run the
 * action, then settle the authoritative `creditsCharged` from the response.
 * If Totalum does not return an authoritative charge, the reservation is
 * released and the usage is stored as pending for reconciliation. A timeout or
 * ambiguous response never triggers a blind charge or a blind retry.
 */

export interface FixedActionContext {
  userId: string;
  projectId: string;
  totalumProjectId: string;
  actionKey: string;
  /** Alternate credit-cost keys to try, e.g. ['publish','deploy','deployment']. */
  priceKeys: string[];
  operationId: string;
}

export interface FixedActionReservation {
  reserved: boolean;
  reservationKey: string | null;
  price: string | null;
}

export type FixedActionBeginResult =
  | { ok: true; reservation: FixedActionReservation }
  | { ok: false; status: number; code: string; message: string };

export async function beginFixedAction(
  config: ServerConfig,
  engine: CreditEngine,
  context: FixedActionContext
): Promise<FixedActionBeginResult> {
  if (!engine.active) {
    // An enabled but misconfigured engine must not spend silently. A disabled
    // engine keeps today's behavior.
    if (engine.settings.enabled) {
      return {
        ok: false,
        status: 503,
        code: 'CREDIT_ENGINE_CONFIG_ERROR',
        message:
          engine.configError ??
          'The credit engine is not configured correctly. No credits were reserved.',
      };
    }
    return {
      ok: true,
      reservation: { reserved: false, reservationKey: null, price: null },
    };
  }

  const price = await resolveFixedActionPrice(config, context.priceKeys);
  if (!price.credits) {
    // No authoritative price: run first, settle only if Totalum reports a
    // charge. Nothing is reserved, so nothing can be over-held.
    return {
      ok: true,
      reservation: { reserved: false, reservationKey: null, price: null },
    };
  }

  const reserved = await engine.reserveFixedAction({
    userId: context.userId,
    projectId: context.projectId,
    totalumProjectId: context.totalumProjectId,
    actionKey: context.actionKey,
    operationId: context.operationId,
    amount: price.credits,
  });

  if (!reserved.ok) {
    return {
      ok: false,
      status: 402,
      code: reserved.code,
      message: reserved.message,
    };
  }

  return {
    ok: true,
    reservation: {
      reserved: true,
      reservationKey: reserved.reservationKey,
      price: price.credits,
    },
  };
}

function readChargeFromResponse(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  for (const key of [
    'creditsCharged',
    'creditsSpent',
    'creditCost',
    'credits',
  ]) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      return toLedgerString(value);
    }
    if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) {
      return toLedgerString(value.trim());
    }
  }
  return null;
}

/** Settles a successful fixed action. Returns the charge when known. */
export async function completeFixedAction(
  engine: CreditEngine,
  context: FixedActionContext,
  reservation: FixedActionReservation,
  responseData: unknown,
  description: string
): Promise<{ charged: string | null; pending: boolean }> {
  if (!engine.active) return { charged: null, pending: false };

  const charge = readChargeFromResponse(responseData);
  if (!charge) {
    if (reservation.reservationKey) {
      await engine.releaseReservation(
        context.userId,
        reservation.reservationKey,
        `${context.actionKey} returned no authoritative charge`
      );
    }
    await engine.recordPendingUsage({
      userId: context.userId,
      projectId: context.projectId,
      totalumProjectId: context.totalumProjectId,
      operationId: context.operationId,
      eventType: 'fixed_action',
      idempotencyKey: `fixed:${context.actionKey}:${context.totalumProjectId}:${context.operationId}`,
      sourceEndpoint: `actions/${context.actionKey}`,
      sourcePayload: { actionKey: context.actionKey },
    });
    return { charged: null, pending: true };
  }

  const settled = await engine.settleFixedAction({
    userId: context.userId,
    projectId: context.projectId,
    totalumProjectId: context.totalumProjectId,
    operationId: context.operationId,
    actionKey: context.actionKey,
    reservationKey: reservation.reservationKey,
    totalumCredits: charge,
    description,
  });

  if (!settled.ok) {
    console.error('[credits] fixed action settlement failed:', {
      actionKey: context.actionKey,
      code: settled.code,
      message: settled.message,
    });
    return { charged: null, pending: true };
  }

  return {
    charged: settled.pending ? null : settled.charged,
    pending: settled.pending,
  };
}

/**
 * Handles a failed action. A clear pre-execution rejection (4xx) definitely did
 * not charge, so its reservation is released. A timeout or 5xx is ambiguous and
 * stays pending for reconciliation.
 */
export async function abortFixedAction(
  engine: CreditEngine,
  context: FixedActionContext,
  reservation: FixedActionReservation,
  outcome: { status: number }
): Promise<void> {
  if (!engine.active || !reservation.reservationKey) return;

  if (outcome.status >= 400 && outcome.status < 500) {
    await engine.releaseReservation(
      context.userId,
      reservation.reservationKey,
      `${context.actionKey} failed before execution`
    );
    return;
  }

  await engine.recordPendingUsage({
    userId: context.userId,
    projectId: context.projectId,
    totalumProjectId: context.totalumProjectId,
    operationId: context.operationId,
    eventType: 'fixed_action',
    idempotencyKey: `fixed:${context.actionKey}:${context.totalumProjectId}:${context.operationId}`,
    sourceEndpoint: `actions/${context.actionKey}`,
    sourcePayload: {
      actionKey: context.actionKey,
      ambiguousStatus: outcome.status,
      reservationKey: reservation.reservationKey,
    },
  });
}
