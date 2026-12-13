import { useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  claimReferralAttribution,
  trackReferralClick,
} from '../../services/referralsApi';

const UTM_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
] as const;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

/**
 * Records a referral click once per page load when the URL carries `?ref=`.
 *
 * The slug is a public value, never a referrer id. The server resolves it,
 * rejects bots, and returns an HttpOnly cookie that cannot be forged by the
 * browser or read by client JavaScript.
 */
export function ReferralClickTracker(): null {
  const trackedRef = useRef(false);

  useEffect(() => {
    if (trackedRef.current) return;
    trackedRef.current = true;

    if (typeof window === 'undefined') return;

    const params = new URLSearchParams(window.location.search);
    const slug = (params.get('ref') ?? '').trim().toLowerCase();
    if (!SLUG_PATTERN.test(slug) || slug.includes('--')) return;

    const utm: Record<string, string> = {};
    for (const key of UTM_KEYS) {
      const value = params.get(key);
      if (value) utm[key] = value;
    }

    void trackReferralClick({
      slug,
      path: window.location.pathname || '/',
      utm,
    })
      .catch(() => {
        // A failed click never blocks the page. The next visit can retry.
      })
      .finally(() => {
        // Drop `ref` from the visible URL so refreshing the dashboard does not
        // look like a new click. Campaign parameters are left untouched.
        if (!params.has('ref')) return;
        params.delete('ref');
        const query = params.toString();
        const next = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
        window.history.replaceState(window.history.state, '', next);
      });
  }, []);

  return null;
}

/**
 * Claims first-touch attribution for the signed-in account.
 *
 * Runs after authentication (including an OAuth callback) and is safe on every
 * login: the server keeps the first attribution and ignores later ones. It
 * never shows a risk reason and never blocks the app.
 */
export function ReferralClaimer(): null {
  const { accessToken, status } = useAuth();
  const claimedTokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (status !== 'authenticated' || !accessToken) return;
    if (claimedTokenRef.current === accessToken) return;
    claimedTokenRef.current = accessToken;

    void claimReferralAttribution(accessToken)
      .then((result) => {
        if (result.claimed) {
          window.dispatchEvent(new CustomEvent('mavly:referral-claimed'));
        }
      })
      .catch(() => {
        // Attribution is best-effort; the next session can retry with the
        // still-present cookie.
        claimedTokenRef.current = null;
      });
  }, [accessToken, status]);

  return null;
}
