import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  BadgeCheck,
  Check,
  Coins,
  Copy,
  Link2,
  Loader2,
  MousePointerClick,
  RefreshCw,
  Share2,
  UserPlus,
  Users,
} from 'lucide-react';
import { MavlyButton } from '../MavlyButton';
import { useAuth } from '../../context/AuthContext';
import {
  fetchReferralProfile,
  saveReferralSlug,
  type ReferralActivityItem,
  type ReferralProfile,
} from '../../services/referralsApi';
import {
  buildReferralPreviewUrl,
  formatReferralDate,
  referralActivityDetail,
  referralStatusLabel,
  validateReferralDraft,
} from '../../services/referralLink';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const REFERRAL_STAGES = [
  {
    step: '01',
    title: 'Share your link',
    description:
      'Send your personal Mavly link to designers, founders, or teammates.',
  },
  {
    step: '02',
    title: 'Your friend signs up',
    description:
      'They create a Mavly account and start building. Signing up alone does not earn credits.',
  },
  {
    step: '03',
    title: 'Their first paid plan',
    description:
      'When their first paid subscription payment is verified by Dodo, you earn 100 permanent credits. The plan price does not change the reward.',
  },
] as const;

function statusClasses(status: ReferralActivityItem['status']): string {
  switch (status) {
    case 'qualified':
      return 'bg-[var(--color-accent-tint)] text-[var(--color-accent)]';
    case 'reversed':
      return 'bg-[var(--color-warning-bg)] text-[var(--color-warning)]';
    default:
      return 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)]';
  }
}

export const DashboardInvitePage: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const { accessToken, status } = useAuth();

  const [profile, setProfile] = useState<ReferralProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [slugDraft, setSlugDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);
  const earnedRef = useRef<number | null>(null);
  const requestIdRef = useRef(0);

  const loadProfile = useCallback(async () => {
    if (!accessToken || status !== 'authenticated') {
      setLoading(false);
      return;
    }
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const next = await fetchReferralProfile(accessToken);
      if (requestId !== requestIdRef.current) return;
      setProfile(next);
      setSlugDraft(next.slug ?? '');
      setLoadError(null);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Referral details could not be loaded.'
      );
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [accessToken, status]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  // Refresh when the tab regains focus, and again after a referred friend's
  // payment is applied. This keeps the credits widget in step without a
  // re-login.
  useEffect(() => {
    const onFocus = () => void loadProfile();
    const onClaimed = () => void loadProfile();
    window.addEventListener('focus', onFocus);
    window.addEventListener('mavly:referral-claimed', onClaimed);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('mavly:referral-claimed', onClaimed);
    };
  }, [loadProfile]);

  useEffect(() => {
    if (!profile) return;
    const earned = profile.stats.creditsEarned;
    if (earnedRef.current !== null && earned > earnedRef.current) {
      window.dispatchEvent(new CustomEvent('mavly:credits-updated'));
    }
    earnedRef.current = earned;
  }, [profile]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const notify = useCallback((message: string, copiedState = false) => {
    setCopied(copiedState);
    setFeedback(message);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      setFeedback(null);
      timerRef.current = null;
    }, 2800);
  }, []);

  const enabled = profile?.enabled === true;
  const savedSlug = profile?.slug ?? null;
  const normalizedDraft = slugDraft.trim().toLowerCase();
  const draftValidation = validateReferralDraft(slugDraft);
  const draftError = slugDraft.length > 0 ? draftValidation.message : null;
  const dirty = Boolean(normalizedDraft) && savedSlug !== normalizedDraft;
  const shareUrl = profile?.referralUrl ?? null;
  const bonusRewards = useMemo(
    () => (profile?.rewards ?? []).filter((reward) => reward.status === 'granted'),
    [profile]
  );

  const previewUrl = useMemo(
    () => buildReferralPreviewUrl(profile?.referralUrl ?? null, normalizedDraft),
    [normalizedDraft, profile]
  );

  const handleSave = async () => {
    if (!accessToken || !enabled || !dirty || saving) return;
    if (!draftValidation.ok) {
      setSaveError(draftValidation.message);
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);
    try {
      const saved = await saveReferralSlug(accessToken, normalizedDraft);
      setProfile((current) =>
        current
          ? {
              ...current,
              slug: saved.slug,
              referralUrl: saved.referralUrl,
              aliases: saved.aliases,
            }
          : current
      );
      setSlugDraft(saved.slug);
      setSaveNotice('Link saved. Your previous link still works.');
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'The link could not be saved.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!shareUrl || !enabled) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(shareUrl);
      notify('Referral link copied.', true);
    } catch {
      notify('Copy failed — select the link and copy it manually.');
    }
  };

  const handleShare = async () => {
    if (!shareUrl || !enabled) return;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: 'Mavly — Turn your ideas into websites',
          text: 'Build structured websites from natural language prompts with Mavly.',
          url: shareUrl,
        });
        notify('Share sheet opened.');
        return;
      } catch {
        // Fall back to copy when the user cancels or sharing fails.
      }
    }
    await handleCopy();
  };

  const supportsWebShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  if (loading && !profile) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10">
        <div className="flex items-center gap-2 text-[14px] text-[var(--color-text-secondary)]">
          <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
          <span>Loading your referral details…</span>
        </div>
      </div>
    );
  }

  if (loadError && !profile) {
    return (
      <div className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10">
        <div
          role="alert"
          className="rounded-2xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-5"
        >
          <div className="flex items-start gap-2 text-[13.5px] text-[var(--color-danger)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
            <span>{loadError}</span>
          </div>
          <div className="mt-4">
            <MavlyButton
              variant="secondary"
              size="sm"
              onClick={() => void loadProfile()}
            >
              <RefreshCw className="h-4 w-4" strokeWidth={2} />
              <span>Try again</span>
            </MavlyButton>
          </div>
        </div>
      </div>
    );
  }

  const stats = profile?.stats;

  return (
    <div className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10">
      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.32, ease: easeMinimal }}
        className="border-b border-[var(--color-divider)] pb-6"
      >
        <p className="text-[11.5px] font-medium tracking-[0.08em] uppercase text-[var(--color-accent)]">
          Referrals
        </p>
        <h1 className="mt-2 text-[24px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[28px]">
          Invite friends. Earn Mavly credits.
        </h1>
        <p className="mt-1.5 max-w-[640px] text-[14.5px] leading-[1.55] text-[var(--color-text-secondary)]">
          You earn {profile?.rewardCredits ?? 100} non-expiring credits when a
          friend you referred pays for their first subscription. Signing up
          alone does not earn credits.
        </p>
      </motion.div>

      {!enabled && (
        <div
          role="status"
          className="mt-6 rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-4 py-3 text-[13px] leading-[1.5] text-[var(--color-warning)]"
        >
          Referral tracking and rewards are not active yet. Your link and stats
          will start working as soon as the referral program is enabled on the
          server.
        </div>
      )}

      {loadError && profile && (
        <div
          role="alert"
          className="mt-6 flex items-center justify-between gap-3 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-[13px] text-[var(--color-danger)]"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadProfile()}
            className="shrink-0 font-medium underline underline-offset-2"
          >
            Retry
          </button>
        </div>
      )}

      {/* Referral link */}
      <motion.section
        aria-labelledby="referral-link-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.34, delay: 0.05, ease: easeMinimal }}
        className="mt-7 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 sm:p-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h2
                id="referral-link-heading"
                className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
              >
                Your referral link
              </h2>
              <span className="rounded-md bg-[var(--color-accent-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent)]">
                {profile?.rewardCredits ?? 100} credits per friend
              </span>
            </div>
            <p className="mt-1 text-[13.5px] text-[var(--color-text-muted)]">
              Choose a memorable link. Old links keep working forever.
            </p>
          </div>
        </div>

        <div className="mt-5">
          <label
            htmlFor="referral-slug"
            className="text-[12px] font-medium text-[var(--color-text-secondary)]"
          >
            Link name
          </label>
          <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-start">
            <div className="flex min-w-0 flex-1 items-stretch overflow-hidden rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-background)] focus-within:border-[var(--color-accent)]">
              <span className="flex items-center gap-1 border-r border-[var(--color-divider)] px-3 text-[12.5px] text-[var(--color-text-muted)]">
                <Link2 className="h-3.5 w-3.5" strokeWidth={1.9} />
                <span className="hidden sm:inline">/signup?ref=</span>
              </span>
              <input
                id="referral-slug"
                type="text"
                value={slugDraft}
                onChange={(event) => {
                  setSlugDraft(event.target.value.toLowerCase());
                  setSaveError(null);
                  setSaveNotice(null);
                }}
                onFocus={(event) => event.currentTarget.select()}
                disabled={saving}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={32}
                placeholder="your-name"
                aria-invalid={Boolean(draftError)}
                className="h-11 min-w-0 flex-1 bg-transparent px-3 text-[14px] font-medium text-[var(--color-text-primary)] focus:outline-none disabled:opacity-70"
              />
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <MavlyButton
                variant="secondary"
                size="md"
                onClick={() => void handleSave()}
                disabled={!dirty || saving || Boolean(draftError)}
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                ) : (
                  <Check className="h-4 w-4" strokeWidth={2} />
                )}
                <span>{saving ? 'Saving' : 'Save link'}</span>
              </MavlyButton>
              <MavlyButton
                variant="primary"
                size="md"
                onClick={() => void handleCopy()}
                disabled={!enabled || !shareUrl}
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4" strokeWidth={2} />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" strokeWidth={1.85} />
                    <span>Copy link</span>
                  </>
                )}
              </MavlyButton>
              {supportsWebShare && (
                <MavlyButton
                  variant="secondary"
                  size="md"
                  onClick={() => void handleShare()}
                  disabled={!enabled || !shareUrl}
                >
                  <Share2 className="h-4 w-4" strokeWidth={1.85} />
                  <span>Share</span>
                </MavlyButton>
              )}
            </div>
          </div>

          {draftError && (
            <p className="mt-2 text-[12.5px] text-[var(--color-danger)]">
              {draftError}
            </p>
          )}
          {saveError && (
            <p className="mt-2 text-[12.5px] text-[var(--color-danger)]">
              {saveError}
            </p>
          )}
          {saveNotice && (
            <p
              role="status"
              className="mt-2 text-[12.5px] font-medium text-[var(--color-accent)]"
            >
              {saveNotice}
            </p>
          )}

          <div className="mt-4">
            <p className="text-[12px] font-medium text-[var(--color-text-secondary)]">
              Shareable URL
            </p>
            <input
              type="text"
              readOnly
              value={previewUrl || 'Save a link name to generate your URL.'}
              onFocus={(event) => event.currentTarget.select()}
              aria-label="Shareable referral URL"
              className="mt-1.5 h-10 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 text-[13px] text-[var(--color-text-primary)] focus:border-[var(--color-accent)] focus:outline-none"
            />
          </div>

          {profile && profile.aliases.length > 0 && (
            <div className="mt-4">
              <p className="text-[12px] font-medium text-[var(--color-text-secondary)]">
                Previous links (still active)
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {profile.aliases.map((alias) => (
                  <span
                    key={alias}
                    className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2 py-0.5 text-[11.5px] text-[var(--color-text-muted)]"
                  >
                    ?ref={alias}
                  </span>
                ))}
              </div>
            </div>
          )}

          {feedback && (
            <p
              role="status"
              className="mt-3 text-[12.5px] font-medium text-[var(--color-accent)]"
            >
              {feedback}
            </p>
          )}
        </div>
      </motion.section>

      {/* Stats */}
      <motion.section
        aria-label="Referral statistics"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.34, delay: 0.08, ease: easeMinimal }}
        className="mt-7 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5"
      >
        {[
          {
            label: 'Link clicks',
            value: stats?.clicks ?? 0,
            icon: MousePointerClick,
          },
          {
            label: 'Pending referrals',
            value: stats?.pending ?? 0,
            icon: UserPlus,
          },
          {
            label: 'Completed referrals',
            value: stats?.qualified ?? 0,
            icon: BadgeCheck,
          },
          {
            label: 'Bonus credits earned',
            value: stats?.creditsEarned ?? 0,
            icon: Coins,
          },
          {
            label: 'Friends joined',
            value: stats?.signups ?? 0,
            icon: Users,
          },
        ].map((item) => (
          <div
            key={item.label}
            className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
          >
            <div className="flex items-center gap-1.5 text-[var(--color-text-muted)]">
              <item.icon className="h-3.5 w-3.5" strokeWidth={1.9} />
              <span className="text-[11.5px] font-medium uppercase tracking-[0.06em]">
                {item.label}
              </span>
            </div>
            <p className="mt-2 text-[24px] font-semibold leading-none tracking-[-0.02em] text-[var(--color-text-primary)] tabular-nums">
              {item.value}
            </p>
          </div>
        ))}
      </motion.section>

      {/* How it works */}
      <motion.section
        aria-labelledby="referral-process-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.34, delay: 0.1, ease: easeMinimal }}
        className="mt-7"
      >
        <h2
          id="referral-process-heading"
          className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
        >
          How referrals work
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          {REFERRAL_STAGES.map((item) => (
            <div
              key={item.step}
              className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5"
            >
              <span className="text-[12px] font-semibold tracking-[0.06em] text-[var(--color-accent)] tabular-nums">
                {item.step}
              </span>
              <h3 className="mt-3 text-[15px] font-semibold text-[var(--color-text-primary)]">
                {item.title}
              </h3>
              <p className="mt-1.5 text-[13.5px] leading-[1.55] text-[var(--color-text-secondary)]">
                {item.description}
              </p>
            </div>
          ))}
        </div>

        <p className="mt-3 text-[12.5px] leading-[1.55] text-[var(--color-text-muted)]">
          One reward per referred account. Renewals, upgrades, credit pack
          purchases and free accounts never qualify. Referral credits never
          expire and are kept separate from subscription and purchased credits.
        </p>
      </motion.section>

      {/* Referral bonus credit history */}
      <motion.section
        aria-labelledby="referral-bonus-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.34, delay: 0.11, ease: easeMinimal }}
        className="mt-7 overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]"
      >
        <div className="border-b border-[var(--color-divider)] px-4 py-4 sm:px-6">
          <h2
            id="referral-bonus-heading"
            className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
          >
            Referral bonus transaction history
          </h2>
          <p className="mt-1 text-[12.5px] text-[var(--color-text-muted)]">
            Each row is a permanent 100-credit reward recorded in your credit
            ledger. Pending referrals do not appear here.
          </p>
        </div>

        {bonusRewards.length === 0 ? (
          <div className="px-6 py-8 text-center text-[13.5px] text-[var(--color-text-muted)]">
            No referral bonus credits recorded yet.
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-divider)]">
            {bonusRewards.map((reward) => (
              <li
                key={reward.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6"
              >
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-medium text-[var(--color-text-primary)]">
                    {reward.referredEmailMasked ?? 'Referred account'}
                  </p>
                  <p className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                    Referral bonus · never expires ·{' '}
                    {formatReferralDate(reward.grantedAt)}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[var(--color-accent)] tabular-nums">
                  <Coins className="h-3.5 w-3.5" strokeWidth={2} />
                  +{reward.credits}
                </span>
              </li>
            ))}
          </ul>
        )}
      </motion.section>

      {/* Activity */}
      <motion.section
        aria-labelledby="referral-activity-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.34, delay: 0.12, ease: easeMinimal }}
        className="mt-7 overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-divider)] px-4 py-4 sm:px-6">
          <h2
            id="referral-activity-heading"
            className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
          >
            Referral activity
          </h2>
          <button
            type="button"
            onClick={() => void loadProfile()}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-accent)]"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 px-6 py-12 text-[13.5px] text-[var(--color-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
            Loading activity…
          </div>
        ) : !profile || profile.activity.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-accent)]">
              <UserPlus className="h-4 w-4" strokeWidth={1.8} />
            </div>
            <h3 className="mt-3.5 text-[15px] font-semibold text-[var(--color-text-primary)]">
              No referral activity yet
            </h3>
            <p className="mx-auto mt-1 max-w-[420px] text-[13.5px] leading-[1.55] text-[var(--color-text-muted)]">
              Share your link. Friends who create an account and start a paid
              plan will appear here.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-divider)]">
            {profile.activity.map((item, index) => (
              <li
                key={`${item.attributedAt}-${item.email ?? index}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6"
              >
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-medium text-[var(--color-text-primary)]">
                    {item.email ?? 'Referred account'}
                  </p>
                  <p className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                    {referralActivityDetail(item)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {item.status === 'qualified' && item.credits > 0 && (
                    <span className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[var(--color-accent)] tabular-nums">
                      <Coins className="h-3.5 w-3.5" strokeWidth={2} />
                      +{item.credits}
                    </span>
                  )}
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium ${statusClasses(item.status)}`}
                  >
                    {referralStatusLabel(item.status)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </motion.section>
    </div>
  );
};
