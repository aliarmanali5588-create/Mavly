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

export type ReferralEventKind =
  | 'qualification'
  | 'refund'
  | 'dispute_open'
  | 'dispute_lost'
  | 'dispute_won'
  | 'ignore';

/**
 * Maps the actual Dodo webhook event types documented under
 * https://docs.dodopayments.com/developer-resources/webhooks.
 *
 * Deliberately narrow:
 *   * Only payment.succeeded can create a conversion.
 *   * Only a successful refund reverses one.
 *   * dispute.opened / dispute.challenged hold the reward for review.
 *   * dispute.lost / accepted / expired reverse it.
 *   * dispute.won / cancelled restore it.
 */
export function classifyReferralEvent(eventType: string): ReferralEventKind {
  switch (eventType) {
    case 'payment.succeeded':
      return 'qualification';
    case 'refund.succeeded':
      return 'refund';
    case 'dispute.opened':
    case 'dispute.challenged':
      return 'dispute_open';
    case 'dispute.lost':
    case 'dispute.accepted':
    case 'dispute.expired':
      return 'dispute_lost';
    case 'dispute.won':
    case 'dispute.cancelled':
      return 'dispute_won';
    default:
      return 'ignore';
  }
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
