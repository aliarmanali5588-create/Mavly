import { Router, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import {
  requireMavlyAdmin,
  sendAdminError,
  type AdminRequest,
} from '../adminAuth.ts';
import {
  getSupabaseAuthClient,
  getSupabaseUserClient,
  verifySupabaseRequestUser,
} from '../supabaseAdmin.ts';
import {
  ANNOUNCEMENT_SURFACES,
  AnnouncementConflictError,
  AnnouncementInvalidError,
  AnnouncementNotFoundError,
  AnnouncementsForbiddenError,
  AnnouncementsUnavailableError,
  createPlatformAnnouncement,
  deactivatePlatformAnnouncement,
  deletePlatformAnnouncement,
  dismissPlatformAnnouncement,
  fetchActivePlatformAnnouncement,
  getPlatformAnnouncement,
  isAnnouncementId,
  listPlatformAnnouncements,
  parseAnnouncementInput,
  publishPlatformAnnouncement,
  updatePlatformAnnouncement,
  type AnnouncementSurface,
} from '../announcements/announcementsRepository.ts';

function sendAnnouncementFailure(
  res: Response,
  error: unknown,
  context: string
): void {
  if (error instanceof AnnouncementsForbiddenError) {
    sendAdminError(
      res,
      403,
      'ANNOUNCEMENTS_FORBIDDEN',
      'This account is not permitted to change platform announcements.'
    );
    return;
  }

  if (error instanceof AnnouncementNotFoundError) {
    sendAdminError(res, 404, 'ANNOUNCEMENT_NOT_FOUND', error.message);
    return;
  }

  if (error instanceof AnnouncementInvalidError) {
    sendAdminError(res, 400, 'INVALID_ANNOUNCEMENT', error.message);
    return;
  }

  if (error instanceof AnnouncementConflictError) {
    sendAdminError(res, 409, 'ANNOUNCEMENT_CONFLICT', error.message);
    return;
  }

  if (error instanceof AnnouncementsUnavailableError) {
    console.error(`[announcements] ${context} unavailable`, {
      message: error.message,
    });
    sendAdminError(res, 503, 'ANNOUNCEMENTS_UNAVAILABLE', error.message);
    return;
  }

  console.error(`[announcements] ${context} failed`, {
    error: error instanceof Error ? error.message : String(error),
  });
  sendAdminError(
    res,
    500,
    'ANNOUNCEMENTS_FAILED',
    'The announcement request could not be completed.'
  );
}

function readSurface(value: unknown): AnnouncementSurface | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  const match = ANNOUNCEMENT_SURFACES.find(
    (surface) => surface === normalized
  );
  return match ?? null;
}

function readAnnouncementId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return isAnnouncementId(trimmed) ? trimmed : null;
}

/**
 * Reads an announcement for an end-user surface.
 *
 * A valid bearer token scopes the read to that user so per-user dismissals are
 * honoured. A missing or invalid token falls back to the anonymous view rather
 * than failing: this content is public and read-only.
 */
async function resolveAnnouncementReader(
  req: AdminRequest,
  config: ServerConfig
): Promise<{ client: SupabaseClient | null; userId: string | null }> {
  const authClient = getSupabaseAuthClient(config);
  if (!authClient) return { client: null, userId: null };

  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim();
    if (token) {
      const { data, error } = await authClient.auth.getUser(token);
      if (!error && data.user) {
        const userClient = getSupabaseUserClient(config, token);
        if (userClient) {
          return { client: userClient, userId: data.user.id };
        }
      }
    }
  }

  return { client: authClient, userId: null };
}

/**
 * Public, read-only announcement surface API plus the per-user dismissal
 * action. Nothing here can publish, edit, deactivate or delete an announcement.
 */
export function createPlatformAnnouncementsRouter(
  config: ServerConfig
): Router {
  const router = Router();

  router.get('/active', async (req, res) => {
    const surface = readSurface(req.query.placement);
    if (!surface) {
      sendAdminError(
        res,
        400,
        'INVALID_PLACEMENT',
        'placement must be homepage, dashboard or workspace.'
      );
      return;
    }

    try {
      const reader = await resolveAnnouncementReader(req as AdminRequest, config);
      if (!reader.client) {
        sendAdminError(
          res,
          503,
          'ANNOUNCEMENTS_UNAVAILABLE',
          'Announcement access is not configured.'
        );
        return;
      }

      const announcement = await fetchActivePlatformAnnouncement(
        reader.client,
        surface
      );

      res.setHeader('Cache-Control', 'no-store');
      res.json({ errors: null, data: { announcement } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'active announcement');
    }
  });

  router.post('/:id/dismiss', async (req, res) => {
    const announcementId = readAnnouncementId(req.params.id);
    if (!announcementId) {
      sendAdminError(
        res,
        400,
        'INVALID_ANNOUNCEMENT_ID',
        'A valid announcement id is required.'
      );
      return;
    }

    try {
      const auth = await verifySupabaseRequestUser(req, config);
      if (!auth.ok) {
        sendAdminError(res, auth.status, auth.code, auth.message);
        return;
      }

      await dismissPlatformAnnouncement(auth.client, announcementId);
      res.json({ errors: null, data: { dismissed: true } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'dismiss announcement');
    }
  });

  return router;
}

/**
 * Admin Platform Controls API. Every route is protected by the single-admin
 * server check; the database independently re-checks is_mavly_admin().
 */
export function createAdminPlatformAnnouncementsRouter(
  config: ServerConfig
): Router {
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
        'Admin announcement database access is not configured.'
      );
      return null;
    }
    return client;
  };

  router.get('/', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    try {
      const announcements = await listPlatformAnnouncements(client);
      res.json({ errors: null, data: { announcements } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'list announcements');
    }
  });

  router.post('/', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    const parsed = parseAnnouncementInput(req.body);
    if (!parsed.ok) {
      sendAdminError(res, 400, 'INVALID_ANNOUNCEMENT', parsed.message);
      return;
    }

    try {
      const announcement = await createPlatformAnnouncement(
        client,
        parsed.input
      );
      console.info('[announcements] created', {
        announcementId: announcement.id,
        adminId: req.mavlyAdmin?.id ?? null,
      });
      res.status(201).json({ errors: null, data: { announcement } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'create announcement');
    }
  });

  router.get('/:id', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    const announcementId = readAnnouncementId(req.params.id);
    if (!announcementId) {
      sendAdminError(
        res,
        400,
        'INVALID_ANNOUNCEMENT_ID',
        'A valid announcement id is required.'
      );
      return;
    }

    try {
      const announcement = await getPlatformAnnouncement(
        client,
        announcementId
      );
      if (!announcement) {
        sendAdminError(
          res,
          404,
          'ANNOUNCEMENT_NOT_FOUND',
          'That announcement was not found.'
        );
        return;
      }
      res.json({ errors: null, data: { announcement } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'load announcement');
    }
  });

  router.patch('/:id', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    const announcementId = readAnnouncementId(req.params.id);
    if (!announcementId) {
      sendAdminError(
        res,
        400,
        'INVALID_ANNOUNCEMENT_ID',
        'A valid announcement id is required.'
      );
      return;
    }

    const parsed = parseAnnouncementInput(req.body);
    if (!parsed.ok) {
      sendAdminError(res, 400, 'INVALID_ANNOUNCEMENT', parsed.message);
      return;
    }

    const body = req.body as Record<string, unknown>;
    const rawRevision = body.expectedRevision;
    const expectedRevision =
      typeof rawRevision === 'number' &&
      Number.isFinite(rawRevision) &&
      rawRevision >= 1
        ? Math.round(rawRevision)
        : null;

    try {
      const announcement = await updatePlatformAnnouncement(
        client,
        announcementId,
        { ...parsed.input, expectedRevision }
      );
      res.json({ errors: null, data: { announcement } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'update announcement');
    }
  });

  router.post('/:id/publish', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    const announcementId = readAnnouncementId(req.params.id);
    if (!announcementId) {
      sendAdminError(
        res,
        400,
        'INVALID_ANNOUNCEMENT_ID',
        'A valid announcement id is required.'
      );
      return;
    }

    try {
      const announcement = await publishPlatformAnnouncement(
        client,
        announcementId
      );
      console.info('[announcements] published', {
        announcementId,
        adminId: req.mavlyAdmin?.id ?? null,
      });
      res.json({ errors: null, data: { announcement } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'publish announcement');
    }
  });

  router.post('/:id/deactivate', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    const announcementId = readAnnouncementId(req.params.id);
    if (!announcementId) {
      sendAdminError(
        res,
        400,
        'INVALID_ANNOUNCEMENT_ID',
        'A valid announcement id is required.'
      );
      return;
    }

    try {
      const announcement = await deactivatePlatformAnnouncement(
        client,
        announcementId
      );
      console.info('[announcements] deactivated', {
        announcementId,
        adminId: req.mavlyAdmin?.id ?? null,
      });
      res.json({ errors: null, data: { announcement } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'deactivate announcement');
    }
  });

  router.delete('/:id', async (req: AdminRequest, res) => {
    const client = withClient(req, res);
    if (!client) return;

    const announcementId = readAnnouncementId(req.params.id);
    if (!announcementId) {
      sendAdminError(
        res,
        400,
        'INVALID_ANNOUNCEMENT_ID',
        'A valid announcement id is required.'
      );
      return;
    }

    try {
      await deletePlatformAnnouncement(client, announcementId);
      console.info('[announcements] deleted', {
        announcementId,
        adminId: req.mavlyAdmin?.id ?? null,
      });
      res.json({ errors: null, data: { deleted: true, id: announcementId } });
    } catch (err) {
      sendAnnouncementFailure(res, err, 'delete announcement');
    }
  });

  return router;
}
