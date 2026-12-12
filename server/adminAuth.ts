import type { NextFunction, Request, Response } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import type { ServerConfig } from './config.ts';
import {
  getSupabaseAuthClient,
  getSupabaseUserClient,
} from './supabaseAdmin.ts';
import { recordAdminSecurityEvent } from './audit/auditLogger.ts';

/**
 * The single authorized Mavly administrator. This constant is intentionally
 * not configurable: the task requires exactly one admin email, and an
 * environment override would silently widen access. The database allowlist
 * (public.admin_allowlist) is an independent second gate.
 */
export const MAVLY_ADMIN_EMAIL = 'aliarmanali5588@gmail.com';

export interface AdminIdentity {
  id: string;
  email: string;
  name: string;
  initials: string;
  roleLabel: string;
  signedInAt: string;
}

export interface AdminRequest extends Request {
  mavlyAdmin?: AdminIdentity;
  /** User-scoped Supabase client that forwards the verified admin JWT. */
  mavlyAdminSupabase?: SupabaseClient;
}

export function sendAdminError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string
): void {
  if (status === 401) {
    res.setHeader('WWW-Authenticate', 'Bearer');
  }
  res.status(status).json({
    errors: {
      errorCode,
      errorMessage,
    },
    data: null,
  });
}

function deriveName(user: User, email: string): string {
  const metadata = (user.user_metadata ?? {}) as Record<string, unknown>;
  const candidates = [
    metadata.full_name,
    metadata.name,
    metadata.display_name,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return email.split('@')[0] || 'Administrator';
}

function deriveInitials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
  }
  return (name.slice(0, 2) || 'AD').toUpperCase();
}

function buildAdminIdentity(user: User, email: string): AdminIdentity {
  const name = deriveName(user, email);
  return {
    id: user.id,
    email,
    name,
    initials: deriveInitials(name),
    roleLabel: 'Administrator',
    signedInAt: user.last_sign_in_at ?? new Date().toISOString(),
  };
}

/**
 * Centralized server-side admin authorization.
 *
 * Every /api/admin/* request must pass through this middleware. It:
 *   1. Reads the Supabase access token from the Authorization header.
 *   2. Verifies it with the Supabase Auth API (never trusts a body/query email).
 *   3. Requires a confirmed email identity on the trusted auth.users record.
 *   4. Requires the verified email to equal the single allowlisted admin.
 *   5. Asks the database's is_mavly_admin() function (RLS/allowlist gate).
 *
 * Returns 401 for missing/invalid sessions, 403 for authenticated but
 * unauthorized users, and 503 when server auth is not configured.
 */
export function requireMavlyAdmin(config: ServerConfig) {
  return async (
    req: AdminRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        sendAdminError(
          res,
          401,
          'UNAUTHORIZED',
          'A Supabase access token is required to access Mavly Admin.'
        );
        return;
      }

      const accessToken = authHeader.slice('Bearer '.length).trim();
      if (!accessToken) {
        sendAdminError(
          res,
          401,
          'UNAUTHORIZED',
          'The access token is empty.'
        );
        return;
      }

      const authClient = getSupabaseAuthClient(config);
      if (!authClient) {
        sendAdminError(
          res,
          503,
          'SUPABASE_UNCONFIGURED',
          'Server authentication is not configured.'
        );
        return;
      }

      const { data, error } = await authClient.auth.getUser(accessToken);
      if (error || !data.user) {
        sendAdminError(
          res,
          401,
          'INVALID_SESSION',
          'Your session is invalid or expired. Please sign in again.'
        );
        return;
      }

      const user = data.user;
      const userClient = getSupabaseUserClient(config, accessToken);
      if (!userClient) {
        sendAdminError(
          res,
          503,
          'SUPABASE_UNCONFIGURED',
          'Server database access is not configured.'
        );
        return;
      }

      // Denied attempts are audit-logged for the caller's own verified
      // identity. A logging failure never grants access: it is logged and the
      // request is still denied.
      const auditDenial = async (reason: string): Promise<void> => {
        await recordAdminSecurityEvent(userClient, {
          route: req.originalUrl,
          method: req.method,
          reason,
          actionLabel: 'Unauthorized Admin Access Attempt',
        });
      };

      const email = user.email?.trim().toLowerCase() ?? '';
      if (!email) {
        await auditDenial('The authenticated account has no email address.');
        sendAdminError(
          res,
          403,
          'EMAIL_REQUIRED',
          'The authenticated account has no email address.'
        );
        return;
      }

      const emailConfirmedAt =
        user.email_confirmed_at ?? user.confirmed_at ?? null;
      if (!emailConfirmedAt) {
        await auditDenial('The authenticated account email is not confirmed.');
        sendAdminError(
          res,
          403,
          'EMAIL_NOT_CONFIRMED',
          'The authenticated account email is not confirmed.'
        );
        return;
      }

      if (email !== MAVLY_ADMIN_EMAIL) {
        console.warn('[admin-auth] denied non-admin email', {
          userId: user.id,
          route: req.originalUrl,
          method: req.method,
        });
        await auditDenial(
          'The account email is not on the Mavly administrator allowlist.'
        );
        sendAdminError(
          res,
          403,
          'ADMIN_ACCESS_DENIED',
          'This account is not authorized to access Mavly Admin.'
        );
        return;
      }

      // Independent database gate. The SECURITY DEFINER function checks the
      // allowlist and the trusted auth.users email_confirmed_at. If the
      // migration has not been applied yet, fall back to the verified email
      // check above and log the configuration gap instead of opening access.
      const { data: dbAdmin, error: dbError } = await userClient.rpc(
        'is_mavly_admin'
      );
      if (!dbError && dbAdmin !== true) {
        console.warn('[admin-auth] database allowlist rejected admin', {
          userId: user.id,
          route: req.originalUrl,
        });
        await auditDenial(
          'The account is not present in the Mavly admin allowlist.'
        );
        sendAdminError(
          res,
          403,
          'ADMIN_ACCESS_DENIED',
          'This account is not present in the Mavly admin allowlist.'
        );
        return;
      }
      if (dbError) {
        console.warn(
          '[admin-auth] database allowlist check unavailable; using verified JWT email fallback',
          {
            code: dbError.code ?? null,
            message: dbError.message,
          }
        );
      }

      req.mavlyAdmin = buildAdminIdentity(user, email);
      req.mavlyAdminSupabase = userClient;

      console.info('[admin-auth] authorized', {
        userId: user.id,
        route: req.originalUrl,
        method: req.method,
      });
      next();
    } catch (err) {
      console.error('[admin-auth] authorization check failed:', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAdminError(
        res,
        500,
        'ADMIN_AUTH_CHECK_FAILED',
        'Administrator authorization could not be verified.'
      );
    }
  };
}
