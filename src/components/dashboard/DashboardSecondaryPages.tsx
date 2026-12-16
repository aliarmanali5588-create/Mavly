import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowUpRight, BookOpen, Layers, Users } from 'lucide-react';
import homeBannerUrl from '../../../HomeBanner.avif';
import { MavlyButton } from '../MavlyButton';
import { PricingSection } from '../PricingSection';
import type { PlanChangeOutcome } from '../billing/MavlyCheckoutProvider';
import type {
  ChangePlanPreviewSnapshot,
  MavlyBillingCycle,
  MavlyPlanId,
} from '../../services/billingApi';
import { CreditPacksSection } from '../billing/CreditPacksSection';
import { CreditPurchaseResumeBanner } from '../billing/CreditPurchaseResumeBanner';
import { useEntitlements } from '../../hooks/useEntitlements';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

/* -------------------------------------------------------------------------- */
/* /dashboard/pricing — Identical Mavly Pricing Experience + HomeBanner       */
/* -------------------------------------------------------------------------- */
interface DashboardPricingPageProps {
  onNavigateToLogin: () => void;
  onSelectPlan?: (input: {
    plan: MavlyPlanId;
    cycle: 'monthly' | 'yearly';
  }) => void;
  onChangePlan?: (input: {
    plan: MavlyPlanId;
    cycle?: MavlyBillingCycle;
    preview?: ChangePlanPreviewSnapshot;
  }) => Promise<PlanChangeOutcome> | void;
  onManageBilling?: () => void;
  onResumeWork?: (jobId: string, projectId: string) => void;
}

export const DashboardPricingPage: React.FC<DashboardPricingPageProps> = ({
  onNavigateToLogin,
  onSelectPlan,
  onChangePlan,
  onManageBilling,
  onResumeWork,
}) => {
  const { entitlements } = useEntitlements();

  return (
    <div className="relative flex-1 w-full overflow-hidden bg-[var(--color-background)]">
      {/* Exact Homepage Hero Banner Background Treatment */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      >
        <img
          src={homeBannerUrl}
          alt=""
          decoding="async"
          className="mavly-banner-img h-full w-full scale-[1.01] object-cover object-center blur-[0.5px]"
        />
        <div
          className="absolute inset-0"
          style={{ background: 'var(--color-banner-overlay)' }}
        />
        <div
          className="absolute inset-x-0 bottom-0 h-28"
          style={{
            background:
              'linear-gradient(to bottom, transparent 0%, var(--color-background) 100%)',
          }}
        />
      </div>

      <div className="relative z-10">
        {onResumeWork && (
          <CreditPurchaseResumeBanner onResumeWork={onResumeWork} />
        )}
        <PricingSection
          variant="dashboard"
          currentPlanKey={entitlements?.planKey ?? null}
          currentSubscriptionStatus={entitlements?.subscriptionStatus ?? null}
          currentBillingCycle={entitlements?.billingInterval ?? null}
          onNavigateToLogin={onNavigateToLogin}
          onSelectPlan={onSelectPlan}
          onChangePlan={onChangePlan}
          onManageBilling={onManageBilling}
        />
        {/* Dashboard-only: one-time credit packs, below the subscription
            cards. The public landing pricing section is untouched. */}
        <CreditPacksSection />
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* /dashboard/docs — Documentation Guide (Frontend-Only)                      */
/* -------------------------------------------------------------------------- */
const DOC_TOPICS = [
  {
    title: '01. Writing clear website prompts',
    summary:
      'Describe the audience, visual tone, and core sections you need—such as an editorial hero, selected works, or pricing tiers.',
    detail:
      'In the Home dashboard composer, combine a concise brief with any starter template to outline the page structure before generation.',
  },
  {
    title: '02. Starting from templates',
    summary:
      'Choose among six domain templates including E-commerce Store, SaaS Landing Page, Portfolio, Restaurant, Agency, and Business.',
    detail:
      'Selecting a template attaches its starting structure directly to your prompt brief and can be cleared or switched at any time.',
  },
  {
    title: '03. Managing projects in All Websites',
    summary:
      'Filter demo projects in real time, rename entries inline, duplicate layouts, or archive items locally in your session.',
    detail:
      'The interactive workspace, live preview, and code editor routes will be connected in subsequent phases.',
  },
  {
    title: '04. Project structure & code standards',
    summary:
      'Mavly projects are organized around modular React components, TypeScript interfaces, and Tailwind CSS design tokens.',
    detail:
      'Every component maintains strict Porcelain (#FAFAF8) and Forest Green (#576A5A) visual discipline without hover elevation.',
  },
] as const;

export const DashboardDocsPage: React.FC<{ onNavigateHome: () => void }> = ({
  onNavigateHome,
}) => {
  const shouldReduceMotion = useReducedMotion();

  return (
    <div className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10">
      <div className="flex flex-col justify-between gap-4 border-b border-[var(--color-divider)] pb-6 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[28px]">
            Documentation
          </h1>
          <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
            Core concepts and workflow guides for Mavly Phase 1.
          </p>
        </div>

        <MavlyButton variant="secondary" size="sm" onClick={onNavigateHome}>
          <BookOpen className="h-3.5 w-3.5" strokeWidth={1.8} />
          <span>Open Composer</span>
        </MavlyButton>
      </div>

      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, ease: easeMinimal }}
        className="mt-7 grid grid-cols-1 gap-5 md:grid-cols-2"
      >
        {DOC_TOPICS.map((topic) => (
          <article
            key={topic.title}
            className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 transition-colors duration-200 hover:border-[var(--color-accent)]/45 sm:p-6"
          >
            <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--color-accent)]">
              <Layers className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>Guide</span>
            </div>
            <h2 className="mt-2 text-[17px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]">
              {topic.title}
            </h2>
            <p className="mt-2 text-[14px] leading-[1.6] text-[var(--color-text-secondary)]">
              {topic.summary}
            </p>
            <p className="mt-3 border-t border-[var(--color-divider)] pt-3 text-[13px] leading-[1.55] text-[var(--color-text-muted)]">
              {topic.detail}
            </p>
          </article>
        ))}
      </motion.div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* /dashboard/community — Mavly Community Channels                            */
/* -------------------------------------------------------------------------- */
const COMMUNITY_CHANNELS = [
  {
    name: 'Mavly on X',
    description:
      'Follow product updates, architectural design notes, and release milestones.',
    href: 'https://x.com/ashad_llc',
    handle: '@ashad_llc',
  },
  {
    name: 'Mavly on Peerlist',
    description:
      'Explore product launches, showcase builds, and builder discussions.',
    href: 'https://peerlist.io/founderofmavly',
    handle: 'peerlist.io/founderofmavly',
  },
  {
    name: 'Mavly on LinkedIn',
    description:
      'Connect with the Mavly team and follow studio engineering updates.',
    href: 'https://www.linkedin.com/in/founderofmavly/',
    handle: 'linkedin.com/in/founderofmavly',
  },
] as const;

export const DashboardCommunityPage: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();

  return (
    <div className="mx-auto w-full max-w-[1120px] px-4 pb-14 pt-6 sm:px-8 sm:pb-16 sm:pt-10">
      <div className="border-b border-[var(--color-divider)] pb-6">
        <h1 className="text-[24px] font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[28px]">
          Community
        </h1>
        <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
          Official Mavly channels for product updates and builder conversations.
        </p>
      </div>

      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, ease: easeMinimal }}
        className="mt-7 grid grid-cols-1 gap-5 md:grid-cols-3"
      >
        {COMMUNITY_CHANNELS.map((channel) => (
          <a
            key={channel.name}
            href={channel.href}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex flex-col justify-between rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 transition-colors duration-200 hover:border-[var(--color-accent)]/55 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] sm:p-6"
          >
            <div>
              <div className="flex items-center justify-between">
                <Users className="h-4 w-4 text-[var(--color-accent)]" strokeWidth={1.8} />
                <ArrowUpRight
                  className="h-4 w-4 text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent)]"
                  strokeWidth={1.8}
                />
              </div>
              <h2 className="mt-4 text-[16.5px] font-semibold text-[var(--color-text-primary)]">
                {channel.name}
              </h2>
              <p className="mt-2 text-[13.5px] leading-[1.6] text-[var(--color-text-secondary)]">
                {channel.description}
              </p>
            </div>

            <p className="mt-5 border-t border-[var(--color-divider)] pt-3 text-[12px] font-medium text-[var(--color-accent)]">
              {channel.handle}
            </p>
          </a>
        ))}
      </motion.div>
    </div>
  );
};
