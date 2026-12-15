import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Server-side subscription lifecycle sweep.
 *
 * Runs without a browser:
 *   1. expire lapsed subscriptions and return them to Free;
 *   2. allocate one monthly quota per due entitlement cycle (including
 *      monthly cycles inside a yearly subscription);
 *   3. create and claim seven-day renewal/expiry reminders exactly once;
 *   4. deliver the queued email when an email provider is configured.
 */

export interface LifecycleSweepResult {
  ok: boolean;
  expiredSubscriptions: number;
  expiredEntitlements: number;
  allocatedCycles: number;
  remindersCreated: number;
  outboxSent: number;
  outboxSkipped: number;
  outboxRetried: number;
  errors: string[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function asNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

interface OutboxRow {
  id: string;
  user_id: string;
  notification_id: string | null;
  to_email: string;
  subject: string;
  body: string;
  attempts: number;
  metadata: Record<string, unknown>;
}

async function finishOutbox(
  admin: SupabaseClient,
  id: string,
  status: 'pending' | 'sent' | 'failed' | 'skipped_no_provider' | 'superseded',
  error: string | null = null
): Promise<void> {
  await admin.rpc('mavly_notification_outbox_finish', {
    p_id: id,
    p_status: status,
    p_error: error,
  });
}

async function sendWithResend(
  input: { to: string; subject: string; body: string },
  apiKey: string,
  from: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: input.subject,
        text: input.body,
      }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      return {
        ok: false,
        error: `email provider returned HTTP ${response.status}${
          detail ? `: ${detail.slice(0, 200)}` : ''
        }`,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Claims pending outbox rows and delivers them. A reminder is superseded when
 * the subscription period it describes has already changed or ended, so a
 * late email never contradicts the current subscription state.
 */
export async function dispatchNotificationOutbox(
  admin: SupabaseClient,
  options: { limit?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<{
  sent: number;
  skipped: number;
  retried: number;
  errors: string[];
}> {
  const env = options.env ?? process.env;
  const apiKey = env.RESEND_API_KEY?.trim() ?? '';
  const from = env.MAVLY_EMAIL_FROM?.trim() || 'Mavly <onboarding@resend.dev>';
  const result = { sent: 0, skipped: 0, retried: 0, errors: [] as string[] };

  const { data, error } = await admin.rpc('mavly_notification_outbox_claim', {
    p_limit: options.limit ?? 50,
  });
  if (error) {
    result.errors.push(`outbox claim failed: ${error.message}`);
    return result;
  }
  const rows = (Array.isArray(data) ? data : data ? [data] : []) as OutboxRow[];

  for (const raw of rows) {
    const row = asRecord(raw) as unknown as OutboxRow;
    const metadata = asRecord(row.metadata);
    const subscriptionId = asString(metadata.subscriptionId);
    const periodEnd = asString(metadata.periodEnd);

    if (subscriptionId && periodEnd) {
      const { data: entitlement, error: entitlementError } = await admin
        .from('mavly_billing_entitlements')
        .select('current_period_end, status, plan')
        .eq('provider_subscription_id', subscriptionId)
        .maybeSingle();
      if (entitlementError) {
        // A temporary read failure is retried, never treated as sent.
        if (row.attempts >= 5) {
          await finishOutbox(admin, row.id, 'failed', entitlementError.message);
        } else {
          await finishOutbox(admin, row.id, 'pending', entitlementError.message);
          result.retried += 1;
        }
        continue;
      }
      const currentEnd = asString(asRecord(entitlement).current_period_end);
      const currentStatus = asString(asRecord(entitlement).status);
      const samePeriod =
        currentEnd !== null &&
        new Date(currentEnd).getTime() === new Date(periodEnd).getTime();
      if (!entitlement || !samePeriod || currentStatus === 'expired') {
        await finishOutbox(admin, row.id, 'superseded', 'Subscription period changed or ended.');
        result.skipped += 1;
        continue;
      }
    }

    if (!apiKey) {
      await finishOutbox(admin, row.id, 'skipped_no_provider', 'RESEND_API_KEY is not configured.');
      result.skipped += 1;
      continue;
    }

    const sent = await sendWithResend(
      { to: row.to_email, subject: row.subject, body: row.body },
      apiKey,
      from
    );
    if (sent.ok) {
      await finishOutbox(admin, row.id, 'sent');
      result.sent += 1;
    } else if (row.attempts >= 5) {
      await finishOutbox(admin, row.id, 'failed', sent.error);
      result.errors.push(`outbox ${row.id}: ${sent.error}`);
    } else {
      await finishOutbox(admin, row.id, 'pending', sent.error);
      result.retried += 1;
      result.errors.push(`outbox ${row.id} retry: ${sent.error}`);
    }
  }

  return result;
}

/**
 * Runs one complete lifecycle sweep. Safe to call repeatedly or concurrently:
 * every database step uses unique keys or locked rows.
 */
export async function runSubscriptionLifecycleSweep(
  admin: SupabaseClient,
  options: { limit?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<LifecycleSweepResult> {
  const result: LifecycleSweepResult = {
    ok: true,
    expiredSubscriptions: 0,
    expiredEntitlements: 0,
    allocatedCycles: 0,
    remindersCreated: 0,
    outboxSent: 0,
    outboxSkipped: 0,
    outboxRetried: 0,
    errors: [],
  };
  const limit = options.limit ?? 100;

  // Expire and allocate first so the counters describe this sweep. The
  // reminder RPC repeats both steps safely inside its own transaction.
  const expire = await admin.rpc('subscription_expire_lapsed');
  if (expire.error) {
    result.errors.push(`expire sweep failed: ${expire.error.message}`);
  } else {
    const row = asRecord(expire.data);
    result.expiredSubscriptions = asNumber(row.expiredSubscriptions);
    result.expiredEntitlements = asNumber(row.expiredEntitlements);
  }

  const allocate = await admin.rpc('subscription_allocate_due_cycles', {
    p_limit: limit,
  });
  if (allocate.error) {
    result.errors.push(`cycle allocation failed: ${allocate.error.message}`);
  } else {
    result.allocatedCycles = asNumber(asRecord(allocate.data).allocatedCycles);
  }

  const { data: remindersData, error: remindersError } = await admin.rpc(
    'subscription_reminders_dispatch_due',
    { p_limit: limit }
  );
  if (remindersError) {
    result.ok = false;
    result.errors.push(`reminders dispatch failed: ${remindersError.message}`);
    return result;
  }
  const reminders = asRecord(remindersData);
  result.remindersCreated = asNumber(reminders.count);

  const outbox = await dispatchNotificationOutbox(admin, {
    limit,
    env: options.env,
  });
  result.outboxSent = outbox.sent;
  result.outboxSkipped = outbox.skipped;
  result.outboxRetried = outbox.retried;
  result.errors.push(...outbox.errors);
  // Temporary delivery failures are retried on the next sweep. They do not
  // undo the in-app notification or the subscription state changes.
  result.ok =
    result.errors.length === 0 ||
    (result.outboxRetried > 0 &&
      result.expiredSubscriptions >= 0 &&
      result.allocatedCycles >= 0);

  return result;
}
