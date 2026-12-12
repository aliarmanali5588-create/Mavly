import { Router, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import {
  requireMavlyAdmin,
  sendAdminError,
  type AdminRequest,
} from '../adminAuth.ts';
import {
  ACTIVITY_ACTION_TYPES,
  ActivityLogNotFoundError,
  ActivityLogsForbiddenError,
  ActivityLogsUnavailableError,
  fetchActivityFilters,
  getActivityLog,
  listActivityLogs,
  type ActivityActionType,
} from '../activityLogs/activityLogsRepository.ts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_SEARCH_LENGTH = 200;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

function sendActivityFailure(
  res: Response,
  error: unknown,
  context: string
): void {
  if (error instanceof ActivityLogsForbiddenError) {
    sendAdminError(
      res,
      403,
      'ACTIVITY_LOGS_FORBIDDEN',
      'This account is not permitted to read administrative activity.'
    );
    return;
  }

  if (error instanceof ActivityLogNotFoundError) {
    sendAdminError(res, 404, 'ACTIVITY_LOG_NOT_FOUND', error.message);
    return;
  }

  if (error instanceof ActivityLogsUnavailableError) {
    console.error(`[activity-logs] ${context} unavailable`, {
      message: error.message,
    });
    sendAdminError(res, 503, 'ACTIVITY_LOGS_UNAVAILABLE', error.message);
    return;
  }

  console.error(`[activity-logs] ${context} failed`, {
    error: error instanceof Error ? error.message : String(error),
  });
  sendAdminError(
    res,
    500,
    'ACTIVITY_LOGS_FAILED',
    'The activity log request could not be completed.'
  );
}

function readSearch(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_SEARCH_LENGTH);
}

function readActionType(value: unknown): ActivityActionType | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === 'all') return null;
  return (
    ACTIVITY_ACTION_TYPES.find((candidate) => candidate === normalized) ?? null
  );
}

function readAdminId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') return null;
  return UUID_PATTERN.test(trimmed) ? trimmed : null;
}

function readTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function readInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.round(parsed), min), max);
}

/**
 * Read-only administrative audit API.
 *
 * Every route passes through the centralized single-admin check, and the
 * database functions independently re-check is_mavly_admin(). There is no
 * write, update or delete endpoint: the trail is append-only.
 */
export function createAdminActivityLogsRouter(config: ServerConfig): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  router.use(requireMavlyAdmin(config));

  const withClient = (
    req: AdminRequest,
    res: Response
  ): SupabaseClient | null => {
    const client = req.mavlyAdminSupabase;
    if (!client) {
      sendAdminError(
        res,
        503,
        'SUPABASE_UNCONFIGURED',
        'Admin activity log database access is not configured.'
      );
      return null;
    }
    return client;
  };

  router.get('/', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    const rawType =
      typeof req.query.actionType === 'string'
        ? req.query.actionType
        : req.query.action_type;
    const actionType = readActionType(rawType);
    if (
      typeof rawType === 'string' &&
      rawType.trim() &&
      rawType.trim().toLowerCase() !== 'all' &&
      !actionType
    ) {
      sendAdminError(
        res,
        400,
        'INVALID_ACTION_TYPE',
        'actionType must be authentication, user_management, payments, platform_controls or security.'
      );
      return;
    }

    const rawAdminId =
      typeof req.query.adminId === 'string'
        ? req.query.adminId
        : req.query.admin_id;
    const adminId = readAdminId(rawAdminId);
    if (
      typeof rawAdminId === 'string' &&
      rawAdminId.trim() &&
      rawAdminId.trim().toLowerCase() !== 'all' &&
      !adminId
    ) {
      sendAdminError(
        res,
        400,
        'INVALID_ADMIN_ID',
        'adminId must be a valid user id.'
      );
      return;
    }

    const from = readTimestamp(req.query.from);
    const to = readTimestamp(req.query.to);
    if (from && to && Date.parse(to) <= Date.parse(from)) {
      sendAdminError(
        res,
        400,
        'INVALID_DATE_RANGE',
        'The end of the date range must be after its start.'
      );
      return;
    }

    const sort =
      typeof req.query.sort === 'string' &&
      req.query.sort.trim().toLowerCase() === 'asc'
        ? 'asc'
        : 'desc';

    try {
      const result = await listActivityLogs(client, {
        search: readSearch(req.query.search ?? req.query.q),
        actionType,
        adminId,
        from,
        to,
        limit: readInteger(
          req.query.limit as unknown,
          DEFAULT_LIMIT,
          1,
          MAX_LIMIT
        ),
        offset: readInteger(
          req.query.offset as unknown,
          0,
          0,
          1_000_000
        ),
        sort,
      });
      res.json({ errors: null, data: result });
    } catch (err) {
      sendActivityFailure(res, err, 'list activity logs');
    }
  });

  router.get('/filters', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    try {
      const filters = await fetchActivityFilters(client);
      res.json({ errors: null, data: filters });
    } catch (err) {
      sendActivityFailure(res, err, 'activity log filters');
    }
  });

  router.get('/:id', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!UUID_PATTERN.test(id)) {
      sendAdminError(
        res,
        400,
        'INVALID_ACTIVITY_ID',
        'A valid activity id is required.'
      );
      return;
    }

    try {
      const entry = await getActivityLog(client, id);
      res.json({ errors: null, data: { entry } });
    } catch (err) {
      sendActivityFailure(res, err, 'load activity entry');
    }
  });

  return router;
}
