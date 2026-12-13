import type { ReferralActivityItem } from './referralsApi';

/**
 * Pure helpers behind the invite page.
 *
 * Keeping them here means the browser UI and its tests share the same rules,
 * and the page never builds a referral URL or a status label inline.
 */

export const REFERRAL_SLUG_MIN_LENGTH = 3;
export const REFERRAL_SLUG_MAX_LENGTH = 32;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

export interface ReferralDraftValidation {
  ok: boolean;
  slug: string;
  message: string | null;
}

/** Client-side pre-check; the server remains the source of truth. */
export function validateReferralDraft(input: string): ReferralDraftValidation {
  const slug = input.trim().toLowerCase();

  if (!slug) {
    return { ok: false, slug: '', message: 'Enter a referral link name.' };
  }
  if (
    slug.length < REFERRAL_SLUG_MIN_LENGTH ||
    slug.length > REFERRAL_SLUG_MAX_LENGTH
  ) {
    return {
      ok: false,
      slug,
      message: `Use between ${REFERRAL_SLUG_MIN_LENGTH} and ${REFERRAL_SLUG_MAX_LENGTH} characters.`,
    };
  }
  if (!SLUG_PATTERN.test(slug)) {
    return {
      ok: false,
      slug,
      message:
        'Use lowercase letters, numbers or single hyphens. Start and end with a letter or number.',
    };
  }
  if (slug.includes('--')) {
    return { ok: false, slug, message: 'Use single hyphens only.' };
  }
  return { ok: true, slug, message: null };
}

/**
 * Builds the URL preview from the origin of the saved link. The saved link is
 * the canonical source of the origin, so a preview can never point at a
 * different host than the real share link.
 */
export function buildReferralPreviewUrl(
  savedUrl: string | null,
  slug: string
): string {
  const normalized = slug.trim().toLowerCase();
  if (!savedUrl || !normalized) return '';
  try {
    const origin = new URL(savedUrl).origin;
    return `${origin}/?ref=${encodeURIComponent(normalized)}`;
  } catch {
    return '';
  }
}

export function referralStatusLabel(
  status: ReferralActivityItem['status']
): string {
  switch (status) {
    case 'qualified':
      return 'Reward granted';
    case 'reversed':
      return 'Reversed';
    default:
      return 'Awaiting first payment';
  }
}

/**
 * One-line receipt for an activity row. Signup alone never shows a reward, so
 * a pending row is explicit that no credits have been granted yet.
 */
export function referralActivityDetail(item: ReferralActivityItem): string {
  const parts = [`Signed up ${formatReferralDate(item.attributedAt)}`];

  if (item.status === 'qualified' && item.qualifiedAt) {
    parts.push(`Reward ${formatReferralDate(item.qualifiedAt)}`);
  } else if (item.status === 'reversed' && item.reversedAt) {
    parts.push(`Reversed ${formatReferralDate(item.reversedAt)}`);
  } else if (item.status === 'pending') {
    parts.push('No credits yet');
  }

  return parts.join(' · ');
}

export function formatReferralDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}
