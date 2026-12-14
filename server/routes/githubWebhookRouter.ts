import { Router, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import { GitHubRepository } from '../github/githubRepository.ts';
import {
  handlePushWebhook,
  verifyWebhookSignature,
  type PushWebhookPayload,
} from '../github/githubWebhook.ts';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

/**
 * GitHub push webhooks.
 *
 * The signature is checked against the exact received bytes before any parsing
 * decision is trusted. Repository identity comes from the payload's numeric id,
 * never from a matching name.
 */
export function createGitHubWebhookRouter(config: ServerConfig): Router {
  const router = Router();

  router.post('/', async (req: RawBodyRequest, res: Response) => {
    if (!config.github.enabled) {
      res.status(202).json({ received: true, ignored: 'disabled' });
      return;
    }

    const rawBody = req.rawBody;
    if (!rawBody || rawBody.length === 0) {
      res.status(400).json({ received: false, error: 'empty_body' });
      return;
    }

    const valid = verifyWebhookSignature({
      secret: config.github.webhookSecret,
      rawBody,
      signatureHeader: req.header('x-hub-signature-256') ?? null,
    });
    if (!valid) {
      res.status(401).json({ received: false, error: 'invalid_signature' });
      return;
    }

    const eventType = req.header('x-github-event') ?? 'unknown';
    const deliveryId = req.header('x-github-delivery') ?? '';
    if (!deliveryId) {
      res.status(400).json({ received: false, error: 'missing_delivery' });
      return;
    }

    if (eventType !== 'push') {
      res.status(202).json({ received: true, ignored: eventType });
      return;
    }

    let payload: PushWebhookPayload;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as PushWebhookPayload;
    } catch {
      res.status(400).json({ received: false, error: 'invalid_json' });
      return;
    }

    const { client } = getSupabaseAdminClient(config);
    if (!client) {
      res.status(503).json({ received: false, error: 'storage_unavailable' });
      return;
    }

    try {
      const result = await handlePushWebhook({
        repo: new GitHubRepository(client),
        deliveryId,
        eventType,
        payload,
      });
      if (!result.ok) {
        res.status(202).json({ received: true, ignored: result.code });
        return;
      }
      res.status(202).json({ received: true, ...result });
    } catch (err) {
      console.error('[github-webhook] push handling failed:', {
        deliveryId,
        error: err instanceof Error ? err.message : String(err),
      });
      // A 5xx makes GitHub retry the same delivery id, which is deduplicated.
      res.status(500).json({ received: false, error: 'handler_failed' });
    }
  });

  return router;
}
