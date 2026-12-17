import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, ArrowRight, Check, Loader2, Lock, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { MavlyButton } from './MavlyButton';
import { useAuth } from '../context/AuthContext';
import { useEntitlements } from '../hooks/useEntitlements';
import { useMavlyCheckout, type PlanChangeOutcome } from './billing/MavlyCheckoutProvider';
import { formatMinorCurrency } from '../lib/currency';
import {
  BillingApiError,
  MAVLY_OFFICIAL_PLAN_CATALOG,
  fetchBillingPlans,
  fetchBillingSubscription,
  formatRenewalDate,
  previewBillingPlanChange,
  type BillingSubscription,
  type ChangePlanPreview,
  type ChangePlanPreviewSnapshot,
  type MavlyPlanId,
  type PublicPlanOption,
} from '../services/billingApi';

type BillingCycle = 'monthly' | 'yearly';

interface PlanSpec {
  id: 'starter' | 'pro' | 'agency' | 'custom';
  name: string;
  tagline: string;
  monthlyPrice?: string;
  yearlyMonthlyEquivalent?: string;
  yearlyAnnualTotal?: string;
  customMonthlyLabel?: string;
  customYearlyLabel?: string;
  highlighted?: boolean;
  ctaLabel: string;
  /** Monthly credit allocation shown on the card. */
  monthlyCredits: string;
  creditCount?: number;
  features: string[];
}

const PLAN_RANK: Record<MavlyPlanId, number> = {
  starter: 1,
  pro: 2,
  agency: 3,
};

function buildPlanSpecs(
  catalog: Record<MavlyPlanId, PublicPlanOption>
): PlanSpec[] {
  const formatMinor = (minor: number) => {
    const dollars = minor / 100;
    return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
  };
  const starter = catalog.starter;
  const pro = catalog.pro;
  const agency = catalog.agency;

  return [
    {
      id: 'starter',
      name: starter.name,
      tagline: starter.tagline,
      monthlyPrice: formatMinor(starter.monthlyMinor),
      yearlyMonthlyEquivalent: formatMinor(Math.round(starter.yearlyMinor / 12)),
      yearlyAnnualTotal: formatMinor(starter.yearlyMinor),
      ctaLabel: 'Try The Magic',
      monthlyCredits: `${starter.monthlyCredits} credits / month`,
      creditCount: starter.monthlyCredits,
      features: [...starter.features],
    },
    {
      id: 'pro',
      name: pro.name,
      tagline: pro.tagline,
      monthlyPrice: formatMinor(pro.monthlyMinor),
      yearlyMonthlyEquivalent: formatMinor(Math.round(pro.yearlyMinor / 12)),
      yearlyAnnualTotal: formatMinor(pro.yearlyMinor),
      highlighted: true,
      ctaLabel: 'Choose Pro',
      monthlyCredits: `${pro.monthlyCredits} credits / month`,
      creditCount: pro.monthlyCredits,
      features: [...pro.features],
    },
    {
      id: 'agency',
      name: agency.name,
      tagline: agency.tagline,
      monthlyPrice: formatMinor(agency.monthlyMinor),
      yearlyMonthlyEquivalent: formatMinor(Math.round(agency.yearlyMinor / 12)),
      yearlyAnnualTotal: formatMinor(agency.yearlyMinor),
      ctaLabel: 'Choose Agency',
      monthlyCredits: `${agency.monthlyCredits} credits / month`,
      creditCount: agency.monthlyCredits,
      features: [...agency.features],
    },
    {
      id: 'custom',
      name: 'Custom',
      tagline: 'For larger teams and businesses with specialized requirements.',
      customMonthlyLabel: 'Custom pricing',
      customYearlyLabel: 'Contact sales',
      ctaLabel: 'Contact Sales',
      monthlyCredits: 'Custom credit allocation',
      features: [
        'Custom Credit Allocation',
        'Volume Pricing',
        'Custom Project Limits',
        'Dedicated Onboarding',
        'Tailored Support',
      ],
    },
  ];
}

const easeMinimal = [0.16, 1, 0.3, 1] as const;

/* -------------------------------------------------------------------------- */
/* Mechanical Odometer Vertical Rolling Digit (Top -> Bottom CSS Transform)   */
/* -------------------------------------------------------------------------- */
function buildDigitReel(
  prev: string,
  next: string,
  direction: 'up' | 'down'
): string[] {
  if (prev === next) return [next];

  if (prev === '' && next !== '') {
    const d = Number(next);
    return [next, String((d + 9) % 10), String((d + 8) % 10), ''];
  }

  if (prev !== '' && next === '') {
    return ['', prev];
  }

  const a = Number(prev);
  const b = Number(next);
  const steps =
    direction === 'down' ? (a - b + 10) % 10 : (b - a + 10) % 10;
  const count = Math.max(1, steps);

  const reel: string[] = [];
  for (let s = count; s >= 0; s--) {
    const val =
      direction === 'down' ? (a - s + 10) % 10 : (a + s) % 10;
    reel.push(String(val));
  }
  return reel;
}

interface RollingDigitProps {
  digit: string;
  direction: 'up' | 'down';
  delayMs?: number;
  reducedMotion: boolean;
  collapsible?: boolean;
}

const RollingDigit: React.FC<RollingDigitProps> = ({
  digit,
  direction,
  delayMs = 0,
  reducedMotion,
  collapsible = false,
}) => {
  const prevDigitRef = useRef<string>(digit);
  const stripRef = useRef<HTMLSpanElement>(null);
  const [reel, setReel] = useState<string[]>(() => [digit]);

  useLayoutEffect(() => {
    const prev = prevDigitRef.current;
    if (prev === digit) return;
    prevDigitRef.current = digit;

    if (reducedMotion) {
      setReel([digit]);
      return;
    }

    const nextReel = buildDigitReel(prev, digit, direction);
    setReel(nextReel);
  }, [digit, direction, reducedMotion]);

  useLayoutEffect(() => {
    const el = stripRef.current;
    if (!el) return;

    if (reducedMotion || reel.length <= 1) {
      el.style.transition = 'none';
      el.style.transform = 'translate3d(0, 0, 0)';
      return;
    }

    const startOffsetEm = (reel.length - 1) * 1.12;
    el.style.transition = 'none';
    el.style.transform = `translate3d(0, -${startOffsetEm}em, 0)`;

    void el.offsetHeight;

    const durationMs = Math.min(580, 360 + (reel.length - 1) * 35);
    el.style.transition = `transform ${durationMs}ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms`;
    el.style.transform = 'translate3d(0, 0, 0)';
  }, [reel, delayMs, reducedMotion]);

  const isPresent = digit !== '';
  const isNarrowDigit = digit === '1';

  return (
    <span
      className="relative inline-block h-[1.12em] overflow-hidden align-top tabular-nums"
      style={{
        ...(collapsible
          ? {
              maxWidth: isPresent ? '1ch' : '0px',
              transition: reducedMotion
                ? 'none'
                : `max-width 360ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms, margin 360ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms`,
            }
          : undefined),
        ...(isNarrowDigit ? { marginLeft: '-0.04em', marginRight: '-0.04em' } : undefined),
      }}
    >
      <span aria-hidden="true" className="invisible block leading-[1.12]">
        0
      </span>

      <span
        ref={stripRef}
        aria-hidden="true"
        className="absolute inset-x-0 top-0 block text-center leading-[1.12] will-change-transform"
      >
        {reel.map((d, idx) => (
          <span key={`${idx}-${d}`} className="block h-[1.12em] leading-[1.12]">
            {d === '' ? '\u00A0' : d}
          </span>
        ))}
      </span>
    </span>
  );
};

interface ParsedPrice {
  currency: string;
  tens: string;
  ones: string;
  decimal: string;
  tenths: string;
  hundredths: string;
}

function parsePriceParts(price: string): ParsedPrice {
  const match = price.match(/^([^0-9]*)(\d+)(?:\.(\d)(\d))?$/);
  if (!match) {
    return {
      currency: '$',
      tens: '',
      ones: '0',
      decimal: '',
      tenths: '',
      hundredths: '',
    };
  }
  const currency = match[1] || '$';
  const intPart = match[2] || '0';
  const tens = intPart.length >= 2 ? intPart[intPart.length - 2] : '';
  const ones = intPart[intPart.length - 1];
  const tenths = match[3] ?? '';
  const hundredths = match[4] ?? '';
  const decimal = tenths !== '' ? '.' : '';
  return { currency, tens, ones, decimal, tenths, hundredths };
}

interface OdometerPriceProps {
  price: string;
  direction: 'up' | 'down';
  reducedMotion: boolean;
}

const OdometerPrice: React.FC<OdometerPriceProps> = ({
  price,
  direction,
  reducedMotion,
}) => {
  const parts = parsePriceParts(price);
  const hasDecimal = parts.decimal !== '';

  return (
    <span
      aria-label={price}
      className="inline-flex h-[1.12em] items-center -space-x-[0.06em] leading-[1.12] tabular-nums"
    >
      <span aria-hidden="true" className="pr-[0.01em] leading-[1.12]">
        {parts.currency}
      </span>

      <RollingDigit
        digit={parts.tens}
        direction={direction}
        delayMs={0}
        reducedMotion={reducedMotion}
        collapsible
      />

      <RollingDigit
        digit={parts.ones}
        direction={direction}
        delayMs={35}
        reducedMotion={reducedMotion}
      />

      <span
        aria-hidden="true"
        className="inline-flex h-[1.12em] items-center -space-x-[0.06em] overflow-hidden leading-[1.12]"
        style={{
          maxWidth: hasDecimal ? '3ch' : '0px',
          opacity: hasDecimal ? 1 : 0,
          transition: reducedMotion
            ? 'none'
            : 'max-width 380ms cubic-bezier(0.16, 1, 0.3, 1) 45ms, opacity 240ms cubic-bezier(0.16, 1, 0.3, 1) 45ms',
        }}
      >
        <span className="-mx-[0.01em] leading-[1.12]">.</span>
        <RollingDigit
          digit={parts.tenths}
          direction={direction}
          delayMs={70}
          reducedMotion={reducedMotion}
        />
        <RollingDigit
          digit={parts.hundredths}
          direction={direction}
          delayMs={105}
          reducedMotion={reducedMotion}
        />
      </span>
    </span>
  );
};

interface PricingSectionProps {
  onNavigateToLogin: () => void;
  variant?: 'public' | 'dashboard';
  /**
   * Authoritative current subscription tier & cycle (from /api/entitlements/me).
   * Used on the dashboard pricing page so existing subscribers see their
   * active plan badge and route through plan-change preview & confirmation.
   */
  currentPlanKey?: 'starter' | 'pro' | 'agency' | 'custom' | 'none' | null;
  currentSubscriptionStatus?: string | null;
  currentBillingCycle?: BillingCycle | null;
  onSelectPlan?: (input: {
    plan: MavlyPlanId;
    cycle: BillingCycle;
  }) => void;
  onChangePlan?: (input: {
    plan: MavlyPlanId;
    cycle?: BillingCycle;
    preview?: ChangePlanPreviewSnapshot;
  }) => Promise<PlanChangeOutcome> | void;
  onManageBilling?: () => void;
}

interface PendingPlanAction {
  mode: 'checkout' | 'plan_change';
  plan: PlanSpec & { id: MavlyPlanId };
  cycle: BillingCycle;
}

export const PricingSection: React.FC<PricingSectionProps> = ({
  onNavigateToLogin,
  variant = 'public',
  currentPlanKey = null,
  currentSubscriptionStatus = null,
  currentBillingCycle = null,
  onSelectPlan,
  onChangePlan,
  onManageBilling,
}) => {
  const { accessToken, status: authStatus } = useAuth();
  const { entitlements } = useEntitlements();
  const checkout = useMavlyCheckout();
  const [planCatalog, setPlanCatalog] = useState<Record<MavlyPlanId, PublicPlanOption>>(
    MAVLY_OFFICIAL_PLAN_CATALOG
  );
  const plans = useMemo(() => buildPlanSpecs(planCatalog), [planCatalog]);

  // `/api/entitlements/me` is the primary source for the active plan, but it
  // hard-fails when its allowance RPC errors or the endpoint is rate limited.
  // Without a fallback the active plan looks unowned, the Starter card stays
  // purchasable, and clicking it posts /api/billing/checkout for the plan the
  // customer already has — which the server correctly rejects with
  // SUBSCRIPTION_ALREADY_ACTIVE. `/api/billing/subscription` reads the same
  // entitlement row without that dependency, so it backstops the active plan.
  const [subscriptionFallback, setSubscriptionFallback] =
    useState<BillingSubscription | null>(null);

  useEffect(() => {
    if (!accessToken || authStatus !== 'authenticated') {
      setSubscriptionFallback(null);
      return;
    }
    let cancelled = false;
    const refresh = () => {
      void fetchBillingSubscription(accessToken)
        .then((next) => {
          if (!cancelled) setSubscriptionFallback(next);
        })
        .catch(() => {
          // Keep the entitlements-derived state when this read also fails.
        });
    };
    refresh();
    window.addEventListener('mavly:credits-updated', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('mavly:credits-updated', refresh);
    };
  }, [accessToken, authStatus]);

  const fallbackPlanKey = (() => {
    const raw = (subscriptionFallback?.plan ?? '').trim().toLowerCase();
    return raw === 'starter' || raw === 'pro' || raw === 'agency' ? raw : null;
  })();

  const effectivePlanKey =
    currentPlanKey ?? entitlements?.planKey ?? fallbackPlanKey ?? null;
  const effectiveSubscriptionStatus =
    currentSubscriptionStatus ??
    entitlements?.subscriptionStatus ??
    subscriptionFallback?.status ??
    null;
  const effectiveBillingCycle =
    currentBillingCycle ??
    entitlements?.billingInterval ??
    (subscriptionFallback?.billingCycle === 'yearly'
      ? 'yearly'
      : subscriptionFallback?.billingCycle === 'monthly'
        ? 'monthly'
        : null);
  const effectiveSelectPlan = onSelectPlan ?? checkout?.startCheckout;
  const effectiveChangePlan = onChangePlan ?? checkout?.startPlanChange;
  const isCheckoutBusy =
    checkout?.phase === 'processing' ||
    checkout?.phase === 'redirecting' ||
    checkout?.phase === 'confirming';

  const userToggledBilling = useRef(false);
  const [billing, setBilling] = useState<BillingCycle>(
    effectiveBillingCycle === 'yearly' ? 'yearly' : 'monthly'
  );
  const shouldReduceMotion = useReducedMotion();
  const [pendingAction, setPendingAction] = useState<PendingPlanAction | null>(
    null
  );
  const [preview, setPreview] = useState<ChangePlanPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<{
    code: string;
    message: string;
  } | null>(null);
  const [previewUpdateNotice, setPreviewUpdateNotice] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [previewRetryTick, setPreviewRetryTick] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const previewReqSeqRef = useRef(0);
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  // Sync authoritative plan catalog from backend.
  useEffect(() => {
    let cancelled = false;
    void fetchBillingPlans()
      .then((res) => {
        if (cancelled || !Array.isArray(res.plans)) return;
        const next = { ...MAVLY_OFFICIAL_PLAN_CATALOG };
        for (const item of res.plans) {
          if (item.id === 'starter' || item.id === 'pro' || item.id === 'agency') {
            next[item.id] = item;
          }
        }
        setPlanCatalog(next);
      })
      .catch(() => {
        // Keep official default catalog on transient network error.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync billing toggle when entitlements load asynchronously.
  useEffect(() => {
    if (!userToggledBilling.current && effectiveBillingCycle) {
      setBilling(effectiveBillingCycle === 'yearly' ? 'yearly' : 'monthly');
    }
  }, [effectiveBillingCycle]);

  const isYearly = billing === 'yearly';
  const isDashboard = variant === 'dashboard';
  const isAuthenticated = Boolean(accessToken) && authStatus === 'authenticated';

  // One active subscription = no further plan switching. Once a paid plan is
  // active (including a scheduled cancellation that still has paid time left),
  // the current plan is shown as Current Plan and every other paid plan is
  // locked until the billing period actually ends.
  const nowMs = Date.now();
  const normalizedSubStatus = (effectiveSubscriptionStatus ?? '').trim().toLowerCase();
  const parsePeriodEnd = (value: string | null | undefined): number | null => {
    if (!value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const entitlementPeriodEndMs = parsePeriodEnd(
    entitlements?.currentPeriodEnd ?? null
  );
  const fallbackPeriodEndMs = parsePeriodEnd(
    subscriptionFallback?.currentPeriodEnd ?? null
  );
  const knownPeriodEndMs =
    entitlementPeriodEndMs !== null ? entitlementPeriodEndMs : fallbackPeriodEndMs;
  const hasKnownPeriodExpired =
    knownPeriodEndMs !== null && knownPeriodEndMs <= nowMs;
  const isPaidStatus = [
    'active',
    'trialing',
    'past_due',
    'paused',
    'unpaid',
  ].includes(normalizedSubStatus);
  const isCancelledStatus =
    normalizedSubStatus === 'cancelled' || normalizedSubStatus === 'canceled';
  const hasPaidPlanKey =
    effectivePlanKey === 'starter' ||
    effectivePlanKey === 'pro' ||
    effectivePlanKey === 'agency';
  const hasActivePaidSub =
    hasPaidPlanKey &&
    normalizedSubStatus !== 'expired' &&
    ((isPaidStatus &&
      (Boolean(entitlements?.entitled) || !hasKnownPeriodExpired)) ||
      (isCancelledStatus &&
        (Boolean(entitlements?.entitled) ||
          (knownPeriodEndMs !== null && knownPeriodEndMs > nowMs))));
  const activePaidPlanId: MavlyPlanId | null = hasActivePaidSub
    ? (effectivePlanKey as MavlyPlanId)
    : null;
  const [lockedPlanModal, setLockedPlanModal] = useState<{
    planName: string;
  } | null>(null);

  const pendingMode = pendingAction?.mode ?? null;
  const pendingPlanId = pendingAction?.plan.id ?? null;
  const pendingCycle = pendingAction?.cycle ?? null;
  const hasAccessToken = Boolean(accessToken);

  // Fetch server-computed proration preview strictly once per modal plan/cycle
  // selection (or explicit retry), ignoring unrelated React rerenders or token refreshes.
  useEffect(() => {
    const token = accessTokenRef.current;
    if (pendingMode !== 'plan_change' || !pendingPlanId || !pendingCycle || !token) {
      setPreview(null);
      setPreviewLoading(false);
      setPreviewError(null);
      setPreviewUpdateNotice(null);
      setConfirmError(null);
      return;
    }

    const reqSeq = ++previewReqSeqRef.current;
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewUpdateNotice(null);
    setConfirmError(null);

    void previewBillingPlanChange(token, pendingPlanId, pendingCycle)
      .then((next) => {
        if (!cancelled && reqSeq === previewReqSeqRef.current) {
          setPreview(next);
        }
      })
      .catch((err) => {
        if (!cancelled && reqSeq === previewReqSeqRef.current) {
          setPreview(null);
          if (err instanceof BillingApiError) {
            setPreviewError({ code: err.code, message: err.message });
          } else {
            setPreviewError({
              code: 'PREVIEW_FAILED',
              message:
                'Could not calculate your exact prorated price with Dodo Payments. Please retry.',
            });
          }
        }
      })
      .finally(() => {
        if (!cancelled && reqSeq === previewReqSeqRef.current) {
          setPreviewLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pendingMode, pendingPlanId, pendingCycle, hasAccessToken, previewRetryTick]);

  useEffect(() => {
    if (!pendingAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        setPendingAction(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingAction, submitting]);

  useEffect(() => {
    if (!lockedPlanModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLockedPlanModal(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lockedPlanModal]);

  // Show the subscription-locked popup if a locked checkout is reached via a
  // frontend route/query (for example /dashboard/pricing?plan=pro&checkout=1)
  // or if any checkout request returns ACTIVE_SUBSCRIPTION_LOCKED.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (hasActivePaidSub && activePaidPlanId) {
      const params = new URLSearchParams(window.location.search);
      const planParam =
        params.get('plan') ??
        params.get('planId') ??
        params.get('plan_id') ??
        params.get('checkoutPlan') ??
        params.get('checkout_plan') ??
        params.get('upgrade') ??
        params.get('switch') ??
        params.get('changePlan') ??
        params.get('change_plan') ??
        '';
      const requestedPlan = planParam.trim().toLowerCase();
      const hasCheckoutIntent =
        params.has('plan') ||
        params.has('planId') ||
        params.has('plan_id') ||
        params.has('checkoutPlan') ||
        params.has('checkout_plan') ||
        params.has('upgrade') ||
        params.has('switch') ||
        params.has('changePlan') ||
        params.has('change_plan') ||
        params.get('checkout') === '1';
      if (
        hasCheckoutIntent &&
        (requestedPlan === 'starter' ||
          requestedPlan === 'pro' ||
          requestedPlan === 'agency')
      ) {
        setLockedPlanModal({
          planName:
            requestedPlan.charAt(0).toUpperCase() + requestedPlan.slice(1),
        });
      }
    }

    const onLocked = () => {
      setLockedPlanModal({
        planName: activePaidPlanId
          ? activePaidPlanId.charAt(0).toUpperCase() + activePaidPlanId.slice(1)
          : 'Current plan',
      });
    };
    window.addEventListener('mavly:subscription-locked', onLocked);
    return () => window.removeEventListener('mavly:subscription-locked', onLocked);
  }, [hasActivePaidSub, activePaidPlanId]);

  const handleConfirmAction = async () => {
    if (!pendingAction || submitting || submittingRef.current) return;
    if (
      pendingAction.mode === 'plan_change' &&
      (previewLoading || previewError || !preview?.previewAvailable || !preview.immediateCharge)
    ) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setConfirmError(null);
    try {
      if (pendingAction.mode === 'plan_change' && effectiveChangePlan) {
        const snapshot: ChangePlanPreviewSnapshot | undefined =
          preview && preview.immediateCharge
            ? {
                previewId: preview.previewId,
                previewedAt: preview.previewedAt,
                totalAmountMinor: preview.immediateCharge.totalAmountMinor,
                currency: preview.immediateCharge.currency,
                prorationBillingMode: preview.prorationBillingMode,
              }
            : undefined;
        const outcome = await effectiveChangePlan({
          plan: pendingAction.plan.id,
          cycle: pendingAction.cycle,
          preview: snapshot,
        });
        if (outcome === true) {
          setPendingAction(null);
          return;
        }
        if (outcome && typeof outcome === 'object') {
          if (outcome.ok) {
            setPendingAction(null);
            return;
          }
          if (outcome.code === 'REQUEST_IN_PROGRESS') {
            return;
          }
          if (
            outcome.code === 'PREVIEW_PRICE_CHANGED' ||
            outcome.code === 'PREVIEW_EXPIRED'
          ) {
            if (outcome.updatedPreview) {
              previewReqSeqRef.current += 1;
              setPreview(outcome.updatedPreview);
            } else {
              setPreviewRetryTick((t) => t + 1);
            }
            setPreviewUpdateNotice(
              outcome.message ||
                'The prorated charge updated since your preview. Please review the updated amount below before confirming.'
            );
            return;
          }
          if (outcome.code === 'PREVIEW_SUPERSEDED') {
            setPreviewRetryTick((t) => t + 1);
            setPreviewUpdateNotice(
              outcome.message ||
                'Your quote was refreshed. Please review the current amount before confirming.'
            );
            return;
          }
          // Preserve modal and current preview on recoverable errors.
          setConfirmError(
            outcome.message ||
              'Could not complete the plan change right now. Please try again.'
          );
          return;
        }
        if (outcome === false) {
          return;
        }
      } else if (effectiveSelectPlan) {
        effectiveSelectPlan({
          plan: pendingAction.plan.id,
          cycle: pendingAction.cycle,
        });
      }
      setPendingAction(null);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <section
      id={isDashboard ? undefined : 'pricing'}
      aria-labelledby="pricing-section-heading"
      className={
        isDashboard
          ? 'w-full bg-transparent px-4 py-10 sm:px-8 sm:py-16'
          : 'w-full scroll-mt-[68px] sm:scroll-mt-[76px] border-t border-[var(--color-border)] bg-[var(--color-background)] px-4 py-16 sm:px-10 sm:py-32'
      }
    >
      <div className="mx-auto max-w-[1220px]">
        {/* Section Introduction */}
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.5, ease: easeMinimal }}
          className="mx-auto max-w-[580px] text-center"
        >
          <p className="text-[12px] font-medium tracking-[0.08em] uppercase text-[var(--color-accent)]">
            SIMPLE, TRANSPARENT PRICING
          </p>
          <h2
            id="pricing-section-heading"
            className="mt-3 text-[clamp(1.68rem,3.4vw,2.75rem)] font-semibold leading-[1.12] tracking-[-0.028em] text-[var(--color-text-primary)]"
          >
            Plans that grow with your ideas.
          </h2>
          <p className="mt-4 text-[16px] leading-[1.6] text-[var(--color-text-secondary)] sm:text-[17px]">
            Start small, build bigger, and choose the plan that fits your
            ambitions.
          </p>
        </motion.div>

        {/* Monthly / Yearly Billing Toggle */}
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.45, delay: 0.08, ease: easeMinimal }}
          className="mt-10 flex justify-center"
        >
          <div
            role="group"
            aria-label="Billing cycle"
            className="inline-flex max-w-full flex-wrap items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-accent-tint)] p-1"
          >
            <button
              type="button"
              aria-pressed={!isYearly}
              onClick={() => {
                userToggledBilling.current = true;
                setBilling('monthly');
              }}
              className={`relative cursor-pointer rounded-lg px-3.5 py-2 text-[13.5px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30 sm:px-5 ${
                !isYearly
                  ? 'text-[var(--color-accent)]'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {!isYearly && (
                <motion.span
                  layoutId="mavly-billing-indicator"
                  transition={
                    shouldReduceMotion
                      ? { duration: 0 }
                      : { duration: 0.24, ease: easeMinimal }
                  }
                  className="absolute inset-0 z-0 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)]"
                />
              )}
              <span className="relative z-10">Monthly</span>
            </button>

            <button
              type="button"
              aria-pressed={isYearly}
              onClick={() => {
                userToggledBilling.current = true;
                setBilling('yearly');
              }}
              className={`relative inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13.5px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30 sm:gap-2 sm:px-5 ${
                isYearly
                  ? 'text-[var(--color-accent)]'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {isYearly && (
                <motion.span
                  layoutId="mavly-billing-indicator"
                  transition={
                    shouldReduceMotion
                      ? { duration: 0 }
                      : { duration: 0.24, ease: easeMinimal }
                  }
                  className="absolute inset-0 z-0 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-elevated)]"
                />
              )}
              <span className="relative z-10">Yearly</span>
              <span className="relative z-10 rounded-md bg-[var(--color-accent-tint)] px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[var(--color-accent)]">
                Save 20%
              </span>
            </button>
          </div>
        </motion.div>

        {/* Four Balanced Pricing Cards */}
        <div className="mt-12 grid grid-cols-1 items-stretch gap-5 md:grid-cols-2 lg:gap-6 xl:grid-cols-4">
          {plans.map((plan, index) => {
            const isCustom = plan.id === 'custom';
            const paidPlanId = !isCustom ? (plan.id as MavlyPlanId) : null;
            const isCurrentTier =
              hasActivePaidSub &&
              paidPlanId !== null &&
              activePaidPlanId === paidPlanId;
            // Any other paid plan is locked for the active billing period.
            // Plan switching (upgrade, downgrade, or cycle change) is disabled.
            const isLockedPlan =
              hasActivePaidSub && paidPlanId !== null && !isCurrentTier;
            const buttonLabel = isCurrentTier
              ? 'Current Plan'
              : isLockedPlan
                ? 'Locked'
                : plan.ctaLabel;

            return (
              <motion.article
                key={plan.id}
                initial={shouldReduceMotion ? false : { opacity: 0 }}
                whileInView={{ opacity: 1 }}
                viewport={{ once: true, amount: 0.18 }}
                transition={{
                  duration: 0.45,
                  delay: 0.06 + index * 0.06,
                  ease: easeMinimal,
                }}
                onClick={
                  isLockedPlan
                    ? () => setLockedPlanModal({ planName: plan.name })
                    : undefined
                }
                className={`flex flex-col justify-between rounded-2xl border bg-[var(--color-surface)] p-6 transition-colors duration-200 shadow-[var(--color-shadow-card)] sm:p-7 ${
                  isCurrentTier || (plan.highlighted && !isLockedPlan)
                    ? 'border-[var(--color-accent)]/65 hover:border-[var(--color-accent)]'
                    : isLockedPlan
                      ? 'cursor-pointer border-[var(--color-border)] opacity-80'
                      : 'border-[var(--color-border)] hover:border-[var(--color-accent)]/55'
                }`}
              >
                <div>
                  {/* Plan Header */}
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
                      {plan.name}
                    </h3>
                    {isCurrentTier ? (
                      <span className="rounded-md bg-[var(--color-accent-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-accent)]">
                        Current Plan
                      </span>
                    ) : isLockedPlan ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-text-muted)]">
                        <Lock className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
                        Locked
                      </span>
                    ) : (
                      plan.highlighted && (
                        <span className="text-[12px] font-medium text-[var(--color-accent)]">
                          Recommended
                        </span>
                      )
                    )}
                  </div>

                  <p className="mt-2 min-h-[42px] text-[13.5px] leading-[1.55] text-[var(--color-text-muted)]">
                    {plan.tagline}
                  </p>

                  {/* Fixed-Height Price Block */}
                  <div className="mt-6 min-h-[86px] border-b border-[var(--color-divider)] pb-6">
                    {isCustom ? (
                      <AnimatePresence mode="wait">
                        <motion.div
                          key={`${plan.id}-${billing}`}
                          initial={shouldReduceMotion ? false : { opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                          transition={{ duration: 0.18, ease: easeMinimal }}
                        >
                          <div className="text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)]">
                            {isYearly
                              ? plan.customYearlyLabel
                              : plan.customMonthlyLabel}
                          </div>
                          <p className="mt-2 text-[12.5px] text-[var(--color-text-muted)]">
                            Discuss custom requirements
                          </p>
                        </motion.div>
                      </AnimatePresence>
                    ) : (
                      <div>
                        <div className="flex items-baseline gap-2 tabular-nums">
                          <span className="text-[32px] font-semibold leading-[1.1] tracking-[-0.03em] text-[var(--color-text-primary)]">
                            <OdometerPrice
                              price={
                                isYearly
                                  ? plan.yearlyMonthlyEquivalent ?? '$0'
                                  : plan.monthlyPrice ?? '$0'
                              }
                              direction={isYearly ? 'down' : 'up'}
                              reducedMotion={Boolean(shouldReduceMotion)}
                            />
                          </span>
                          <span className="text-[14px] text-[var(--color-text-muted)]">
                            / month
                          </span>
                          <AnimatePresence initial={false}>
                            {isYearly && (
                              <motion.span
                                key="monthly-strike"
                                initial={
                                  shouldReduceMotion ? false : { opacity: 0 }
                                }
                                animate={{ opacity: 1 }}
                                exit={
                                  shouldReduceMotion
                                    ? undefined
                                    : { opacity: 0 }
                                }
                                transition={{
                                  duration: 0.2,
                                  ease: easeMinimal,
                                }}
                                className="ml-1 text-[13px] text-[var(--color-text-muted)] line-through"
                              >
                                {plan.monthlyPrice}
                              </motion.span>
                            )}
                          </AnimatePresence>
                        </div>

                        <AnimatePresence mode="wait" initial={false}>
                          <motion.div
                            key={`${plan.id}-meta-${billing}`}
                            initial={
                              shouldReduceMotion ? false : { opacity: 0 }
                            }
                            animate={{ opacity: 1 }}
                            exit={
                              shouldReduceMotion ? undefined : { opacity: 0 }
                            }
                            transition={{ duration: 0.18, ease: easeMinimal }}
                            className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px] tabular-nums"
                          >
                            {isYearly ? (
                              <>
                                <span className="text-[var(--color-text-secondary)]">
                                  Billed {plan.yearlyAnnualTotal} annually
                                </span>
                                <span className="font-medium text-[var(--color-accent)]">
                                  Save 20%
                                </span>
                              </>
                            ) : (
                              <span className="text-[var(--color-text-muted)]">
                                Billed monthly in USD
                              </span>
                            )}
                          </motion.div>
                        </AnimatePresence>
                      </div>
                    )}
                  </div>

                  {/* Monthly credit allocation */}
                  <p className="mt-4 text-[12.5px] font-medium text-[var(--color-accent)] tabular-nums">
                    {plan.monthlyCredits}
                  </p>

                  {/* Concise Feature List */}
                  <ul className="mt-6 space-y-3">
                    {plan.features.map((feature) => (
                      <li
                        key={feature}
                        className="flex items-start gap-2.5 text-[13.5px] leading-[1.5] text-[var(--color-text-secondary)]"
                      >
                        <Check
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]"
                          strokeWidth={2}
                        />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Aligned Stationary CTA Button */}
                <div className="relative mt-8 pt-2">
                  <MavlyButton
                    variant={
                      isCurrentTier || isLockedPlan
                        ? 'secondary'
                        : plan.highlighted
                          ? 'primary'
                          : 'secondary'
                    }
                    size="md"
                    fullWidth
                    disabled={
                      isCurrentTier || isLockedPlan || isCheckoutBusy
                    }
                    aria-disabled={isLockedPlan || isCurrentTier}
                    onClick={() => {
                      if (isCurrentTier || isLockedPlan || isCheckoutBusy) {
                        return;
                      }
                      if (isCustom || (!isAuthenticated && !isDashboard) || !effectiveSelectPlan) {
                        onNavigateToLogin();
                        return;
                      }
                      // Never start a fresh checkout for a plan the customer
                      // already holds. Manage billing in the portal instead.
                      if (isCurrentTier) {
                        if (onManageBilling) {
                          onManageBilling();
                          return;
                        }
                        return;
                      }
                      if (isDashboard || isAuthenticated) {
                        setPendingAction({
                          mode: 'checkout',
                          plan: plan as PlanSpec & { id: MavlyPlanId },
                          cycle: billing,
                        });
                        return;
                      }
                      effectiveSelectPlan({ plan: plan.id as MavlyPlanId, cycle: billing });
                    }}
                  >
                    <span>{buttonLabel}</span>
                    {isLockedPlan ? (
                      <Lock className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                    ) : (
                      !isCurrentTier && <ArrowRight className="h-4 w-4" />
                    )}
                  </MavlyButton>
                  {isLockedPlan && (
                    <button
                      type="button"
                      aria-label={`${plan.name} plan is locked. View subscription details.`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setLockedPlanModal({ planName: plan.name });
                      }}
                      className="absolute inset-0 z-10 cursor-not-allowed rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30"
                    />
                  )}
                </div>
              </motion.article>
            );
          })}
        </div>

        {/* Credit information */}
        <div className="mt-12 grid grid-cols-1 gap-5 md:grid-cols-2 lg:gap-6">
          <section
            aria-labelledby="subscription-credits-heading"
            className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-[var(--color-shadow-card)] sm:p-7"
          >
            <h3
              id="subscription-credits-heading"
              className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
            >
              Subscription Credits
            </h3>
            <ul className="mt-3 space-y-2.5">
              {[
                'Credits refresh monthly.',
                'Unused subscription credits do not roll over.',
                'Yearly subscribers receive their credits through monthly allocations, not all at once.',
              ].map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-2.5 text-[13.5px] leading-[1.5] text-[var(--color-text-secondary)]"
                >
                  <Check
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]"
                    strokeWidth={2}
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-labelledby="purchased-credits-heading"
            className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-[var(--color-shadow-card)] sm:p-7"
          >
            <h3
              id="purchased-credits-heading"
              className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
            >
              Purchased Credits
            </h3>
            <ul className="mt-3 space-y-2.5">
              {[
                'Additional purchased credits never expire.',
                'Subscription credits are consumed first.',
                'Purchased credits are consumed after subscription credits.',
              ].map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-2.5 text-[13.5px] leading-[1.5] text-[var(--color-text-secondary)]"
                >
                  <Check
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]"
                    strokeWidth={2}
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>

      {/* Explicit Plan Confirmation & Proration Modal */}
      {pendingAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="plan-confirm-title"
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!submitting) setPendingAction(null);
          }}
        >
          <div
            className="w-full max-w-[500px] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-6 shadow-[var(--color-shadow-popover)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold tracking-[0.08em] uppercase text-[var(--color-accent)]">
                  {pendingAction.mode === 'plan_change'
                    ? 'Review Plan Change'
                    : 'Confirm Subscription'}
                </p>
                <h3
                  id="plan-confirm-title"
                  className="mt-1 text-[19px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]"
                >
                  {pendingAction.mode === 'plan_change'
                    ? activePaidPlanId === pendingAction.plan.id
                      ? `Switch ${pendingAction.plan.name} to ${pendingAction.cycle === 'yearly' ? 'Yearly' : 'Monthly'}`
                      : activePaidPlanId &&
                          PLAN_RANK[pendingAction.plan.id] > PLAN_RANK[activePaidPlanId]
                        ? `Upgrade to ${pendingAction.plan.name}`
                        : `Switch to ${pendingAction.plan.name}`
                    : `Start ${pendingAction.plan.name} (${pendingAction.cycle === 'yearly' ? 'Yearly' : 'Monthly'})`}
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close confirmation dialog"
                disabled={submitting}
                onClick={() => setPendingAction(null)}
                className="cursor-pointer rounded-lg p-1.5 text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </div>

            {/* Selected plan, recurring price, and AI credits */}
            <div className="mt-4 divide-y divide-[var(--color-divider)] rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface)] px-4 text-[13.5px]">
              <div className="flex items-center justify-between gap-3 py-3">
                <span className="text-[var(--color-text-muted)]">New plan</span>
                <span className="font-semibold text-[var(--color-text-primary)]">
                  {pendingAction.plan.name} {pendingAction.cycle === 'yearly' ? 'Yearly' : 'Monthly'}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 py-3">
                <span className="text-[var(--color-text-muted)]">Full recurring base price</span>
                <span className="font-semibold text-[var(--color-text-primary)] tabular-nums">
                  {pendingAction.cycle === 'yearly'
                    ? `${pendingAction.plan.yearlyAnnualTotal} / year (${pendingAction.plan.yearlyMonthlyEquivalent}/mo)`
                    : `${pendingAction.plan.monthlyPrice} / month`}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 py-3">
                <span className="text-[var(--color-text-muted)]">Monthly AI credits</span>
                <span className="font-medium text-[var(--color-accent)] tabular-nums">
                  {pendingAction.mode === 'plan_change' &&
                  preview &&
                  preview.currentCredits > 0 &&
                  preview.currentCredits !== preview.targetCredits
                    ? `${preview.currentCredits} -> ${preview.targetCredits} credits / month`
                    : `${pendingAction.plan.creditCount ?? ''} credits / month`}
                </span>
              </div>

              {pendingAction.mode === 'plan_change' && (
                <div className="py-3.5">
                  {previewLoading ? (
                    <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-muted)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Calculating exact charge with Dodo Payments...</span>
                    </div>
                  ) : previewError ? (
                    <div role="alert" className="space-y-2.5">
                      <div className="flex items-start gap-2 text-[12.5px] leading-relaxed text-[var(--color-danger)]">
                        <AlertCircle
                          aria-hidden="true"
                          className="mt-0.5 h-4 w-4 shrink-0"
                          strokeWidth={2}
                        />
                        <span>{previewError.message}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPreviewRetryTick((t) => t + 1)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-text-primary)] hover:border-[var(--color-accent)]"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>Retry preview</span>
                        </button>
                        {(previewError.code === 'SUBSCRIPTION_CANCEL_SCHEDULED' ||
                          previewError.code === 'SUBSCRIPTION_REQUIRES_BILLING_ACTION') &&
                          onManageBilling && (
                            <button
                              type="button"
                              onClick={() => {
                                setPendingAction(null);
                                onManageBilling();
                              }}
                              className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-accent)] hover:border-[var(--color-accent)]"
                            >
                              Open billing portal
                            </button>
                          )}
                      </div>
                    </div>
                  ) : preview?.previewAvailable && preview.immediateCharge ? (
                    <div className="space-y-2.5">
                      {previewUpdateNotice && (
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-2.5 text-[12px] leading-relaxed text-[var(--color-danger)]"
                        >
                          <AlertCircle
                            aria-hidden="true"
                            className="mt-0.5 h-3.5 w-3.5 shrink-0"
                            strokeWidth={2}
                          />
                          <span>{previewUpdateNotice}</span>
                        </div>
                      )}

                      {/* Provider line items: unused plan credit & new plan charge */}
                      {preview.immediateCharge.lineItems.length > 0 ? (
                        preview.immediateCharge.lineItems.map((item, idx) => {
                          const label =
                            item.name ||
                            item.description ||
                            (item.category === 'unused_credit'
                              ? 'Previous plan unused-time credit'
                              : item.category === 'new_plan_charge'
                                ? `${preview.targetPlan} (${preview.billingCycle === 'yearly' ? 'Yearly' : 'Monthly'})`
                                : 'Proration adjustment');
                          const lineMinor = item.subtotalMinor ?? item.totalAmountMinor;
                          return (
                            <div
                              key={item.id ?? `${item.type}-${idx}`}
                              className="flex items-center justify-between gap-3 text-[12.5px]"
                            >
                              <span className="text-[var(--color-text-muted)]">
                                {label}
                              </span>
                              <span
                                className={`tabular-nums font-medium ${
                                  lineMinor < 0
                                    ? 'text-[var(--color-accent)]'
                                    : 'text-[var(--color-text-secondary)]'
                                }`}
                              >
                                {formatMinorCurrency(lineMinor, item.currency)}
                              </span>
                            </div>
                          );
                        })
                      ) : (
                        <>
                          {preview.immediateCharge.unusedPlanCreditMinor !== null && (
                            <div className="flex items-center justify-between gap-3 text-[12.5px]">
                              <span className="text-[var(--color-text-muted)]">
                                Previous plan unused-time credit
                              </span>
                              <span className="font-medium text-[var(--color-accent)] tabular-nums">
                                {formatMinorCurrency(
                                  preview.immediateCharge.unusedPlanCreditMinor,
                                  preview.immediateCharge.currency
                                )}
                              </span>
                            </div>
                          )}
                          {preview.immediateCharge.newPlanChargeMinor !== null && (
                            <div className="flex items-center justify-between gap-3 text-[12.5px]">
                              <span className="text-[var(--color-text-muted)]">
                                New plan cycle charge
                              </span>
                              <span className="font-medium text-[var(--color-text-secondary)] tabular-nums">
                                {formatMinorCurrency(
                                  preview.immediateCharge.newPlanChargeMinor,
                                  preview.immediateCharge.currency
                                )}
                              </span>
                            </div>
                          )}
                        </>
                      )}

                      {preview.immediateCharge.taxMinor !== null && (
                        <div className="flex items-center justify-between gap-3 text-[12.5px]">
                          <span className="text-[var(--color-text-muted)]">
                            Applicable taxes
                          </span>
                          <span className="font-medium text-[var(--color-text-secondary)] tabular-nums">
                            {formatMinorCurrency(
                              preview.immediateCharge.taxMinor,
                              preview.immediateCharge.currency
                            )}
                          </span>
                        </div>
                      )}

                      {preview.immediateCharge.customerCreditsMinor !== null &&
                        preview.immediateCharge.customerCreditsMinor !== 0 && (
                          <div className="flex items-center justify-between gap-3 text-[12.5px]">
                            <span className="text-[var(--color-text-muted)]">
                              Provider billing credit
                            </span>
                            <span className="font-medium text-[var(--color-accent)] tabular-nums">
                              {formatMinorCurrency(
                                preview.immediateCharge.customerCreditsMinor,
                                preview.immediateCharge.customerCreditsCurrency ??
                                  preview.immediateCharge.currency
                              )}
                            </span>
                          </div>
                        )}

                      <div className="flex items-baseline justify-between gap-3 border-t border-[var(--color-divider)] pt-2.5">
                        <span className="font-semibold text-[var(--color-text-primary)]">
                          {preview.immediateCharge.totalAmountMinor > 0
                            ? 'Amount due today'
                            : preview.immediateCharge.totalAmountMinor < 0
                              ? 'Immediate billing credit'
                              : 'Amount due today'}
                        </span>
                        <span className="text-[16px] font-semibold text-[var(--color-text-primary)] tabular-nums">
                          {formatMinorCurrency(
                            preview.immediateCharge.totalAmountMinor,
                            preview.immediateCharge.currency
                          )}
                        </span>
                      </div>

                      {preview.immediateCharge.settlementAmountMinor !== null &&
                        preview.immediateCharge.settlementCurrency &&
                        preview.immediateCharge.settlementCurrency.toUpperCase() !==
                          preview.immediateCharge.currency.toUpperCase() && (
                          <div className="flex items-center justify-between gap-3 text-[11.5px] text-[var(--color-text-muted)]">
                            <span>Provider settlement equivalent</span>
                            <span className="tabular-nums">
                              {formatMinorCurrency(
                                preview.immediateCharge.settlementAmountMinor,
                                preview.immediateCharge.settlementCurrency
                              )}
                            </span>
                          </div>
                        )}

                      {/* Next renewal amount and date */}
                      <div className="space-y-1.5 border-t border-[var(--color-divider)] pt-2.5 text-[12.5px]">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-[var(--color-text-muted)]">
                            Next renewal
                          </span>
                          <span className="font-medium text-[var(--color-text-secondary)] tabular-nums">
                            {preview.futurePayments.localizedConfirmed &&
                            preview.futurePayments.nextRenewalAmountMinor !== null &&
                            preview.futurePayments.currency
                              ? `${formatMinorCurrency(
                                  preview.futurePayments.nextRenewalAmountMinor,
                                  preview.futurePayments.currency
                                )}${
                                  preview.futurePayments.taxIncluded === false
                                    ? ' + applicable taxes'
                                    : preview.futurePayments.taxMinor &&
                                        preview.futurePayments.taxMinor > 0
                                      ? ' (incl. tax)'
                                      : ''
                                }`
                              : pendingAction.cycle === 'yearly'
                                ? `${pendingAction.plan.yearlyAnnualTotal} / year`
                                : `${pendingAction.plan.monthlyPrice} / month`}
                            {preview.futurePayments.nextBillingDate
                              ? ` · ${formatRenewalDate(preview.futurePayments.nextBillingDate) ?? ''}`
                              : ''}
                          </span>
                        </div>
                        <p className="text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
                          {preview.policyNote}
                        </p>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {confirmError && (
              <div
                role="alert"
                className="mt-3.5 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-[12px] leading-relaxed text-[var(--color-danger)]"
              >
                <AlertCircle
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0"
                  strokeWidth={2}
                />
                <span>{confirmError}</span>
              </div>
            )}

            <div className="mt-3.5 flex items-start gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
              <ShieldCheck
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]"
                strokeWidth={2}
              />
              <p>
                {pendingAction.mode === 'plan_change'
                  ? 'Final amount will be collected on the Dodo hosted checkout page.'
                  : 'Plans are priced in USD. Dodo Payments may convert to your local currency and apply required taxes (such as GST or VAT) on the hosted checkout page.'}
              </p>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
              <MavlyButton
                variant="secondary"
                size="md"
                disabled={submitting}
                onClick={() => setPendingAction(null)}
              >
                <span>Cancel</span>
              </MavlyButton>
              <MavlyButton
                variant="primary"
                size="md"
                disabled={
                  submitting ||
                  (pendingAction.mode === 'plan_change' &&
                    (previewLoading ||
                      Boolean(previewError) ||
                      !preview?.previewAvailable))
                }
                onClick={() => void handleConfirmAction()}
              >
                <span>
                  {submitting
                    ? 'Continuing...'
                    : previewUpdateNotice
                      ? 'Confirm Updated Total'
                      : pendingAction.mode === 'plan_change'
                        ? 'Confirm & Continue'
                        : 'Confirm & Continue to Dodo'}
                </span>
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                ) : (
                  <ArrowRight className="h-4 w-4" strokeWidth={1.9} />
                )}
              </MavlyButton>
            </div>
          </div>
        </div>
      )}

      {/* Subscription-locked modal — shown for locked plan clicks/routes */}
      {lockedPlanModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="subscription-locked-title"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
          onClick={() => setLockedPlanModal(null)}
        >
          <div
            className="w-full max-w-[500px] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-6 shadow-[var(--color-shadow-popover)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--color-accent-tint)] text-[var(--color-accent)]">
                  <Lock className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[11px] font-semibold tracking-[0.08em] uppercase text-[var(--color-accent)]">
                    Plan Locked
                  </p>
                  <h3
                    id="subscription-locked-title"
                    className="mt-1 text-[19px] font-semibold leading-snug tracking-[-0.02em] text-[var(--color-text-primary)]"
                  >
                    Your subscription is active
                  </h3>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close subscription notice"
                onClick={() => setLockedPlanModal(null)}
                className="cursor-pointer rounded-lg p-1.5 text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </div>

            <p className="mt-4 whitespace-pre-line text-[13.5px] leading-relaxed text-[var(--color-text-secondary)]">
              {'You have already purchased a subscription plan. You cannot upgrade or switch to another plan while your current subscription is active.\n\nYou can continue using your current plan and recharge additional credits whenever you need them.\n\nYou can select a new subscription plan after your current billing period ends.'}
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
              <MavlyButton
                variant="primary"
                size="md"
                onClick={() => {
                  setLockedPlanModal(null);
                  window.location.assign('/dashboard/credits');
                }}
              >
                <span>Recharge Credits</span>
                <ArrowRight className="h-4 w-4" strokeWidth={1.9} />
              </MavlyButton>
              <MavlyButton
                variant="secondary"
                size="md"
                onClick={() => setLockedPlanModal(null)}
              >
                <span>Got it</span>
              </MavlyButton>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
