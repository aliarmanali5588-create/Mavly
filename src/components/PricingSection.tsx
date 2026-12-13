import React, { useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowRight, Check } from 'lucide-react';
import { MavlyButton } from './MavlyButton';
import type { MavlyPlanId } from '../services/billingApi';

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
  features: string[];
}

const PLANS: PlanSpec[] = [
  {
    id: 'starter',
    name: 'Starter',
    tagline: 'For individuals and small businesses.',
    monthlyPrice: '$19',
    yearlyMonthlyEquivalent: '$15.20',
    yearlyAnnualTotal: '$182.40',
    ctaLabel: 'Try The Magic',
    monthlyCredits: '100 credits / month',
    features: [
      'AI Website Generation',
      'Website Preview',
      'Production Publishing',
      'Mavly Subdomain',
      'Basic Website Templates',
      'Real Database & Backend',
      'Authentication & Forms',
      'AI Follow-up Editing',
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'For freelancers and professional website builders.',
    monthlyPrice: '$29',
    yearlyMonthlyEquivalent: '$23.20',
    yearlyAnnualTotal: '$278.40',
    highlighted: true,
    ctaLabel: 'Choose Pro',
    monthlyCredits: '150 credits / month',
    features: [
      'Everything in Starter',
      'Custom Domain',
      'Complete Source Code Download',
      'GitHub Integration',
      'All Available Templates',
      'Database Explorer',
      'Code Explorer',
      'Development & Production Environments',
      'Advanced Project Management',
    ],
  },
  {
    id: 'agency',
    name: 'Agency',
    tagline:
      'For freelancers and agencies managing multiple client projects.',
    monthlyPrice: '$59',
    yearlyMonthlyEquivalent: '$47.20',
    yearlyAnnualTotal: '$566.40',
    ctaLabel: 'Choose Agency',
    monthlyCredits: '260 credits / month',
    features: [
      'Everything in Pro',
      'Multiple Client Project Groups',
      'Higher Project Limits',
      'Client Project Organization',
      'Custom Domains for Client Projects',
      'GitHub Integration for Client Projects',
      'Priority Support',
      'Higher Usage Limits',
    ],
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

  // Entering digit rolls in from top through preceding digits
  if (prev === '' && next !== '') {
    const d = Number(next);
    return [next, String((d + 9) % 10), String((d + 8) % 10), ''];
  }

  // Exiting digit rolls downward out of view
  if (prev !== '' && next === '') {
    return ['', prev];
  }

  const a = Number(prev);
  const b = Number(next);
  const steps =
    direction === 'down' ? (a - b + 10) % 10 : (b - a + 10) % 10;
  const count = Math.max(1, steps);

  // Build top-to-bottom sequence [next, ..., prev] so animating from bottom to top
  // visually rolls every digit from TOP to BOTTOM.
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

    // Commit starting frame before triggering GPU-composited transition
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
      {/* Tabular width anchor */}
      <span aria-hidden="true" className="invisible block leading-[1.12]">
        0
      </span>

      {/* Vertical rolling digit strip */}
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
   * When supplied, paid plans start a real server-side checkout instead of
   * sending the visitor to sign in. The plan id and cycle are the only inputs;
   * price and product id are resolved on the server.
   */
  onSelectPlan?: (input: {
    plan: MavlyPlanId;
    cycle: BillingCycle;
  }) => void;
}

export const PricingSection: React.FC<PricingSectionProps> = ({
  onNavigateToLogin,
  variant = 'public',
  onSelectPlan,
}) => {
  const [billing, setBilling] = useState<BillingCycle>('monthly');
  const shouldReduceMotion = useReducedMotion();

  const isYearly = billing === 'yearly';
  const isDashboard = variant === 'dashboard';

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
              onClick={() => setBilling('monthly')}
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
              onClick={() => setBilling('yearly')}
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
          {PLANS.map((plan, index) => {
            const isCustom = plan.id === 'custom';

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
                className={`flex flex-col justify-between rounded-2xl border bg-[var(--color-surface)] p-6 transition-colors duration-200 shadow-[var(--color-shadow-card)] sm:p-7 ${
                  plan.highlighted
                    ? 'border-[var(--color-accent)]/65 hover:border-[var(--color-accent)]'
                    : 'border-[var(--color-border)] hover:border-[var(--color-accent)]/55'
                }`}
              >
                <div>
                  {/* Plan Header */}
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
                      {plan.name}
                    </h3>
                    {plan.highlighted && (
                      <span className="text-[12px] font-medium text-[var(--color-accent)]">
                        Recommended
                      </span>
                    )}
                  </div>

                  <p className="mt-2 min-h-[42px] text-[13.5px] leading-[1.55] text-[var(--color-text-muted)]">
                    {plan.tagline}
                  </p>

                  {/* Fixed-Height Price Block (Prevents Layout Shift) */}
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
                <div className="mt-8 pt-2">
                  <MavlyButton
                    variant={plan.highlighted ? 'primary' : 'secondary'}
                    size="md"
                    fullWidth
                    onClick={() => {
                      // A paid plan goes to server-side checkout when the
                      // billing integration is wired; Custom keeps the sales
                      // contact route and signed-out visitors still sign in.
                      if (plan.id !== 'custom' && onSelectPlan) {
                        onSelectPlan({ plan: plan.id, cycle: billing });
                        return;
                      }
                      onNavigateToLogin();
                    }}
                  >
                    <span>{plan.ctaLabel}</span>
                    <ArrowRight className="h-4 w-4" />
                  </MavlyButton>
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
    </section>
  );
};
