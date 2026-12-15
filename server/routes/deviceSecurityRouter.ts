import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { createClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import {
  claimDeviceSignup,
  completeDeviceSignupChallenge,
  DeviceSecurityUnavailableError,
  getClientIpAddress,
  getClientIpHash,
  getUserAgentFamily,
  hashAuthHookIp,
  hmacHash,
  IpIntelligenceUnavailableError,
  lookupIpIntelligence,
  normalizeDeviceSignals,
  recordDeviceIpIntelligence,
  recordFailedDeviceSignupChallenge,
  recordDeviceLogin,
  recordUserIpIntelligence,
  reserveDeviceSignup,
  releaseDeviceSignup,
  resolveOrIssueDeviceToken,
  scoreIpIntelligenceCategories,
  SIGNUP_CHALLENGE_DIFFICULTY_BITS,
  SIGNUP_CHALLENGE_TTL_SECONDS,
  verifySignupChallengeProof,
  verifyStandardWebhookSignature,
} from '../deviceSecurity.ts';
import {
  getSupabaseAdminClient,
  verifySupabaseRequestUser,
} from '../supabaseAdmin.ts';

function sendSecurityError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string,
  extra?: Record<string, unknown>
): void {
  res.status(status).json({
    errors: {
      errorCode,
      errorMessage,
    },
    data: extra ?? null,
  });
}

function providerFromBody(value: unknown): string {
  if (typeof value !== 'string') return 'unknown';
  return value.trim().toLowerCase().slice(0, 32);
}

function statusForReason(reason: string): number {
  if (reason === 'RATE_LIMITED') return 429;
  if (
    reason === 'DEVICE_ACCOUNT_LIMIT_REACHED' ||
    reason === 'DISPOSABLE_EMAIL_BLOCKED' ||
    reason === 'UNRESERVED_AUTH_SIGNUP'
  ) {
    return 403;
  }
  return 500;
}

function reasonMessage(reason: string): string {
  if (reason === 'DEVICE_ACCOUNT_LIMIT_REACHED') {
    return "You've reached the maximum of 2 accounts allowed per device.";
  }
  if (reason === 'DISPOSABLE_EMAIL_BLOCKED') {
    return 'Disposable email addresses are not permitted for registration.';
  }
  if (reason === 'RATE_LIMITED') {
    return 'Too many authentication attempts. Please try again later.';
  }
  if (reason === 'UNRESERVED_AUTH_SIGNUP') {
    return 'This account creation could not be verified. Start signup from Mavly and try again.';
  }
  return 'Unable to verify device eligibility right now.';
}

interface AuthHookEvent {
  metadata?: {
    name?: unknown;
    ip_address?: unknown;
  };
  user?: {
    id?: unknown;
    email?: unknown;
    is_anonymous?: unknown;
    app_metadata?: {
      provider?: unknown;
    };
  };
}

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

async function assessSignupIp(params: {
  req: Request;
  config: ServerConfig;
  deviceId: string;
  reservationId: string;
  tokenHash: string;
}): Promise<{
  riskScore: number;
  challengeRequired: boolean;
  challengePassed: boolean;
  challengeNonce: string;
}> {
  const ipAddress = getClientIpAddress(params.req);
  const ipHash = getClientIpHash(params.req, params.config);
  if (!ipAddress || !ipHash) {
    throw new DeviceSecurityUnavailableError(
      'A trusted network address is unavailable for verification.'
    );
  }

  let intelligence;
  try {
    intelligence = await lookupIpIntelligence(
      ipAddress,
      params.config.ipInfoToken
    );
  } catch (error) {
    if (!(error instanceof IpIntelligenceUnavailableError)) throw error;
    await recordDeviceIpIntelligence({
      config: params.config,
      deviceId: params.deviceId,
      reservationId: params.reservationId,
      tokenHash: params.tokenHash,
      ipHash,
      status: 'unavailable',
      categories: [],
      challengeHash: null,
    });
    await releaseDeviceSignup({
      config: params.config,
      reservationId: params.reservationId,
      tokenHash: params.tokenHash,
      ipHash,
    });
    throw error;
  }

  const challengeNonce = randomBytes(32).toString('hex');
  const challengeHash = hmacHash(
    params.config.hmacSecret,
    `signup-challenge:${challengeNonce}`
  );
  const assessment = await recordDeviceIpIntelligence({
    config: params.config,
    deviceId: params.deviceId,
    reservationId: params.reservationId,
    tokenHash: params.tokenHash,
    ipHash,
    status: 'available',
    categories: intelligence.categories,
    challengeHash,
  });
  return {
    ...assessment,
    challengeNonce,
  };
}

export function createDeviceSecurityRouter(config: ServerConfig): Router {
  const router = Router();

  /**
   * Supabase Auth's signed Before User Created hook. The database auth.users
   * trigger also requires this one-time claim, so disabling the hook fails
   * closed rather than reopening direct Auth API signup.
   */
  router.post('/auth/before-user-created', async (req, res) => {
    const rawBody = (req as RawBodyRequest).rawBody;
    const signatureIsValid =
      rawBody !== undefined &&
      verifyStandardWebhookSignature({
        secret: config.supabaseAuthHookSecret,
        rawBody,
        webhookId: req.header('webhook-id'),
        webhookTimestamp: req.header('webhook-timestamp'),
        webhookSignature: req.header('webhook-signature'),
      });

    if (!signatureIsValid) {
      res.status(401).json({
        error: {
          http_code: 401,
          message: 'Invalid authentication hook signature.',
        },
      });
      return;
    }

    const event = req.body as AuthHookEvent;
    const user = event?.user;
    const email =
      typeof user?.email === 'string' && user.email.trim()
        ? user.email.trim()
        : null;
    const userId = typeof user?.id === 'string' ? user.id : '';
    const provider = providerFromBody(user?.app_metadata?.provider);
    const ipHash = hashAuthHookIp(event?.metadata?.ip_address, config);

    if (
      event?.metadata?.name !== 'before-user-created' ||
      user?.is_anonymous === true ||
      !userId ||
      !ipHash ||
      (provider === 'email' && !email) ||
      !['email', 'google', 'github'].includes(provider)
    ) {
      res.status(400).json({
        error: {
          http_code: 400,
          message: 'Invalid signup event data.',
        },
      });
      return;
    }

    try {
      const decision = await claimDeviceSignup({
        config,
        ipHash,
        email,
        authProvider: provider,
        userId,
      });

      if (!decision.allowed) {
        /* IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
        const status = statusForReason(decision.reason);
        const message =
          decision.reason === 'DEVICE_ACCOUNT_LIMIT_REACHED'
            ? 'DEVICE_ACCOUNT_LIMIT_REACHED'
            : reasonMessage(decision.reason);
        res.status(status).json({
          error: {
            http_code: status,
            message,
          },
        });
        return;
        */
        // IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED: Allow account creation to proceed if blocked solely by device/IP account limit
        if (decision.reason !== 'DEVICE_ACCOUNT_LIMIT_REACHED') {
          const status = statusForReason(decision.reason);
          res.status(status).json({
            error: {
              http_code: status,
              message: reasonMessage(decision.reason),
            },
          });
          return;
        }
      }

      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({});
    } catch (error) {
      console.error('[device-security] before-user-created hook failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
      res.status(503).json({
        error: {
          http_code: 503,
          message: 'Signup security verification is temporarily unavailable.',
        },
      });
    }
  });

  /**
   * Reserve capacity before leaving Mavly for OAuth or starting email signup.
   * The reservation is consumed by the signed Supabase Auth hook.
   */
  router.post('/device/precheck', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { tokenHash, isNewCookie } = resolveOrIssueDeviceToken(
        req,
        res,
        config
      );
      const { fingerprintHash, crossBrowserHash } = normalizeDeviceSignals(
        body.signals,
        config
      );
      const decision = await reserveDeviceSignup({
        config,
        tokenHash,
        fingerprintHash,
        crossBrowserHash,
        userAgentFamily: getUserAgentFamily(req),
        ipHash: getClientIpHash(req, config),
        isNewCookie,
        email: typeof body.email === 'string' ? body.email : null,
        authProvider: providerFromBody(body.authProvider),
      });

      if (!decision.allowed) {
        /* IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
        sendSecurityError(
          res,
          statusForReason(decision.reason),
          decision.reason,
          reasonMessage(decision.reason),
          {
            allowed: false,
            reason: decision.reason,
            accountCount: decision.accountCount,
            maxAccounts: decision.maxAccounts,
          }
        );
        return;
        */
        // IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED: Bypass error response if blocked solely by DEVICE_ACCOUNT_LIMIT_REACHED
        if (decision.reason !== 'DEVICE_ACCOUNT_LIMIT_REACHED') {
          sendSecurityError(
            res,
            statusForReason(decision.reason),
            decision.reason,
            reasonMessage(decision.reason),
            {
              allowed: false,
              reason: decision.reason,
              accountCount: decision.accountCount,
              maxAccounts: decision.maxAccounts,
            }
          );
          return;
        }
      }

      if (!decision.deviceId || !decision.reservationId) {
        throw new DeviceSecurityUnavailableError(
          'A persistent signup reservation could not be established.'
        );
      }

      let ipAssessment;
      try {
        ipAssessment = await assessSignupIp({
          req,
          config,
          deviceId: decision.deviceId,
          reservationId: decision.reservationId,
          tokenHash,
        });
      } catch (error) {
        if (!(error instanceof IpIntelligenceUnavailableError)) throw error;
        sendSecurityError(
          res,
          503,
          'IP_INTELLIGENCE_UNAVAILABLE',
          'Signup security checks are temporarily unavailable. Please try again shortly.'
        );
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          allowed: true,
          reservationId: decision.reservationId,
          accountCount: decision.accountCount,
          maxAccounts: decision.maxAccounts,
          riskScore: ipAssessment.riskScore,
          challengeRequired: ipAssessment.challengeRequired,
          challenge: ipAssessment.challengeRequired
            ? {
                nonce: ipAssessment.challengeNonce,
                difficultyBits: SIGNUP_CHALLENGE_DIFFICULTY_BITS,
                expiresInSeconds: SIGNUP_CHALLENGE_TTL_SECONDS,
              }
            : null,
        },
      });
    } catch (error) {
      if (error instanceof IpIntelligenceUnavailableError) {
        sendSecurityError(
          res,
          503,
          'IP_INTELLIGENCE_UNAVAILABLE',
          'Signup security checks are temporarily unavailable. Please try again shortly.'
        );
        return;
      }
      const unavailable = error instanceof DeviceSecurityUnavailableError;
      console.error('[device-security] precheck failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
      sendSecurityError(
        res,
        unavailable ? 503 : 500,
        unavailable ? 'DEVICE_SECURITY_UNAVAILABLE' : 'DEVICE_PRECHECK_FAILED',
        unavailable
          ? 'Device security verification is temporarily unavailable.'
          : 'Unable to verify device eligibility right now.'
      );
    }
  });

  router.post('/device/challenge', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const reservationId =
        typeof body.reservationId === 'string' ? body.reservationId.trim() : '';
      const nonce = typeof body.nonce === 'string' ? body.nonce : '';
      const counter =
        typeof body.counter === 'number' ? body.counter : Number.NaN;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reservationId)) {
        sendSecurityError(
          res,
          403,
          'SECURITY_CHALLENGE_FAILED',
          'The temporary security verification could not be completed. Please try again.'
        );
        return;
      }

      const { tokenHash, isNewCookie } = resolveOrIssueDeviceToken(
        req,
        res,
        config
      );
      const ipHash = getClientIpHash(req, config);
      if (isNewCookie || !ipHash) {
        sendSecurityError(
          res,
          403,
          'SECURITY_CHALLENGE_EXPIRED',
          'The temporary security verification expired. Please start again.'
        );
        return;
      }

      if (!verifySignupChallengeProof(nonce, counter)) {
        await recordFailedDeviceSignupChallenge({
          config,
          reservationId,
          tokenHash,
          ipHash,
        });
        sendSecurityError(
          res,
          403,
          'SECURITY_CHALLENGE_FAILED',
          'The temporary security verification could not be completed. Please try again.'
        );
        return;
      }

      const passed = await completeDeviceSignupChallenge({
        config,
        reservationId,
        tokenHash,
        ipHash,
        challengeHash: hmacHash(config.hmacSecret, `signup-challenge:${nonce}`),
      });
      if (!passed) {
        await recordFailedDeviceSignupChallenge({
          config,
          reservationId,
          tokenHash,
          ipHash,
        });
        sendSecurityError(
          res,
          403,
          'SECURITY_CHALLENGE_EXPIRED',
          'The temporary security verification expired. Please start again.'
        );
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ errors: null, data: { verified: true } });
    } catch (error) {
      const unavailable = error instanceof DeviceSecurityUnavailableError;
      console.error('[device-security] challenge completion failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
      sendSecurityError(
        res,
        unavailable ? 503 : 500,
        unavailable ? 'DEVICE_SECURITY_UNAVAILABLE' : 'SECURITY_CHALLENGE_FAILED',
        'The temporary security verification could not be completed.'
      );
    }
  });

  router.post('/device/cancel', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const reservationId =
        typeof body.reservationId === 'string' ? body.reservationId.trim() : '';
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          reservationId
        )
      ) {
        sendSecurityError(
          res,
          400,
          'INVALID_RESERVATION',
          'A valid reservation ID is required.'
        );
        return;
      }

      const { tokenHash, isNewCookie } = resolveOrIssueDeviceToken(
        req,
        res,
        config
      );
      if (isNewCookie) {
        sendSecurityError(
          res,
          403,
          'RESERVATION_NOT_OWNED',
          'This signup reservation could not be verified.'
        );
        return;
      }

      await releaseDeviceSignup({
        config,
        reservationId,
        tokenHash,
        ipHash: getClientIpHash(req, config),
      });
      res.json({ errors: null, data: { released: true } });
    } catch (error) {
      const unavailable = error instanceof DeviceSecurityUnavailableError;
      console.error('[device-security] reservation cancellation failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
      sendSecurityError(
        res,
        unavailable ? 503 : 500,
        unavailable ? 'DEVICE_SECURITY_UNAVAILABLE' : 'RESERVATION_CANCEL_FAILED',
        'The signup reservation could not be released.'
      );
    }
  });

  /**
   * Record legacy and returning users without blocking their login. New Auth
   * user creation is enforced earlier by the signed hook and database trigger.
   */
  router.post('/device/login', async (req, res) => {
    try {
      const auth = await verifySupabaseRequestUser(req, config);
      if (!auth.ok) {
        sendSecurityError(res, auth.status, auth.code, auth.message);
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const { tokenHash, isNewCookie } = resolveOrIssueDeviceToken(
        req,
        res,
        config
      );
      const { fingerprintHash, crossBrowserHash } = normalizeDeviceSignals(
        body.signals,
        config
      );
      const decision = await recordDeviceLogin({
        config,
        tokenHash,
        fingerprintHash,
        crossBrowserHash,
        userAgentFamily: getUserAgentFamily(req),
        ipHash: getClientIpHash(req, config),
        userId: auth.user.id,
        email: auth.user.email,
        authProvider: providerFromBody(body.authProvider) || 'session',
        isNewCookie,
      });

      const ipAddress = getClientIpAddress(req);
      const ipHash = getClientIpHash(req, config);
      if (ipAddress && ipHash) {
        try {
          const intelligence = await lookupIpIntelligence(
            ipAddress,
            config.ipInfoToken
          );
          await recordUserIpIntelligence({
            config,
            userId: auth.user.id,
            tokenHash,
            ipHash,
            status: 'available',
            categories: intelligence.categories,
          });
        } catch (error) {
          if (error instanceof IpIntelligenceUnavailableError) {
            try {
              await recordUserIpIntelligence({
                config,
                userId: auth.user.id,
                tokenHash,
                ipHash,
                status: 'unavailable',
                categories: [],
              });
            } catch (recordError) {
              console.warn(
                '[device-security] unavailable IP intelligence could not be recorded:',
                recordError
              );
            }
          } else {
            console.warn(
              '[device-security] session IP intelligence was not recorded:',
              error
            );
          }
        }
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          allowed: decision.allowed,
          reason: decision.reason,
          accountCount: decision.accountCount,
          maxAccounts: decision.maxAccounts,
        },
      });
    } catch (error) {
      const unavailable = error instanceof DeviceSecurityUnavailableError;
      console.error('[device-security] login record failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
      sendSecurityError(
        res,
        unavailable ? 503 : 500,
        unavailable ? 'DEVICE_SECURITY_UNAVAILABLE' : 'DEVICE_LOGIN_RECORD_FAILED',
        'Device security activity could not be recorded.'
      );
    }
  });

  /**
   * Server-protected email/password signup endpoint. It uses the same
   * reservation and Supabase Auth hook as OAuth and direct Auth API requests.
   */
  router.post('/auth/signup', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email =
      typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      sendSecurityError(res, 400, 'INVALID_EMAIL', 'A valid email is required.');
      return;
    }
    if (password.length < 8 || password.length > 128) {
      sendSecurityError(
        res,
        400,
        'INVALID_PASSWORD',
        'Password must be between 8 and 128 characters.'
      );
      return;
    }

    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      sendSecurityError(
        res,
        503,
        'AUTH_UNCONFIGURED',
        'Authentication is not configured on the server.'
      );
      return;
    }

    let reservationDetails: {
      reservationId: string;
      tokenHash: string;
      ipHash: string | null;
    } | null = null;
    try {
      const { tokenHash, isNewCookie } = resolveOrIssueDeviceToken(
        req,
        res,
        config
      );
      const { fingerprintHash, crossBrowserHash } = normalizeDeviceSignals(
        body.signals,
        config
      );
      const reservation = await reserveDeviceSignup({
        config,
        tokenHash,
        fingerprintHash,
        crossBrowserHash,
        userAgentFamily: getUserAgentFamily(req),
        ipHash: getClientIpHash(req, config),
        isNewCookie,
        email,
        authProvider: 'email',
      });
      if (reservation.reservationId) {
        reservationDetails = {
          reservationId: reservation.reservationId,
          tokenHash,
          ipHash: getClientIpHash(req, config),
        };
      }

      if (!reservation.allowed) {
        /* IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
        sendSecurityError(
          res,
          statusForReason(reservation.reason),
          reservation.reason,
          reasonMessage(reservation.reason),
          {
            allowed: false,
            reason: reservation.reason,
            accountCount: reservation.accountCount,
            maxAccounts: reservation.maxAccounts,
          }
        );
        return;
        */
        // IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED: Bypass error response if blocked solely by DEVICE_ACCOUNT_LIMIT_REACHED
        if (reservation.reason !== 'DEVICE_ACCOUNT_LIMIT_REACHED') {
          sendSecurityError(
            res,
            statusForReason(reservation.reason),
            reservation.reason,
            reasonMessage(reservation.reason),
            {
              allowed: false,
              reason: reservation.reason,
              accountCount: reservation.accountCount,
              maxAccounts: reservation.maxAccounts,
            }
          );
          return;
        }
      }

      if (!reservation.deviceId || !reservation.reservationId) {
        throw new DeviceSecurityUnavailableError(
          'A persistent signup reservation could not be established.'
        );
      }

      let ipAssessment;
      try {
        ipAssessment = await assessSignupIp({
          req,
          config,
          deviceId: reservation.deviceId,
          reservationId: reservation.reservationId,
          tokenHash,
        });
      } catch (assessmentError) {
        if (!(assessmentError instanceof IpIntelligenceUnavailableError)) {
          throw assessmentError;
        }
        sendSecurityError(
          res,
          503,
          'IP_INTELLIGENCE_UNAVAILABLE',
          'Signup security checks are temporarily unavailable. Please try again shortly.'
        );
        return;
      }

      if (ipAssessment.challengeRequired && !ipAssessment.challengePassed) {
        res.status(428).json({
          errors: {
            errorCode: 'SECURITY_CHALLENGE_REQUIRED',
            errorMessage:
              'Complete the temporary security verification to continue.',
          },
          data: {
            allowed: false,
            reservationId: reservation.reservationId,
            challenge: {
              nonce: ipAssessment.challengeNonce,
              difficultyBits: SIGNUP_CHALLENGE_DIFFICULTY_BITS,
              expiresInSeconds: SIGNUP_CHALLENGE_TTL_SECONDS,
            },
          },
        });
        return;
      }

      const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await supabase.auth.signUp({ email, password });

      if (error || !data.user) {
        if (reservationDetails) {
          try {
            await releaseDeviceSignup({
              config,
              ...reservationDetails,
            });
          } catch (releaseError) {
            console.error(
              '[device-security] failed to release rejected email signup reservation:',
              {
                error:
                  releaseError instanceof Error
                    ? releaseError.message
                    : String(releaseError),
              }
            );
          }
        }
        sendSecurityError(
          res,
          400,
          'SIGNUP_FAILED',
          error?.message ?? 'Unable to create account.'
        );
        return;
      }

      res.status(201).json({
        errors: null,
        data: {
          userId: data.user.id,
          email: data.user.email,
          session: data.session,
        },
      });
    } catch (error) {
      if (error instanceof IpIntelligenceUnavailableError) {
        sendSecurityError(
          res,
          503,
          'IP_INTELLIGENCE_UNAVAILABLE',
          'Signup security checks are temporarily unavailable. Please try again shortly.'
        );
        return;
      }
      if (reservationDetails) {
        try {
          await releaseDeviceSignup({
            config,
            ...reservationDetails,
          });
        } catch (releaseError) {
          console.error(
            '[device-security] failed to release errored email signup reservation:',
            {
              error:
                releaseError instanceof Error
                  ? releaseError.message
                  : String(releaseError),
            }
          );
        }
      }
      const unavailable = error instanceof DeviceSecurityUnavailableError;
      console.error('[device-security] signup failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
      sendSecurityError(
        res,
        unavailable ? 503 : 500,
        unavailable ? 'DEVICE_SECURITY_UNAVAILABLE' : 'SIGNUP_FAILED',
        unavailable
          ? 'Device security verification is temporarily unavailable.'
          : 'Unable to complete registration right now.'
      );
    }
  });

  return router;
}

export function createAdminDeviceSecurityRouter(config: ServerConfig): Router {
  const router = Router();

  const requireAdmin = async (req: Request, res: Response) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendSecurityError(res, auth.status, auth.code, auth.message);
      return null;
    }

    const { data: isAdmin, error } = await auth.client.rpc('is_mavly_admin');
    if (error) {
      console.error('[device-security] admin authorization check failed:', {
        code: error.code,
        message: error.message,
      });
      sendSecurityError(
        res,
        503,
        'ADMIN_AUTHORIZATION_UNAVAILABLE',
        'Admin authorization is temporarily unavailable.'
      );
      return null;
    }
    if (!isAdmin) {
      sendSecurityError(res, 403, 'ADMIN_FORBIDDEN', 'Admin access required.');
      return null;
    }
    return auth;
  };

  router.get('/devices', async (req, res) => {
    try {
      const auth = await requireAdmin(req, res);
      if (!auth) return;

      const { client: adminClient } = getSupabaseAdminClient(config);
      if (!adminClient) {
        sendSecurityError(
          res,
          503,
          'SECURITY_REGISTRY_UNAVAILABLE',
          'The device security registry is temporarily unavailable.'
        );
        return;
      }

      const [deviceResult, accountResult, eventResult, attemptResult] =
        await Promise.all([
        adminClient
          .from('mavly_devices')
          .select(
            'id, user_agent_family, max_accounts, exception_granted, exception_reason, risk_score, is_flagged, first_seen_at, last_seen_at'
          )
          .order('risk_score', { ascending: false })
          .order('last_seen_at', { ascending: false })
          .limit(100),
        adminClient
          .from('mavly_device_accounts')
          .select(
            'device_id, user_id, auth_provider, email_domain, status, first_linked_at, last_seen_at'
          )
          .order('last_seen_at', { ascending: false })
          .limit(200),
        adminClient
          .from('mavly_security_events')
          .select(
            'id, device_id, user_id, event_type, severity, risk_score, details, created_at'
          )
          .order('created_at', { ascending: false })
          .limit(100),
        adminClient
          .from('mavly_signup_attempts')
          .select(
            'id, device_id, user_id, email_domain, auth_provider, outcome, risk_score, risk_flags, created_at'
          )
          .order('created_at', { ascending: false })
          .limit(100),
      ]);

      const errors = [
        deviceResult.error,
        accountResult.error,
        eventResult.error,
        attemptResult.error,
      ].filter(Boolean);
      if (errors.length > 0) {
        console.error('[device-security] admin registry query failed:', {
          errors: errors.map((error) => ({
            code: error?.code,
            message: error?.message,
          })),
        });
        sendSecurityError(
          res,
          503,
          'SECURITY_REGISTRY_UNAVAILABLE',
          'The device security registry is temporarily unavailable.'
        );
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          devices: deviceResult.data ?? [],
          accounts: accountResult.data ?? [],
          events: eventResult.data ?? [],
          attempts: attemptResult.data ?? [],
          source: 'supabase',
        },
      });
    } catch (error) {
      console.error('[device-security] admin list failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
      sendSecurityError(
        res,
        500,
        'SECURITY_REGISTRY_FAILED',
        'Unable to load device security records.'
      );
    }
  });

  router.post('/devices/:deviceId/exception', async (req, res) => {
    try {
      const auth = await requireAdmin(req, res);
      if (!auth) return;

      const deviceId =
        typeof req.params.deviceId === 'string' ? req.params.deviceId.trim() : '';
      const body = (req.body ?? {}) as Record<string, unknown>;
      const maxAccounts = Number(body.maxAccounts ?? 5);
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

      if (
        !deviceId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          deviceId
        ) ||
        !Number.isInteger(maxAccounts) ||
        maxAccounts < 2 ||
        maxAccounts > 50
      ) {
        sendSecurityError(
          res,
          400,
          'INVALID_EXCEPTION_REQUEST',
          'A valid deviceId and maxAccounts value (2-50) are required.'
        );
        return;
      }
      if (reason.length < 3 || reason.length > 500) {
        sendSecurityError(
          res,
          400,
          'REASON_REQUIRED',
          'A support exception reason between 3 and 500 characters is required.'
        );
        return;
      }

      const { data, error } = await auth.client.rpc(
        'admin_grant_device_exception',
        {
          p_device_id: deviceId,
          p_max_accounts: maxAccounts,
          p_reason: reason,
        }
      );
      if (error) {
        console.error('[device-security] admin exception failed:', {
          code: error.code,
          message: error.message,
        });
        const missing = error.code === 'P0002';
        sendSecurityError(
          res,
          missing ? 404 : 503,
          missing ? 'DEVICE_NOT_FOUND' : 'EXCEPTION_GRANT_FAILED',
          missing
            ? 'Device not found.'
            : 'The shared-device exception could not be saved.'
        );
        return;
      }

      res.json({ errors: null, data });
    } catch (error) {
      console.error('[device-security] admin exception failed:', {
        error: error instanceof Error ? error.message : String(error),
      });
      sendSecurityError(
        res,
        500,
        'EXCEPTION_GRANT_FAILED',
        'The shared-device exception could not be saved.'
      );
    }
  });

  return router;
}
