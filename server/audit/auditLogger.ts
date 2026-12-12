import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Centralized server-side audit logging.
 *
 * Administrative data mutations (users, announcements, payments) are audited by
 * database triggers in the same transaction as the change, so they cannot be
 * lost after a successful write. This module covers the events that have no
 * table mutation of their own: verified sign-in, sign-out and denied access to
 * protected admin endpoints.
 *
 * The database derives the administrator identity from the forwarded JWT and
 * re-checks public.is_mavly_admin(); nothing here trusts client-supplied
 * identity fields.
 */

export type AuditActionType =
  | 'authentication'
  | 'user_management'
  | 'payments'
  | 'platform_controls'
  | 'security';

export type AuditTargetType =
  | 'user'
  | 'announcement'
  | 'payment'
  | 'refund'
  | 'session'
  | 'endpoint'
  | 'system';

export interface AuditActivityEvent {
  actionType: AuditActionType;
  actionLabel: string;
  targetType?: AuditTargetType | null;
  targetId?: string | null;
  targetLabel?: string | null;
  details?: Record<string, unknown>;
  /** Collapse an identical label written within this window (minutes). */
  dedupeMinutes?: number;
}

export interface SecurityAuditEvent {
  route: string;
  method: string;
  reason: string;
  actionLabel?: string;
}

function logFailure(context: string, error: { code?: string | null; message?: string | null } | null): void {
  console.error(`[audit] ${context} failed`, {
    code: error?.code ?? null,
    message: error?.message ?? null,
  });
}

/**
 * Writes an event for the authenticated administrator. Returns false when the
 * audit schema is missing or the write was rejected; the caller decides whether
 * that is fatal (login still proceeds, but the failure is logged and surfaced).
 */
export async function recordAdminActivity(
  client: SupabaseClient,
  event: AuditActivityEvent
): Promise<boolean> {
  try {
    const { error } = await client.rpc('record_admin_activity', {
      p_action_type: event.actionType,
      p_action_label: event.actionLabel,
      p_target_type: event.targetType ?? null,
      p_target_id: event.targetId ?? null,
      p_target_label: event.targetLabel ?? null,
      p_details: event.details ?? {},
      p_dedupe_minutes: event.dedupeMinutes ?? 0,
    });

    if (error) {
      logFailure(`record ${event.actionLabel}`, error);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[audit] record ${event.actionLabel} threw`, {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Records an unauthorized attempt against a protected admin endpoint for the
 * caller's own verified identity. The database collapses repeated attempts on
 * the same route within five minutes.
 */
export async function recordAdminSecurityEvent(
  client: SupabaseClient,
  event: SecurityAuditEvent
): Promise<boolean> {
  try {
    const { error } = await client.rpc('record_admin_security_event', {
      p_route: event.route,
      p_method: event.method,
      p_reason: event.reason,
      p_action_label: event.actionLabel ?? 'Unauthorized Admin Access Attempt',
    });

    if (error) {
      logFailure(`record security event for ${event.route}`, error);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[audit] security event for ${event.route} threw`, {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
