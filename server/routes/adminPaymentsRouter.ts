import { Router, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import {
  requireMavlyAdmin,
  sendAdminError,
  type AdminRequest,
} from '../adminAuth.ts';
import {
  AdminPaymentsForbiddenError,
  AdminPaymentsUnavailableError,
  fetchAdminPaymentDetail,
  fetchAdminPaymentFilterOptions,
  fetchAdminPaymentLedger,
  fetchAdminPaymentsSummary,
  parseAdminPaymentQuery,
} from '../payments/paymentsRepository.ts';

const PAYMENT_ID_PATTERN = /^[A-Za-z0-9_\-:.]{4,200}$/;

function sendPaymentFailure(
  res: Response,
  error: unknown,
  context: string
): void {
  if (error instanceof AdminPaymentsForbiddenError) {
    sendAdminError(
      res,
      403,
      'ADMIN_PAYMENTS_FORBIDDEN',
      'The database rejected admin payment access.'
    );
    return;
  }

  if (error instanceof AdminPaymentsUnavailableError) {
    console.error(`[admin-payments] ${context} unavailable`, {
      message: error.message,
    });
    sendAdminError(res, 503, 'PAYMENTS_UNAVAILABLE', error.message);
    return;
  }

  console.error(`[admin-payments] ${context} failed`, {
    error: error instanceof Error ? error.message : String(error),
  });
  sendAdminError(
    res,
    500,
    'ADMIN_PAYMENTS_FAILED',
    'Payment records could not be loaded.'
  );
}

/**
 * Admin Payments API (read-only).
 *
 * Every route is mounted behind the same single-admin verification used by the
 * rest of /api/admin. No route creates, captures, refunds or reconciles a
 * payment, and no provider credentials are read here: Dodo Payments is the
 * planned provider and is not integrated yet.
 */
export function createAdminPaymentsRouter(config: ServerConfig): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  router.use(requireMavlyAdmin(config));

  router.get('/', async (req: AdminRequest, res) => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin payment database access is not configured.'
      );
      return;
    }

    const parsed = parseAdminPaymentQuery(
      req.query as Record<string, unknown>
    );
    if (!parsed.ok) {
      sendAdminError(res, 400, 'INVALID_PAYMENT_FILTER', parsed.message);
      return;
    }

    try {
      const ledger = await fetchAdminPaymentLedger(client, parsed.filters);
      res.json({ errors: null, data: ledger });
    } catch (error) {
      sendPaymentFailure(res, error, 'list payments');
    }
  });

  router.get('/summary', async (req: AdminRequest, res) => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin payment database access is not configured.'
      );
      return;
    }

    try {
      const summary = await fetchAdminPaymentsSummary(client);
      res.json({ errors: null, data: summary });
    } catch (error) {
      sendPaymentFailure(res, error, 'payment summary');
    }
  });

  router.get('/filters', async (req: AdminRequest, res) => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin payment database access is not configured.'
      );
      return;
    }

    try {
      const options = await fetchAdminPaymentFilterOptions(client);
      res.json({ errors: null, data: options });
    } catch (error) {
      sendPaymentFailure(res, error, 'payment filters');
    }
  });

  router.get('/:paymentId', async (req: AdminRequest, res) => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin payment database access is not configured.'
      );
      return;
    }

    const paymentId =
      typeof req.params.paymentId === 'string'
        ? req.params.paymentId.trim()
        : '';
    if (!PAYMENT_ID_PATTERN.test(paymentId)) {
      sendAdminError(
        res,
        400,
        'INVALID_PAYMENT_ID',
        'A valid payment id or provider reference is required.'
      );
      return;
    }

    try {
      const detail = await fetchAdminPaymentDetail(client, paymentId);
      if (!detail) {
        sendAdminError(
          res,
          404,
          'PAYMENT_NOT_FOUND',
          'That payment record was not found.'
        );
        return;
      }
      res.json({ errors: null, data: detail });
    } catch (error) {
      sendPaymentFailure(res, error, 'payment detail');
    }
  });

  return router;
}
