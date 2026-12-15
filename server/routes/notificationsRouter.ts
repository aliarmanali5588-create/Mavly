import { Router, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import { verifySupabaseRequestUser } from '../supabaseAdmin.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';

function sendError(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ errors: { errorCode: code, errorMessage: message }, data: null });
}

export function createNotificationsRouter(config: ServerConfig): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    const db = admin ?? auth.client;
    const { data, error } = await db
      .from('mavly_notifications')
      .select('id, type, title, body, link, read_at, created_at, metadata')
      .eq('user_id', auth.user.id)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) {
      sendError(res, 500, 'NOTIFICATIONS_READ_FAILED', 'Unable to load notifications.');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ errors: null, data: { notifications: data ?? [] } });
  });

  router.post('/:id/read', async (req: Request, res: Response) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendError(res, auth.status, auth.code, auth.message);
      return;
    }
    const { client: admin } = getSupabaseAdminClient(config);
    if (!admin) {
      sendError(res, 503, 'NOTIFICATIONS_UNAVAILABLE', 'Notifications are not configured.');
      return;
    }
    const id = String(req.params.id ?? '').trim();
    if (!id) {
      sendError(res, 400, 'NOTIFICATION_ID_REQUIRED', 'A notification id is required.');
      return;
    }
    const { error } = await admin
      .from('mavly_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', auth.user.id);
    if (error) {
      sendError(res, 500, 'NOTIFICATION_UPDATE_FAILED', 'Unable to update the notification.');
      return;
    }
    res.json({ errors: null, data: { read: true } });
  });

  return router;
}
