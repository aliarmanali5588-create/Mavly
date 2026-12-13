import type { Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildReferralUrl,
  type ReferralConfig,
} from './config.ts';
import {
  assessReferralTraffic,
  classifyReferralEvent,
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
 * Every write is delegated to a SECURITY DEFINER function in
 * supabase/migrations/016_referrals.sql. This class only validates input,
 * manages the signed HttpOnly attribution cookie and maps database results to
 * API responses. It never computes eligibility or balances itself.
 */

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
    creditsEarned: number;
  };
  activity: Array<{
    status: 'pending' | 'qualified' | 'reversed';
    email: string | null;
    attributedAt: string;
    qualifiedAt: string | null;
    reversedAt: string | null;
    credits: number;
  }>;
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

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

type ReferralActivityItemStatus = 'pending' | 'qualified' | 'reversed';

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
    message: 'You have changed your link several times. Please wait a few minutes.',
  },
};

export interface TrackClickInput {
  slug: string;
  utm?: Record<string, unknown>;
  landingPath?: string;
}

export class ReferralService {
  constructor(
    private readonly config: ReferralConfig,
    private readonly hmacSecret: string
  ) {}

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
              status !== 'reversed'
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
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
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
          creditsEarned: readNumber(stats.creditsEarned),
        },
        activity,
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

  /** Saves a new public slug; the previous one remains a permanent alias. */
  async saveSlug(
    client: SupabaseClient,
    userId: string,
    rawSlug: unknown
  ): Promise<
    ServiceResult<{ slug: string; previousSlug: string | null; referralUrl: string; aliases: string[] }>
  > {
    // Slug management is intentionally independent of the reward gate: a user
    // can pick their permanent link before the program is switched on. Clicks
    // and claims are still gated, so no attribution happens while disabled.

    if (typeof rawSlug !== 'string') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_SLUG',
        message: 'Enter a referral link name.',
      };
    }

    const result = await this.runRpc(client, 'referral_set_slug', {
      p_user_id: userId,
      p_slug: rawSlug,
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

    // Refresh aliases from the read model so the UI never guesses.
    const me = await this.getMe(client, userId);
    const aliases = me.ok
      ? me.data.aliases
      : [];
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
  ): Promise<ServiceResult<{ tracked: boolean; attributed: boolean }>> {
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

    const result = await this.runRpc(client, 'referral_track_click', {
      p_slug: slug,
      p_visitor_hash: hashVisitorId(this.hmacSecret, visitorId),
      p_user_agent_family: traffic.family,
      p_is_bot: traffic.isBot,
      p_is_suspicious: traffic.isSuspicious,
      p_utm: utm,
      p_landing_path: landingPath,
    });
    if (!result.ok) {
      if (result.code === 'UNKNOWN_REFERRAL') {
        return { ok: true, data: { tracked: false, attributed: false } };
      }
      return result;
    }

    const referralId = asString(result.data.referralId);
    const clickId = asString(result.data.clickId);
    const isBot = result.data.isBot === true;

    if (!referralId || !clickId || isBot) {
      // Automated clients and previews never receive attribution.
      return { ok: true, data: { tracked: true, attributed: false } };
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
        return { ok: true, data: { tracked: true, attributed: false } };
      }
    }

    setAttributionCookie(res, token, {
      name: this.config.attributionCookieName,
      maxAgeSeconds: windowSeconds,
      secure: this.config.cookieSecure,
    });

    return { ok: true, data: { tracked: true, attributed: true } };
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
      // A definitive rejection will never become valid later, so stop
      // carrying the cookie. Transient errors keep it for the next login.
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

    // `blocked` is reported as a generic pending state: risk details are never
    // exposed to the client.
    return {
      ok: true,
      data: {
        claimed,
        status: status === 'blocked' ? 'pending' : status,
      },
    };
  }

  /**
   * Applies a verified Dodo webhook to the referral engine.
   *
   * Qualification only ever creates a reward for the first successful
   * subscription payment. Refunds and lost disputes append a compensating
   * ledger row; a won dispute restores it. All of it is idempotent in SQL.
   */
  async handleProviderEvent(
    admin: SupabaseClient,
    eventType: string,
    data: Record<string, unknown>
  ): Promise<void> {
    if (!this.enabled) return;

    const kind = classifyReferralEvent(eventType);
    if (kind === 'ignore') return;

    const paymentId = asString(data.payment_id);
    const subscriptionId = asString(data.subscription_id);

    const resolved = await this.resolveReferredUser(admin, paymentId, subscriptionId, data);
    if (!resolved) {
      console.warn('[referrals] event could not be linked to a referred user', {
        eventType,
        paymentId,
        subscriptionId,
      });
      return;
    }

    if (kind === 'qualification') {
      if (!paymentId) return;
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
        return;
      }
      const row = asRecord(result);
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
      return;
    }

    if (kind === 'dispute_open') {
      // Hold for review: no balance change, but the event is auditable.
      const { error } = await admin.from('referral_events').insert({
        event_type: 'dispute_opened',
        severity: 'warning',
        referrer_user_id: resolved.referrerUserId,
        referred_user_id: resolved.userId,
        details: {
          paymentId,
          subscriptionId,
          providerEvent: eventType,
        },
      });
      if (error) {
        console.warn('[referrals] dispute audit failed', {
          message: error.message,
        });
      }
      return;
    }

    if (kind === 'refund' || kind === 'dispute_lost') {
      const { data: result, error } = await admin.rpc(
        'referral_reverse_reward',
        {
          p_referred_user_id: resolved.userId,
          p_reason: kind === 'refund' ? 'refund' : 'dispute_lost',
        }
      );
      if (error) {
        console.error('[referrals] reversal failed', {
          message: error.message,
          code: error.code,
        });
        return;
      }
      console.log('[referrals] reward reversal', {
        userId: resolved.userId,
        reversed: asRecord(result).reversed === true,
      });
      return;
    }

    if (kind === 'dispute_won') {
      const { data: result, error } = await admin.rpc('referral_restore_reward', {
        p_referred_user_id: resolved.userId,
        p_reason: 'dispute_won',
      });
      if (error) {
        console.error('[referrals] restore failed', {
          message: error.message,
          code: error.code,
        });
        return;
      }
      console.log('[referrals] reward restore', {
        userId: resolved.userId,
        restored: asRecord(result).restored === true,
      });
    }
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

    // Qualification can also resolve through the recorded payment, which is
    // written before this hook runs.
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

    // Last resort: the server-written checkout metadata. The award function
    // still verifies the stored payment row, so this cannot redirect a reward.
    const metadata = asRecord(data.metadata);
    const metadataUserId = asString(metadata.mavly_user_id);
    if (metadataUserId) {
      return { userId: metadataUserId, referrerUserId: null };
    }

    return null;
  }
}
