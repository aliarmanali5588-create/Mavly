/**
 * Pure referral business rules. These functions have no database or network
 * dependencies, which keeps them directly testable and keeps the server routes
 * from re-implementing eligibility logic.
 */

export const ELIGIBLE_REFERRAL_PLANS = [
  'starter',
  'pro',
  'agency',
  'custom',
] as const;

export type ReferralEligiblePlan = (typeof ELIGIBLE_REFERRAL_PLANS)[number];

/** Normalizes the stored plan forms ("Starter", "starter", "Custom"). */
export function normalizeEligiblePlan(value: unknown): ReferralEligiblePlan | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return (ELIGIBLE_REFERRAL_PLANS as readonly string[]).includes(normalized)
    ? (normalized as ReferralEligiblePlan)
    : null;
}

export function isEligibleReferralPlan(value: unknown): boolean {
  return normalizeEligiblePlan(value) !== null;
}

export interface ReferralQualificationInput {
  eventType: string;
  paymentStatus: string | null;
  paymentId: string | null;
  subscriptionId: string | null;
  amountMinor: number | null;
  plan: string | null;
  userId: string | null;
  isCreditPack?: boolean;
}

export interface RuleResult {
  eligible: boolean;
  reason: string;
}

/**
 * A referral conversion requires a verified, successful subscription payment.
 * Signup, renewal and plan changes never reach this function as eligible:
 * the caller only invokes it for payment.succeeded, and the database enforces
 * one conversion per referred user, so renewals cannot create a second award.
 */
export function evaluateReferralQualification(
  input: ReferralQualificationInput
): RuleResult {
  if (input.eventType !== 'payment.succeeded') {
    return { eligible: false, reason: 'NOT_A_SUCCESSFUL_PAYMENT_EVENT' };
  }
  if (input.paymentStatus !== 'succeeded') {
    return { eligible: false, reason: 'PAYMENT_NOT_VERIFIED' };
  }
  if (!input.paymentId) {
    return { eligible: false, reason: 'MISSING_PAYMENT_REFERENCE' };
  }
  if (!input.subscriptionId) {
    return { eligible: false, reason: 'NOT_A_SUBSCRIPTION_PAYMENT' };
  }
  if (input.isCreditPack === true) {
    return { eligible: false, reason: 'CREDIT_PACK_PAYMENT' };
  }
  if (input.amountMinor === null || input.amountMinor <= 0) {
    return { eligible: false, reason: 'ZERO_OR_INVALID_AMOUNT' };
  }
  if (!input.userId) {
    return { eligible: false, reason: 'UNRESOLVED_MAVLY_USER' };
  }
  if (!normalizeEligiblePlan(input.plan)) {
    return { eligible: false, reason: 'PLAN_NOT_ELIGIBLE' };
  }
  return { eligible: true, reason: 'ELIGIBLE_PAID_SUBSCRIPTION' };
}

export type ReferralEventKind = 'qualification' | 'ignore';

/**
 * Maps the actual Dodo webhook event types documented under
 * https://docs.dodopayments.com/developer-resources/webhooks.
 *
 * Only payment.succeeded can create a conversion. Refunds, disputes,
 * cancellations, renewals and plan changes never change a referral bonus:
 * awarded credits are permanent.
 */
export function classifyReferralEvent(eventType: string): ReferralEventKind {
  return eventType === 'payment.succeeded' ? 'qualification' : 'ignore';
}

const BOT_PATTERN =
  /bot|crawler|spider|scrapy|headless|phantom|selenium|puppeteer|playwright|preview|facebookexternalhit|slackbot|twitterbot|linkedinbot|discordbot|whatsapp|telegrambot/i;

export interface TrafficAssessment {
  isBot: boolean;
  isSuspicious: boolean;
  family: string;
}

/**
 * Classifies a click for statistics. A link-preview crawler or an automated
 * client must not inflate "unique visitors" or look like a genuine referral.
 * The IP address is intentionally not used here.
 */
export function assessReferralTraffic(userAgent: string | null): TrafficAssessment {
  const ua = (userAgent ?? '').trim();
  if (!ua) {
    return { isBot: true, isSuspicious: true, family: 'unknown' };
  }

  const isBot = BOT_PATTERN.test(ua);
  const family = /iphone|ipad|android|mobile/i.test(ua)
    ? 'mobile'
    : /macintosh|mac os/i.test(ua)
      ? 'mac'
      : /windows/i.test(ua)
        ? 'windows'
        : /linux/i.test(ua)
          ? 'linux'
          : 'other';

  return { isBot, isSuspicious: isBot, family };
}

const UTM_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
] as const;

/** Keeps only short, plain campaign values. Never stores arbitrary payloads. */
export function sanitizeUtm(input: unknown): Record<string, string> {
  const row =
    input && typeof input === 'object'
      ? (input as Record<string, unknown>)
      : {};
  const result: Record<string, string> = {};
  for (const key of UTM_KEYS) {
    const value = row[key];
    if (typeof value !== 'string') continue;
    const trimmed = value.trim().slice(0, 120);
    if (!trimmed) continue;
    if (!/^[A-Za-z0-9._~+\-/ ]+$/.test(trimmed)) continue;
    result[key] = trimmed;
  }
  return result;
}

/** Reads broad ISO country code from CDN headers when present (never raw IP). */
export function extractCountryCode(
  headers: Record<string, string | string[] | undefined> | undefined
): string | null {
  if (!headers) return null;
  const raw = headers['x-vercel-ip-country'] ?? headers['cf-ipcountry'];
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (typeof candidate !== 'string') return null;
  const code = candidate.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX' || code === 'T1') {
    return null;
  }
  return code;
}
