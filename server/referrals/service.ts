import type { Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildReferralUrl,
  validateReferralSlug,
  type ReferralConfig,
} from './config.ts';
import {
  assessReferralTraffic,
  classifyReferralEvent,
  extractCountryCode,
  sanitizeUtm,
} from './rules.ts';
import {
  clearAttributionCookie,
  getOrCreateVisitorId,
  hashVisitorId,
  readAttributionCookie,
  setAttributionCookie,
  signReferralAttributionToken,
  verifyReferralAttributionToken,
} from './token.ts';

/**
 * Server-side referral engine.
 *
 * Every write is delegated to SECURITY DEFINER functions in PostgreSQL.
 * This class validates input, manages the signed HttpOnly attribution cookie,
 * runs reconciliation sweeps, and maps database results to API responses.
 */

export type ReferralActivityItemStatus =
  | 'pending'
  | 'qualified'
  | 'reversed'
  | 'ineligible';

export interface ReferralMe {
  referralId: string;
  slug: string | null;
  aliases: string[];
  referredBy: boolean;
  createdAt: string;
  stats: {
    clicks: number;
    visitors: number;
    signups: number;
    pending: number;
    qualified: number;
    reversed: number;
    ineligible: number;
    creditsEarned: number;
  };
  activity: Array<{
    status: ReferralActivityItemStatus;
    email: string | null;
    attributedAt: string;
    qualifiedAt: string | null;
    reversedAt: string | null;
    credits: number;
    plan: string | null;
    purchaseDate: string | null;
    paymentId: string | null;
  }>;
  rewards: Array<{
    id: string;
    credits: number;
    status: string;
    grantedAt: string | null;
    paymentId: string | null;
    referredEmailMasked: string | null;
    plan: string | null;
    expiresAt: string | null;
    permanent: boolean;
  }>;
}

export interface SlugCheckResult {
  slug: string;
  available: boolean;
  owned: boolean;
  active: boolean;
  reason: string;
  message: string;
}

export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string; message: string };

interface RpcJson {
  ok?: boolean;
  error?: string;
  [key: string]: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readNumber(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function isMissingRpcError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === '42883' || error.code === 'PGRST202') return true;
  const msg = (error.message ?? '').toLowerCase();
  return (
    msg.includes('could not find the function') ||
    msg.includes('does not exist')
  );
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

const SLUG_ERRORS: Record<
  string,
  { status: number; code: string; message: string }
> = {
  INVALID_SLUG: {
    status: 400,
    code: 'INVALID_SLUG',
    message:
      'Use 3–32 lowercase letters, numbers or single hyphens. Start and end with a letter or number.',
  },
  RESERVED_SLUG: {
    status: 409,
    code: 'RESERVED_SLUG',
    message: 'That link name is reserved. Please choose another one.',
  },
  SLUG_TAKEN: {
    status: 409,
    code: 'SLUG_TAKEN',
    message: 'That link name is already in use. Please choose another one.',
  },
  RATE_LIMITED: {
    status: 429,
    code: 'RATE_LIMITED',
    message: 'Too many requests right now. Please wait a few minutes.',
  },
};

export interface TrackClickInput {
  slug: string;
  utm?: Record<string, unknown>;
  landingPath?: string;
  countryCode?: string | null;
}

export class ReferralService {
  private readonly config: ReferralConfig;
  private readonly hmacSecret: string;

  constructor(config: ReferralConfig, hmacSecret: string) {
    this.config = config;
    this.hmacSecret = hmacSecret;
  }

  get enabled(): boolean {
    return this.config.rewardsEnabled;
  }

  private async runRpc(
    client: SupabaseClient,
    fn: string,
    args: Record<string, unknown>
  ): Promise<ServiceResult<RpcJson>> {
    const { data, error } = await client.rpc(fn, args);
    if (error) {
      console.error(`[referrals] ${fn} failed`, {
        message: error.message,
        code: error.code,
      });
      return {
        ok: false,
        status: 500,
        code: 'REFERRAL_OPERATION_FAILED',
        message: 'The referral request could not be completed. Please try again.',
      };
    }
    const row = asRecord(data as unknown);
    if (row.ok === false) {
      const code = asString(row.error) ?? 'REFERRAL_OPERATION_FAILED';
      const mapped = SLUG_ERRORS[code];
      return {
        ok: false,
        status: mapped?.status ?? 400,
        code,
        message: mapped?.message ?? 'The referral request was rejected.',
      };
    }
    return { ok: true, data: row };
  }

  /** Dashboard payload for the signed-in user. */
  async getMe(
    client: SupabaseClient,
    userId: string
  ): Promise<ServiceResult<ReferralMe & { enabled: boolean; rewardCredits: number; attributionWindowDays: number; referralUrl: string | null }>> {
    const result = await this.runRpc(client, 'referral_me', {
      p_user_id: userId,
    });
    if (!result.ok) return result;

    const row = result.data;
    const slug = asString(row.slug);
    const stats = asRecord(row.stats);
    const aliases = Array.isArray(row.aliases)
      ? row.aliases.filter((value): value is string => typeof value === 'string')
      : [];
    const activity = Array.isArray(row.activity)
      ? row.activity
          .map((entry) => {
            const item = asRecord(entry);
            const status = asString(item.status);
            if (
              status !== 'pending' &&
              status !== 'qualified' &&
              status !== 'reversed' &&
              status !== 'ineligible'
            ) {
              return null;
            }
            return {
              status: status as ReferralActivityItemStatus,
              email: asString(item.email),
              attributedAt: asString(item.attributedAt) ?? '',
              qualifiedAt: asString(item.qualifiedAt),
              reversedAt: asString(item.reversedAt),
              credits: readNumber(item.credits),
              plan: asString(item.plan),
              purchaseDate: asString(item.purchaseDate),
              paymentId: asString(item.paymentId),
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      : [];
    const rewards = Array.isArray(row.rewards)
      ? row.rewards.map((entry) => {
          const item = asRecord(entry);
          return {
            id: asString(item.id) ?? '',
            credits: readNumber(item.credits),
            status: asString(item.status) ?? 'granted',
            grantedAt: asString(item.grantedAt),
            paymentId: asString(item.paymentId),
            referredEmailMasked: asString(item.referredEmailMasked),
            plan: asString(item.plan),
            expiresAt: asString(item.expiresAt),
            permanent: item.permanent !== false && !asString(item.expiresAt),
          };
        })
      : [];

    return {
      ok: true,
      data: {
        enabled: this.enabled,
        rewardCredits: this.config.rewardCredits,
        attributionWindowDays: this.config.attributionWindowDays,
        referralId: asString(row.referralId) ?? '',
        slug,
        referralUrl: slug ? buildReferralUrl(this.config.baseUrl, slug) : null,
        aliases,
        referredBy: row.referredBy === true,
        createdAt: asString(row.createdAt) ?? '',
        stats: {
          clicks: readNumber(stats.clicks),
          visitors: readNumber(stats.visitors),
          signups: readNumber(stats.signups),
          pending: readNumber(stats.pending),
          qualified: readNumber(stats.qualified),
          reversed: readNumber(stats.reversed),
          ineligible: readNumber(stats.ineligible),
          creditsEarned: readNumber(stats.creditsEarned),
        },
        activity,
        rewards,
      },
    };
  }

  /** Activity list only; the dashboard uses the same read model. */
  async getActivity(
    client: SupabaseClient,
    userId: string
  ): Promise<ServiceResult<ReferralMe['activity']>> {
    const me = await this.getMe(client, userId);
    if (!me.ok) return me;
    return { ok: true, data: me.data.activity };
  }

  /** Checks whether a custom slug is valid and available for this user. */
  async checkSlugAvailability(
    client: SupabaseClient,
    userId: string,
    rawSlug: unknown
  ): Promise<ServiceResult<SlugCheckResult>> {
    const validation = validateReferralSlug(rawSlug);
    if (!validation.ok) {
      const reason = validation.code ?? 'INVALID_SLUG';
      return {
        ok: true,
        data: {
          slug: validation.slug,
          available: false,
          owned: false,
          active: false,
          reason,
          message:
            validation.message ??
            SLUG_ERRORS[reason]?.message ??
            'Enter a valid referral link name.',
        },
      };
    }

    const { data, error } = await client.rpc('referral_check_slug', {
      p_user_id: userId,
      p_slug: validation.slug,
    });

    if (error && isMissingRpcError(error)) {
      const { data: rows, error: queryError } = await client
        .from('referral_links')
        .select('user_id, is_active')
        .eq('slug', validation.slug)
        .limit(1);
      if (queryError) {
        return {
          ok: false,
          status: 500,
          code: 'REFERRAL_OPERATION_FAILED',
          message: 'Availability could not be checked right now.',
        };
      }
      const existing = Array.isArray(rows) ? asRecord(rows[0]) : {};
      const ownerId = asString(existing.user_id);
      if (!ownerId) {
        return {
          ok: true,
          data: {
            slug: validation.slug,
            available: true,
            owned: false,
            active: false,
            reason: 'AVAILABLE',
            message: 'This link name is available.',
          },
        };
      }
      if (ownerId === userId) {
        const active = existing.is_active === true;
        return {
          ok: true,
          data: {
            slug: validation.slug,
            available: true,
            owned: true,
            active,
            reason: active ? 'CURRENT_ACTIVE' : 'OWN_RETIRED_ALIAS',
            message: active
              ? 'This is your current link name.'
              : 'This was one of your previous links — saving will make it active again.',
          },
        };
      }
      return {
        ok: true,
        data: {
          slug: validation.slug,
          available: false,
          owned: false,
          active: false,
          reason: 'SLUG_TAKEN',
          message: 'That link name is already in use. Please choose another one.',
        },
      };
    }

    if (error) {
      return {
        ok: false,
        status: 500,
        code: 'REFERRAL_OPERATION_FAILED',
        message: 'Availability could not be checked right now.',
      };
    }

    const row = asRecord(data);
    const reason = asString(row.reason) ?? 'AVAILABLE';
    const available = row.available === true;
    const owned = row.owned === true;
    const active = row.active === true;
    let message = 'This link name is available.';
    if (reason === 'CURRENT_ACTIVE') {
      message = 'This is your current link name.';
    } else if (reason === 'OWN_RETIRED_ALIAS') {
      message =
        'This was one of your previous links — saving will make it active again.';
    } else if (reason === 'RESERVED_SLUG') {
      message = SLUG_ERRORS.RESERVED_SLUG.message;
    } else if (reason === 'SLUG_TAKEN') {
      message = SLUG_ERRORS.SLUG_TAKEN.message;
    } else if (reason === 'INVALID_SLUG') {
      message = SLUG_ERRORS.INVALID_SLUG.message;
    }

    return {
      ok: true,
      data: {
        slug: asString(row.slug) ?? validation.slug,
        available,
        owned,
        active,
        reason,
        message,
      },
    };
  }

  /** Saves a new public slug; the previous one remains a permanent alias. */
  async saveSlug(
    client: SupabaseClient,
    userId: string,
    rawSlug: unknown
  ): Promise<
    ServiceResult<{ slug: string; previousSlug: string | null; referralUrl: string; aliases: string[] }>
  > {
    if (typeof rawSlug !== 'string') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_SLUG',
        message: 'Enter a referral link name.',
      };
    }

    const check = validateReferralSlug(rawSlug);
    if (!check.ok) {
      const code = check.code ?? 'INVALID_SLUG';
      return {
        ok: false,
        status: SLUG_ERRORS[code]?.status ?? 400,
        code,
        message: check.message ?? SLUG_ERRORS[code]?.message ?? 'Enter a valid referral link name.',
      };
    }

    const result = await this.runRpc(client, 'referral_set_slug', {
      p_user_id: userId,
      p_slug: check.slug,
    });
    if (!result.ok) return result;

    const slug = asString(result.data.slug);
    if (!slug) {
      return {
        ok: false,
        status: 500,
        code: 'SLUG_SAVE_FAILED',
        message: 'The link name could not be saved. Please try again.',
      };
    }

    const me = await this.getMe(client, userId);
    const aliases = me.ok ? me.data.aliases : [];
    const currentSlug = me.ok && me.data.slug ? me.data.slug : slug;

    return {
      ok: true,
      data: {
        slug: currentSlug,
        previousSlug: asString(result.data.previousSlug),
        referralUrl: buildReferralUrl(this.config.baseUrl, currentSlug),
        aliases,
      },
    };
  }

  /**
   * Records a click and, for a genuine browser, sets the signed first-touch
   * attribution cookie. The response never contains a referrer user id.
   */
  async trackClick(
    client: SupabaseClient,
    req: Request,
    res: Response,
    input: TrackClickInput
  ): Promise<ServiceResult<{ tracked: boolean; attributed: boolean; slug?: string }>> {
    if (!this.enabled) {
      return { ok: true, data: { tracked: false, attributed: false } };
    }

    const slug = typeof input.slug === 'string' ? input.slug.trim().toLowerCase() : '';
    if (!SLUG_PATTERN.test(slug) || slug.includes('--')) {
      return { ok: true, data: { tracked: false, attributed: false } };
    }

    const visitorId = getOrCreateVisitorId(req, res, {
      name: this.config.visitorCookieName,
      secure: this.config.cookieSecure,
    });
    const traffic = assessReferralTraffic(req.header('user-agent') ?? null);
    const utm = sanitizeUtm(input.utm);
    const landingPath =
      typeof input.landingPath === 'string' && input.landingPath.startsWith('/')
        ? input.landingPath.slice(0, 300)
        : '/';
    const countryCode =
      asString(input.countryCode) ?? extractCountryCode(req.headers);

    const visitorHash = hashVisitorId(this.hmacSecret, visitorId);
    const baseArgs = {
      p_slug: slug,
      p_visitor_hash: visitorHash,
      p_user_agent_family: traffic.family,
      p_is_bot: traffic.isBot,
      p_is_suspicious: traffic.isSuspicious,
      p_utm: utm,
      p_landing_path: landingPath,
    };

    let rpcRes = await client.rpc('referral_track_click', {
      ...baseArgs,
      p_country_code: countryCode,
    });
    if (rpcRes.error && isMissingRpcError(rpcRes.error)) {
      rpcRes = await client.rpc('referral_track_click', baseArgs);
    }

    if (rpcRes.error) {
      console.error('[referrals] referral_track_click failed', {
        message: rpcRes.error.message,
        code: rpcRes.error.code,
      });
      return {
        ok: false,
        status: 500,
        code: 'REFERRAL_OPERATION_FAILED',
        message: 'The referral click could not be recorded.',
      };
    }

    const row = asRecord(rpcRes.data);
    if (row.ok === false) {
      const code = asString(row.error) ?? 'REFERRAL_OPERATION_FAILED';
      if (code === 'UNKNOWN_REFERRAL') {
        return { ok: true, data: { tracked: false, attributed: false } };
      }
      const mapped = SLUG_ERRORS[code];
      return {
        ok: false,
        status: mapped?.status ?? 400,
        code,
        message: mapped?.message ?? 'The referral click was rejected.',
      };
    }

    const referralId = asString(row.referralId);
    const clickId = asString(row.clickId);
    const isBot = row.isBot === true;
    const resolvedSlug = asString(row.slug) ?? slug;

    if (!referralId || !clickId || isBot) {
      return { ok: true, data: { tracked: true, attributed: false, slug: resolvedSlug } };
    }

    const token = signReferralAttributionToken(
      { referralId, clickId },
      this.hmacSecret
    );
    const windowSeconds = this.config.attributionWindowDays * 24 * 60 * 60;

    // First touch wins. A later click never overwrites an existing cookie.
    const existing = readAttributionCookie(req, this.config.attributionCookieName);
    if (existing) {
      const verified = verifyReferralAttributionToken(existing, this.hmacSecret, {
        maxAgeSeconds: windowSeconds,
      });
      if (verified.ok) {
        return { ok: true, data: { tracked: true, attributed: false, slug: resolvedSlug } };
      }
    }

    setAttributionCookie(res, token, {
      name: this.config.attributionCookieName,
      maxAgeSeconds: windowSeconds,
      secure: this.config.cookieSecure,
    });

    return { ok: true, data: { tracked: true, attributed: true, slug: resolvedSlug } };
  }

  /**
   * Claims the signed cookie for a newly signed-in user. Safe to call on every
   * login: the database keeps the first attribution and ignores later ones.
   */
  async claimAttribution(
    client: SupabaseClient,
    req: Request,
    res: Response,
    userId: string
  ): Promise<ServiceResult<{ claimed: boolean; status: string | null }>> {
    if (!this.enabled) {
      return { ok: true, data: { claimed: false, status: null } };
    }

    const raw = readAttributionCookie(req, this.config.attributionCookieName);
    if (!raw) return { ok: true, data: { claimed: false, status: null } };

    const verified = verifyReferralAttributionToken(raw, this.hmacSecret, {
      maxAgeSeconds: this.config.attributionWindowDays * 24 * 60 * 60,
    });
    if (!verified.ok) {
      clearAttributionCookie(res, {
        name: this.config.attributionCookieName,
        secure: this.config.cookieSecure,
      });
      return { ok: true, data: { claimed: false, status: null } };
    }

    const { data: rawResult, error } = await client.rpc(
      'referral_claim_attribution',
      {
        p_referred_user_id: userId,
        p_referral_id: verified.token.referralId,
        p_click_id: verified.token.clickId,
        p_window_days: this.config.attributionWindowDays,
        p_risk_flags: [],
      }
    );

    if (error) {
      console.error('[referrals] claim failed', {
        message: error.message,
        code: error.code,
      });
      return {
        ok: false,
        status: 500,
        code: 'REFERRAL_OPERATION_FAILED',
        message: 'The referral could not be linked. Please try again.',
      };
    }

    const result = asRecord(rawResult);
    if (result.ok === false) {
      const code = asString(result.error) ?? 'NOT_ELIGIBLE';
      clearAttributionCookie(res, {
        name: this.config.attributionCookieName,
        secure: this.config.cookieSecure,
      });
      return { ok: true, data: { claimed: false, status: code } };
    }

    const claimed = result.claimed === true;
    const status = asString(result.status);

    if (claimed) {
      clearAttributionCookie(res, {
        name: this.config.attributionCookieName,
        secure: this.config.cookieSecure,
      });
    }

    return {
      ok: true,
      data: {
        claimed,
        status: status === 'blocked' ? 'pending' : status,
      },
    };
  }

  /**
   * Applies a verified Dodo payment event to the referral engine.
   *
   * Only payment.succeeded can qualify. The SQL award function checks the
   * stored payment row, so a credit pack, pending, failed or cancelled payment
   * never creates a reward.
   */
  async handleProviderEvent(
    admin: SupabaseClient,
    eventType: string,
    data: Record<string, unknown>
  ): Promise<void> {
    if (!this.enabled) return;

    const kind = classifyReferralEvent(eventType);
    if (kind !== 'qualification') return;

    const paymentId = asString(data.payment_id);
    if (!paymentId) return;

    const subscriptionId = asString(data.subscription_id);
    const resolved = await this.resolveReferredUser(
      admin,
      paymentId,
      subscriptionId,
      data
    );
    if (!resolved) {
      console.warn('[referrals] event could not be linked to a referred user', {
        eventType,
        paymentId,
        subscriptionId,
      });
      return;
    }

    const { data: result, error } = await admin.rpc('referral_award', {
      p_referred_user_id: resolved.userId,
      p_provider_payment_id: paymentId,
      p_credits: this.config.rewardCredits,
    });
    if (error) {
      console.error('[referrals] award failed', {
        paymentId,
        message: error.message,
        code: error.code,
      });
      throw new Error(`referral_award failed: ${error.message}`);
    }

    const row = asRecord(result);
    if (row.ok === false) {
      throw new Error(
        `referral_award rejected: ${asString(row.error) ?? 'UNKNOWN_ERROR'}`
      );
    }
    if (row.awarded === true) {
      console.log('[referrals] reward granted', {
        paymentId,
        referredUserId: resolved.userId,
        credits: this.config.rewardCredits,
      });
    } else {
      console.log('[referrals] reward not granted', {
        paymentId,
        reason: asString(row.reason),
      });
    }
  }

  /**
   * Safely reconciles a single user's pending attribution against recorded
   * verified subscription payments. Never throws on missing migration RPCs or
   * non-qualifying accounts; designed to be safe in all checkout, billing sync,
   * and subscription webhook paths.
   */
  async reconcileUser(
    admin: SupabaseClient,
    referredUserId: string
  ): Promise<{ awarded: boolean; reason: string | null }> {
    if (!this.enabled || !referredUserId) {
      return { awarded: false, reason: null };
    }

    const { data, error } = await admin.rpc('referral_reconcile_user', {
      p_referred_user_id: referredUserId,
    });
    if (error) {
      if (!isMissingRpcError(error)) {
        console.warn('[referrals] reconcileUser failed', {
          referredUserId,
          message: error.message,
          code: error.code,
        });
      }
      return { awarded: false, reason: null };
    }

    const row = asRecord(data);
    if (row.awarded === true) {
      console.log('[referrals] reconciled reward granted', {
        referredUserId,
        paymentId: asString(row.paymentId),
        plan: asString(row.plan),
        credits: this.config.rewardCredits,
      });
    }
    return {
      awarded: row.awarded === true,
      reason: asString(row.reason),
    };
  }

  /** Reconciles pending attributions for one referrer (safe on dashboard load). */
  async reconcileForReferrer(
    admin: SupabaseClient,
    referrerUserId: string,
    limit = 50
  ): Promise<{ checked: number; awarded: number }> {
    if (!this.enabled || !referrerUserId) {
      return { checked: 0, awarded: 0 };
    }
    const { data, error } = await admin.rpc('referral_reconcile_for_referrer', {
      p_referrer_user_id: referrerUserId,
      p_limit: limit,
    });
    if (error) {
      if (!isMissingRpcError(error)) {
        console.warn('[referrals] reconcileForReferrer failed', {
          referrerUserId,
          message: error.message,
          code: error.code,
        });
      }
      return { checked: 0, awarded: 0 };
    }
    const row = asRecord(data);
    return {
      checked: readNumber(row.checked),
      awarded: readNumber(row.awarded),
    };
  }

  /** System-wide batch reconciliation for historical pending referrals. */
  async reconcilePending(
    admin: SupabaseClient,
    limit = 100
  ): Promise<{
    checked: number;
    awarded: number;
    details: Array<Record<string, unknown>>;
  }> {
    if (!this.enabled) {
      return { checked: 0, awarded: 0, details: [] };
    }
    const { data, error } = await admin.rpc('referral_reconcile_pending', {
      p_limit: limit,
    });
    if (error) {
      if (!isMissingRpcError(error)) {
        console.warn('[referrals] reconcilePending failed', {
          message: error.message,
          code: error.code,
        });
      }
      return { checked: 0, awarded: 0, details: [] };
    }
    const row = asRecord(data);
    return {
      checked: readNumber(row.checked),
      awarded: readNumber(row.awarded),
      details: Array.isArray(row.details) ? row.details.map(asRecord) : [],
    };
  }

  private async resolveReferredUser(
    admin: SupabaseClient,
    paymentId: string | null,
    subscriptionId: string | null,
    data: Record<string, unknown>
  ): Promise<{
    userId: string;
    referrerUserId: string | null;
  } | null> {
    if (paymentId) {
      const { data: rewards } = await admin
        .from('referral_rewards')
        .select('referred_user_id, referrer_user_id')
        .eq('provider_payment_id', paymentId)
        .limit(1);
      const row = Array.isArray(rewards) ? asRecord(rewards[0]) : {};
      const userId = asString(row.referred_user_id);
      if (userId) {
        return { userId, referrerUserId: asString(row.referrer_user_id) };
      }
    }

    if (subscriptionId) {
      const { data: rewards } = await admin
        .from('referral_rewards')
        .select('referred_user_id, referrer_user_id')
        .eq('provider_subscription_id', subscriptionId)
        .limit(1);
      const row = Array.isArray(rewards) ? asRecord(rewards[0]) : {};
      const userId = asString(row.referred_user_id);
      if (userId) {
        return { userId, referrerUserId: asString(row.referrer_user_id) };
      }
    }

    if (paymentId) {
      const { data: payment } = await admin
        .from('mavly_payments')
        .select('user_id, provider_subscription_id')
        .eq('provider_payment_id', paymentId)
        .maybeSingle();
      const userId = asString(asRecord(payment).user_id);
      if (userId) {
        return { userId, referrerUserId: null };
      }
    }

    const sessionKeys = [
      asString(data.checkout_session_id),
      paymentId,
    ].filter((value): value is string => Boolean(value));

    for (const key of sessionKeys) {
      const { data: session } = await admin
        .from('mavly_checkout_sessions')
        .select('mavly_user_id')
        .eq('provider_session_id', key)
        .order('created_at', { ascending: false })
        .limit(1);
      const sessionUser = Array.isArray(session)
        ? asString(asRecord(session[0]).mavly_user_id)
        : null;
      if (sessionUser) {
        return { userId: sessionUser, referrerUserId: null };
      }
    }

    if (subscriptionId) {
      const { data: subscription } = await admin
        .from('mavly_subscriptions')
        .select('user_id')
        .eq('provider_subscription_id', subscriptionId)
        .maybeSingle();
      const subUser = asString(asRecord(subscription).user_id);
      if (subUser) {
        return { userId: subUser, referrerUserId: null };
      }
    }

    const metadata = asRecord(data.metadata);
    const metadataUserId = asString(metadata.mavly_user_id);
    if (metadataUserId) {
      return { userId: metadataUserId, referrerUserId: null };
    }

    return null;
  }
}
