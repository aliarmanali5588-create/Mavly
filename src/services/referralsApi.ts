import { requestTotalumApi } from './totalumApi';

/**
 * Browser client for the referral API.
 *
 * The browser never sends a referrer id or a credit amount. It sends a public
 * slug (to track a click) or nothing at all (to read the signed cookie server
 * side). All eligibility and balances live on the server.
 */

export interface ReferralActivityItem {
  status: 'pending' | 'qualified' | 'reversed';
  email: string | null;
  attributedAt: string;
  qualifiedAt: string | null;
  reversedAt: string | null;
  credits: number;
}

export interface ReferralReward {
  id: string;
  credits: number;
  status: string;
  grantedAt: string | null;
  paymentId: string | null;
  referredEmailMasked: string | null;
}

export interface ReferralStats {
  clicks: number;
  /** Distinct non-bot visitors behind those clicks. */
  visitors: number;
  signups: number;
  pending: number;
  qualified: number;
  reversed: number;
  creditsEarned: number;
}

export interface ReferralProfile {
  enabled: boolean;
  rewardCredits: number;
  attributionWindowDays: number;
  referralId: string;
  slug: string | null;
  referralUrl: string | null;
  aliases: string[];
  referredBy: boolean;
  createdAt: string;
  stats: ReferralStats;
  activity: ReferralActivityItem[];
  rewards: ReferralReward[];
}

export interface SavedReferralLink {
  slug: string;
  previousSlug: string | null;
  referralUrl: string;
  aliases: string[];
}

export interface ReferralClickResult {
  tracked: boolean;
  attributed: boolean;
}

export interface ReferralClaimResult {
  claimed: boolean;
  status: string | null;
}

export function fetchReferralProfile(
  accessToken: string
): Promise<ReferralProfile> {
  return requestTotalumApi<ReferralProfile>('/api/referrals/me', accessToken);
}

export function fetchReferralActivity(
  accessToken: string
): Promise<ReferralActivityItem[]> {
  return requestTotalumApi<{ activity: ReferralActivityItem[] }>(
    '/api/referrals/activity',
    accessToken
  ).then((result) => (Array.isArray(result.activity) ? result.activity : []));
}

export function saveReferralSlug(
  accessToken: string,
  slug: string
): Promise<SavedReferralLink> {
  return requestTotalumApi<SavedReferralLink>('/api/referrals/link', accessToken, {
    method: 'PATCH',
    body: { slug },
  });
}

/** Called by the landing page when `?ref=<slug>` is present. */
export function trackReferralClick(input: {
  slug: string;
  path?: string;
  utm?: Record<string, string>;
}): Promise<ReferralClickResult> {
  return requestTotalumApi<ReferralClickResult>('/api/referrals/click', null, {
    method: 'POST',
    body: {
      slug: input.slug,
      path: input.path ?? '/',
      utm: input.utm ?? {},
    },
  });
}

/** Claims the server-signed first-touch cookie for the signed-in user. */
export function claimReferralAttribution(
  accessToken: string
): Promise<ReferralClaimResult> {
  return requestTotalumApi<ReferralClaimResult>('/api/referrals/claim', accessToken, {
    method: 'POST',
  });
}
