import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { MavlyLogo } from './MavlyLogo';
import type { HomepageSectionId } from './Navbar';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

export type LegalRoute =
  | '/terms'
  | '/privacy'
  | '/refund-policy'
  | '/cookie-policy'
  | '/acceptable-use'
  | '/cookies';

interface FooterProps {
  onResetHome: () => void;
  onNavigateToSection: (sectionId: HomepageSectionId) => void;
  onNavigateToLegal: (route: LegalRoute) => void;
}

const LinkedInIcon: React.FC = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-110 motion-reduce:group-hover:scale-100"
  >
    <path d="M19 3A2 2 0 0 1 21 5V19A2 2 0 0 1 19 21H5A2 2 0 0 1 3 19V5A2 2 0 0 1 5 3H19ZM18.5 18.5V13.2A3.26 3.26 0 0 0 15.24 9.94C14.39 9.94 13.4 10.46 12.92 11.24V10.13H10.13V18.5H12.92V13.57C12.92 12.8 13.54 12.17 14.31 12.17A1.4 1.4 0 0 1 15.71 13.57V18.5H18.5ZM6.88 8.56A1.68 1.68 0 0 0 8.56 6.88C8.56 5.95 7.81 5.19 6.88 5.19A1.69 1.69 0 0 0 5.19 6.88C5.19 7.81 5.95 8.56 6.88 8.56ZM8.27 18.5V10.13H5.5V18.5H8.27Z" />
  </svg>
);

const PeerlistIcon: React.FC = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-110 motion-reduce:group-hover:scale-100"
  >
    <rect
      x="3"
      y="3"
      width="18"
      height="18"
      rx="4.5"
      stroke="currentColor"
      strokeWidth="1.9"
    />
    <path
      d="M9.5 16.5V8H13C14.6569 8 16 9.34315 16 11C16 12.6569 14.6569 14 13 14H9.5"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const XIcon: React.FC = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-110 motion-reduce:group-hover:scale-100"
  >
    <path d="M18.244 2.25H21.552L14.325 10.51L22.827 21.75H16.17L10.956 14.933L4.99 21.75H1.68L9.41 12.915L1.254 2.25H8.08L12.793 8.481L18.244 2.25ZM17.083 19.77H18.916L7.084 4.126H5.117L17.083 19.77Z" />
  </svg>
);

const PRODUCT_LINKS: Array<{
  label: string;
  href: string;
  sectionId: HomepageSectionId;
}> = [
  { label: 'Features', href: '/#features', sectionId: 'features' },
  {
    label: 'Website Showcase',
    href: '/#website-showcase',
    sectionId: 'website-showcase',
  },
  { label: 'Pricing', href: '/#pricing', sectionId: 'pricing' },
  { label: 'FAQ', href: '/#faq', sectionId: 'faq' },
];

const LEGAL_LINKS: Array<{
  label: string;
  route: LegalRoute;
}> = [
  { label: 'Terms & Conditions', route: '/terms' },
  { label: 'Privacy Policy', route: '/privacy' },
  { label: 'Refund Policy', route: '/refund-policy' },
  { label: 'Cookie Policy', route: '/cookie-policy' },
  { label: 'Acceptable Use', route: '/acceptable-use' },
];

const SOCIAL_LINKS = [
  {
    id: 'linkedin',
    href: 'https://www.linkedin.com/in/founderofmavly/',
    ariaLabel: 'Mavly on LinkedIn (opens in a new tab)',
    icon: LinkedInIcon,
  },
  {
    id: 'peerlist',
    href: 'https://peerlist.io/founderofmavly',
    ariaLabel: 'Mavly on Peerlist (opens in a new tab)',
    icon: PeerlistIcon,
  },
  {
    id: 'x',
    href: 'https://x.com/ashad_llc',
    ariaLabel: 'Mavly on X (opens in a new tab)',
    icon: XIcon,
  },
] as const;

export const Footer: React.FC<FooterProps> = ({
  onResetHome,
  onNavigateToSection,
  onNavigateToLegal,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const currentYear = new Date().getFullYear();

  return (
    <footer className="w-full border-t border-[var(--color-border)] bg-[var(--color-background)] px-4 pt-14 pb-10 sm:px-10 sm:pt-20 sm:pb-12">
      <div className="mx-auto max-w-[1200px]">
        {/* Four Logical Footer Areas */}
        <div className="grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-[minmax(240px,1.5fr)_1fr_1fr_1fr] lg:gap-12">
          {/* AREA 01 — BRAND */}
          <motion.div
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.45, delay: 0, ease: easeMinimal }}
            className="sm:col-span-2 lg:col-span-1"
          >
            <MavlyLogo size="footer" onClick={onResetHome} />
            <p className="mt-4 max-w-[30ch] text-[14px] leading-[1.6] text-[var(--color-text-secondary)]">
              An AI-powered website builder that turns ideas into websites.
            </p>
          </motion.div>

          {/* AREA 02 — PRODUCT */}
          <motion.nav
            aria-label="Product navigation"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.45, delay: 0.06, ease: easeMinimal }}
          >
            <h3 className="text-[12px] font-medium tracking-[0.06em] uppercase text-[var(--color-text-muted)]">
              Product
            </h3>
            <ul className="mt-4 space-y-2.5">
              {PRODUCT_LINKS.map((item) => (
                <li key={item.sectionId}>
                  <a
                    href={item.href}
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigateToSection(item.sectionId);
                    }}
                    className="mavly-underline-link rounded-sm text-[14px] text-[var(--color-text-secondary)] transition-colors duration-200 hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </motion.nav>

          {/* AREA 03 — LEGAL */}
          <motion.nav
            aria-label="Legal navigation"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.45, delay: 0.12, ease: easeMinimal }}
          >
            <h3 className="text-[12px] font-medium tracking-[0.06em] uppercase text-[var(--color-text-muted)]">
              Legal
            </h3>
            <ul className="mt-4 space-y-2.5">
              {LEGAL_LINKS.map((item) => (
                <li key={item.route}>
                  <a
                    href={item.route}
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigateToLegal(item.route);
                    }}
                    className="mavly-underline-link rounded-sm text-[14px] text-[var(--color-text-secondary)] transition-colors duration-200 hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </motion.nav>

          {/* AREA 04 — SOCIAL LINKS (ICONS ONLY) */}
          <motion.div
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.45, delay: 0.18, ease: easeMinimal }}
          >
            <h3 className="text-[12px] font-medium tracking-[0.06em] uppercase text-[var(--color-text-muted)]">
              Social
            </h3>
            <ul className="mt-4 flex items-center gap-3">
              {SOCIAL_LINKS.map((social) => {
                const IconComponent = social.icon;
                return (
                  <li key={social.id}>
                    <a
                      href={social.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={social.ariaLabel}
                      className="group flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] transition-colors duration-200 hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-background)]"
                    >
                      <IconComponent />
                    </a>
                  </li>
                );
              })}
            </ul>
          </motion.div>
        </div>

        {/* Footer Bottom Bar */}
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true, amount: 0.2 }}
          transition={{ duration: 0.45, delay: 0.2, ease: easeMinimal }}
          className="mt-14 flex flex-col items-start justify-between gap-4 border-t border-[var(--color-border)] pt-7 text-[13px] text-[var(--color-text-muted)] sm:flex-row sm:items-center"
        >
          <p className="tabular-nums">
            &copy; {currentYear} Mavly. All rights reserved.
          </p>

          <div className="flex flex-wrap items-center gap-6">
            <a
              href="/privacy"
              onClick={(e) => {
                e.preventDefault();
                onNavigateToLegal('/privacy');
              }}
              className="mavly-underline-link rounded-sm transition-colors duration-200 hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30"
            >
              Privacy Policy
            </a>
            <a
              href="/terms"
              onClick={(e) => {
                e.preventDefault();
                onNavigateToLegal('/terms');
              }}
              className="mavly-underline-link rounded-sm transition-colors duration-200 hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30"
            >
              Terms &amp; Conditions
            </a>
          </div>
        </motion.div>
      </div>
    </footer>
  );
};
