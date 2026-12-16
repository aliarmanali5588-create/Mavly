/**
 * Referral configuration and the shared slug policy.
 *
 * The SQL migration (016_referrals.sql) enforces the same policy in the
 * database. Keep the two lists in sync when either changes.
 */

export const REFERRAL_REWARD_CREDITS = 100;

export const REFERRAL_SLUG_MIN_LENGTH = 3;
export const REFERRAL_SLUG_MAX_LENGTH = 32;

/**
 * Slugs that would collide with an existing Mavly route, an API segment, a
 * reserved keyword, or a name that could be confused with the product itself.
 * The comparison is case-insensitive because slugs are normalized to lowercase.
 */
export const RESERVED_REFERRAL_SLUGS: ReadonlySet<string> = new Set([
  'api',
  'admin',
  'adminsh',
  'auth',
  'callback',
  'login',
  'logout',
  'signup',
  'register',
  'onboarding',
  'dashboard',
  'settings',
  'billing',
  'credits',
  'credit',
  'pricing',
  'plans',
  'invite',
  'invites',
  'referral',
  'referrals',
  'ref',
  'r',
  'me',
  'help',
  'support',
  'docs',
  'community',
  'templates',
  'template',
  'workspace',
  'workspaces',
  'projects',
  'project',
  'account',
  'accounts',
  'profile',
  'terms',
  'privacy',
  'cookies',
  'cookie-policy',
  'refund-policy',
  'acceptable-use',
  'legal',
  'status',
  'health',
  'checkout',
  'webhook',
  'webhooks',
  'new',
  'user',
  'users',
  'undefined',
  'null',
  'demo',
  'sample',
  'mavly',
  'www',
  'app',
  'static',
  'assets',
  'images',
  'public',
]);

export interface ReferralSlugValidation {
  ok: boolean;
  slug: string;
  code?: string;
  message?: string;
}

export const INVALID_SLUG_MESSAGE =
  'Use 3–32 lowercase letters, numbers or single hyphens. Start and end with a letter or number.';

/**
 * Normalizes and validates a user-supplied referral slug.
 *
 * Normalization is deliberately conservative: surrounding whitespace and case
 * are fixed, but nothing else is silently rewritten. A slug containing spaces,
 * slashes, dots, underscores or non-ASCII characters is rejected instead of
 * being turned into a different slug the user did not ask for.
 */
export function validateReferralSlug(input: unknown): ReferralSlugValidation {
  if (typeof input !== 'string') {
    return {
      ok: false,
      slug: '',
      code: 'INVALID_SLUG',
      message: 'Enter a referral link name.',
    };
  }

  const slug = input.trim().toLowerCase();

  if (!slug) {
    return {
      ok: false,
      slug: '',
      code: 'INVALID_SLUG',
      message: 'Enter a referral link name.',
    };
  }

  if (
    slug.length < REFERRAL_SLUG_MIN_LENGTH ||
    slug.length > REFERRAL_SLUG_MAX_LENGTH
  ) {
    return {
      ok: false,
      slug,
      code: 'INVALID_SLUG',
      message: `The link name must be between ${REFERRAL_SLUG_MIN_LENGTH} and ${REFERRAL_SLUG_MAX_LENGTH} characters.`,
    };
  }

  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(slug)) {
    return {
      ok: false,
      slug,
      code: 'INVALID_SLUG',
      message: INVALID_SLUG_MESSAGE,
    };
  }

  if (slug.includes('--')) {
    return {
      ok: false,
      slug,
      code: 'INVALID_SLUG',
      message: 'Use single hyphens only.',
    };
  }

  if (RESERVED_REFERRAL_SLUGS.has(slug)) {
    return {
      ok: false,
      slug,
      code: 'RESERVED_SLUG',
      message: 'That link name is reserved. Please choose another one.',
    };
  }

  return { ok: true, slug };
}

export interface ReferralConfig {
  /** REFERRAL_REWARDS_ENABLED — enabled by default; set to false to pause the program. */
  rewardsEnabled: boolean;
  /** Fixed business rule: 100 non-expiring credits. Never configurable by a client. */
  rewardCredits: number;
  /** Server-configurable attribution window. Documented default is 30 days. */
  attributionWindowDays: number;
  /** Absolute origin used to build the canonical referral URL. */
  baseUrl: string;
  /** HttpOnly cookie that carries the signed first-touch attribution token. */
  attributionCookieName: string;
  /** HttpOnly cookie used only to derive a privacy-conscious visitor hash. */
  visitorCookieName: string;
  cookieSecure: boolean;
  /** When true, a payment.succeeded event is re-checked against the Dodo API. */
  verifyPaymentWithProvider: boolean;
  /** Per-user slug edits allowed in a rolling hour (also enforced in SQL). */
  slugChangesPerHour: number;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return fallback;
}

function readBoundedInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function resolveAppOrigin(isProd: boolean): string {
  const configured =
    process.env.REFERRAL_BASE_URL?.trim() ||
    process.env.VITE_AUTH_ORIGIN?.trim() ||
    '';
  const fallback = isProd ? 'https://www.mavly.xyz' : 'http://localhost:3000';
  try {
    return new URL(configured || fallback).origin;
  } catch {
    return fallback;
  }
}

export function resolveReferralConfig(isProd: boolean): ReferralConfig {
  const baseUrl = resolveAppOrigin(isProd);
  return {
    rewardsEnabled: readBoolean(process.env.REFERRAL_REWARDS_ENABLED, true),
    rewardCredits: REFERRAL_REWARD_CREDITS,
    attributionWindowDays: readBoundedInteger(
      process.env.REFERRAL_ATTRIBUTION_WINDOW_DAYS,
      30,
      1,
      90
    ),
    baseUrl,
    attributionCookieName:
      process.env.REFERRAL_COOKIE_NAME?.trim() || 'mavly_ref',
    visitorCookieName: 'mavly_vid',
    cookieSecure: baseUrl.startsWith('https://'),
    verifyPaymentWithProvider: readBoolean(
      process.env.REFERRAL_VERIFY_PAYMENT_WITH_PROVIDER,
      false
    ),
    slugChangesPerHour: 10,
  };
}

/** Canonical, shareable URL for a saved slug. */
export function buildReferralUrl(baseUrl: string, slug: string): string {
  const origin = baseUrl.replace(/\/+$/, '');
  return `${origin}/signup?ref=${encodeURIComponent(slug)}`;
}

/** The public URL prefix shown next to the editable slug input. */
export function buildReferralUrlPrefix(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/signup?ref=`;
}
