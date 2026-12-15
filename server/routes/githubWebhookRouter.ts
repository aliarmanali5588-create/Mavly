import { Router, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.ts';
import { getSupabaseAdminClient } from '../supabaseAdmin.ts';
import { GitHubRepository } from '../github/githubRepository.ts';
import {
  handleInstallationRepositoriesWebhook,
  handleInstallationWebhook,
  handlePushWebhook,
  handleRepositoryWebhook,
  verifyWebhookSignature,
  type InstallationRepositoriesWebhookPayload,
  type InstallationWebhookPayload,
  type PushWebhookPayload,
  type RepositoryWebhookPayload,
  type WebhookResult,
} from '../github/githubWebhook.ts';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

/**
 * GitHub App webhooks: push, installation lifecycle and repository lifecycle.
 *
 * The signature is checked against the exact received bytes before any parsing
 * decision is trusted. Repository identity comes from the payload's numeric id,
 * never from a matching name. Every delivery is deduplicated by its
 * X-GitHub-Delivery id, and a handler failure returns 5xx so GitHub retries
 * the same delivery id rather than the event being silently dropped.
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

    const supported =
      eventType === 'push' ||
      eventType === 'installation' ||
      eventType === 'installation_repositories' ||
      eventType === 'repository';
    if (!supported) {
      res.status(202).json({ received: true, ignored: eventType });
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      res.status(400).json({ received: false, error: 'invalid_json' });
      return;
    }

    const { client } = getSupabaseAdminClient(config);
    if (!client) {
      res.status(503).json({ received: false, error: 'storage_unavailable' });
      return;
    }

    const repo = new GitHubRepository(client);

    try {
      let result: WebhookResult;

      switch (eventType) {
        case 'push':
          result = await handlePushWebhook({
            repo,
            deliveryId,
            eventType,
            payload: payload as PushWebhookPayload,
          });
          break;
        case 'installation':
          result = await handleInstallationWebhook({
            repo,
            deliveryId,
            eventType,
            payload: payload as InstallationWebhookPayload,
          });
          break;
        case 'installation_repositories':
          result = await handleInstallationRepositoriesWebhook({
            repo,
            deliveryId,
            eventType,
            payload: payload as InstallationRepositoriesWebhookPayload,
          });
          break;
        case 'repository':
          result = await handleRepositoryWebhook({
            repo,
            deliveryId,
            eventType,
            payload: payload as RepositoryWebhookPayload,
          });
          break;
        default:
          res.status(202).json({ received: true, ignored: eventType });
          return;
      }

      if (!result.ok) {
        res.status(202).json({ received: true, ignored: result.code });
        return;
      }
      res.status(202).json({ received: true, ...result });
    } catch (err) {
      console.error('[github-webhook] handling failed:', {
        deliveryId,
        eventType,
        error: err instanceof Error ? err.message : String(err),
      });
      // A 5xx makes GitHub retry the same delivery id, which is deduplicated.
      res.status(500).json({ received: false, error: 'handler_failed' });
    }
  });

  return router;
}
