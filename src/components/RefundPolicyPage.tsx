import React, { useEffect, useState, useRef } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, RefreshCw, ArrowUp, Menu } from 'lucide-react';

interface RefundPolicyPageProps {
  onNavigateHome: () => void;
}

export const RefundPolicyPage: React.FC<RefundPolicyPageProps> = ({ onNavigateHome }) => {
  const [activeSection, setActiveSection] = useState<string>('intro');
  const [mobileTocOpen, setMobileTocOpen] = useState<boolean>(false);
  const [showBackToTop, setShowBackToTop] = useState<boolean>(false);
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Refund and Cancellation Policy — Mavly';
    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    const handleScroll = () => {
      if (window.scrollY > 400) {
        setShowBackToTop(true);
      } else {
        setShowBackToTop(false);
      }
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    const headingElements = document.querySelectorAll('article h2[id], article h1[id]');
    observerRef.current = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setActiveSection(entry.target.id);
          }
        });
      },
      { rootMargin: '-80px 0% -60% 0%', threshold: 0.1 }
    );

    headingElements.forEach((el) => observerRef.current?.observe(el));

    return () => {
      observerRef.current?.disconnect();
    };
  }, []);

  const scrollToSection = (id: string) => {
    const element = document.getElementById(id);
    if (element) {
      const offset = 90;
      const bodyRect = document.body.getBoundingClientRect().top;
      const elementRect = element.getBoundingClientRect().top;
      const elementPosition = elementRect - bodyRect;
      const offsetPosition = elementPosition - offset;

      window.scrollTo({
        top: offsetPosition,
        behavior: 'smooth',
      });
      setActiveSection(id);
      setMobileTocOpen(false);
    }
  };

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const sections: Array<{ id: string; number: string; title: string }> = [
    { id: 'sec-1', number: '1', title: 'Introduction' },
    { id: 'sec-2', number: '2', title: 'Types of Purchases' },
    { id: 'sec-3', number: '3', title: 'Monthly Subscription Refund Policy' },
    { id: 'sec-4', number: '4', title: 'Accidental Monthly Subscription Purchase Exception' },
    { id: 'sec-5', number: '5', title: 'Yearly Subscription Cancellation and Refund Policy' },
    { id: 'sec-6', number: '6', title: 'Credit Pack Refund Policy' },
    { id: 'sec-7', number: '7', title: 'Subscription Cancellation' },
    { id: 'sec-8', number: '8', title: 'Subscription Renewal and Billing' },
    { id: 'sec-9', number: '9', title: 'Refund Request Procedure' },
    { id: 'sec-10', number: '10', title: 'Refund Processing Time' },
    { id: 'sec-11', number: '11', title: 'Refund Eligibility Summary' },
    { id: 'sec-12', number: '12', title: 'Exceptional Circumstances' },
    { id: 'sec-13', number: '13', title: 'Changes to Refund Policy' },
    { id: 'sec-14', number: '14', title: 'Contact Information' },
  ];

  return (
    <div className="min-h-[100dvh] w-full bg-[var(--color-background)] text-[var(--color-text-primary)] antialiased transition-colors duration-300">
      {/* Top Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--color-border)] bg-[var(--color-surface)]/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-4 sm:px-10">
          <a
            href="/"
            onClick={(event) => {
              event.preventDefault();
              onNavigateHome();
            }}
            className="inline-flex items-center gap-2 text-[14px] font-medium text-[var(--color-text-secondary)] transition-colors hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
            Back to home
          </a>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--color-accent)]">
            <RefreshCw className="h-4 w-4" />
            Billing & Refunds
          </div>
        </div>
      </header>

      {/* Mobile Table of Contents Bar */}
      <div className="sticky top-[57px] z-20 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-3 lg:hidden">
        <button
          onClick={() => setMobileTocOpen(!mobileTocOpen)}
          className="flex w-full items-center justify-between text-sm font-semibold text-[var(--color-text-primary)]"
        >
          <span className="flex items-center gap-2">
            <Menu className="h-4 w-4 text-[var(--color-accent)]" />
            Table of Contents (14 Sections)
          </span>
          {mobileTocOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>

        {mobileTocOpen && (
          <nav className="mt-3 max-h-[60vh] space-y-1 overflow-y-auto border-t border-[var(--color-border)] pt-3 text-xs">
            <button
              onClick={() => scrollToSection('intro')}
              className="block w-full text-left py-1.5 px-2 rounded hover:bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)]"
            >
              Introduction
            </button>
            {sections.map((sec) => (
              <button
                key={sec.id}
                onClick={() => scrollToSection(sec.id)}
                className={`block w-full text-left py-1.5 px-2 rounded transition-colors ${
                  activeSection === sec.id
                    ? 'bg-[var(--color-accent)]/10 font-medium text-[var(--color-accent)]'
                    : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]'
                }`}
              >
                {sec.number}. {sec.title}
              </button>
            ))}
          </nav>
        )}
      </div>

      <div className="mx-auto max-w-7xl px-5 py-10 sm:px-10 lg:grid lg:grid-cols-[300px_1fr] lg:gap-12 xl:grid-cols-[340px_1fr]">
        {/* Desktop Sticky Table of Contents Sidebar */}
        <aside className="hidden lg:block">
          <div className="sticky top-24 max-h-[calc(100vh-120px)] overflow-y-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-primary)]">
              Table of Contents
            </h3>
            <nav className="mt-4 space-y-1 text-xs">
              <button
                onClick={() => scrollToSection('intro')}
                className={`block w-full text-left py-1.5 px-2.5 rounded-lg transition-colors ${
                  activeSection === 'intro'
                    ? 'bg-[var(--color-accent)] font-semibold text-white'
                    : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                Introduction
              </button>
              {sections.map((sec) => (
                <button
                  key={sec.id}
                  onClick={() => scrollToSection(sec.id)}
                  className={`block w-full text-left py-1.5 px-2.5 rounded-lg transition-colors truncate ${
                    activeSection === sec.id
                      ? 'bg-[var(--color-accent)] font-semibold text-white'
                      : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
                  }`}
                  title={`${sec.number}. ${sec.title}`}
                >
                  {sec.number}. {sec.title}
                </button>
              ))}
            </nav>
          </div>
        </aside>

        {/* Main Refund Policy Content */}
        <main className="min-w-0">
          <div className="mb-10">
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--color-accent)]">
              Official Legal Document
            </p>
            <h1
              id="intro"
              className="mt-3 text-3xl font-extrabold tracking-tight text-[var(--color-text-primary)] sm:text-4xl"
            >
              Refund and Cancellation Policy
            </h1>
            <div className="mt-4 flex flex-wrap items-center gap-y-2 gap-x-6 text-sm text-[var(--color-text-secondary)]">
              <span><strong>Website:</strong> <a href="https://mavly.xyz" className="text-[var(--color-accent)] hover:underline" target="_blank" rel="noreferrer">https://mavly.xyz</a></span>
              <span><strong>Business:</strong> Mavly</span>
              <span><strong>Last Updated:</strong> December 15, 2026</span>
              <span><strong>Effective Date:</strong> December 15, 2026</span>
            </div>
          </div>

          <article className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 sm:p-12 shadow-sm space-y-12">
            {/* Introduction */}
            <div className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-lg font-bold text-[var(--color-text-primary)]">1. Introduction</h2>
              <p>This Refund and Cancellation Policy explains the conditions under which Users may cancel Mavly subscriptions and request refunds for eligible purchases.</p>
              <p>Mavly offers AI-powered website building services through free and paid subscription plans, as well as separately purchased credit packs.</p>
              <p>Because Mavly provides digital services and AI processing capabilities, refunds are governed by the type of purchase, credit consumption and applicable conditions described below.</p>
              <p>Please read this Policy carefully before purchasing a subscription or credit pack. By purchasing a paid Mavly plan or credit pack, you acknowledge that you have reviewed the applicable refund and cancellation conditions.</p>
              <p>Nothing in this Policy removes any mandatory rights available under applicable consumer protection laws.</p>
            </div>

            <hr className="border-[var(--color-border)]" />

            {/* Section 2 */}
            <section id="sec-2" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">2. Types of Purchases</h2>
              <p>This Policy covers:</p>
              <ul className="list-disc pl-5 space-y-2">
                <li><strong>2.1. Monthly Subscriptions:</strong> Recurring monthly subscription plans that provide access to specified features and monthly credit allowances.</li>
                <li><strong>2.2. Yearly Subscriptions:</strong> Annual subscription plans billed in advance for a twelve-month subscription period.</li>
                <li><strong>2.3. Credit Packs:</strong> Separately purchased credit packages that provide additional platform usage credits.</li>
              </ul>
              <p>Different refund conditions apply to each purchase category.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 3 */}
            <section id="sec-3" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">3. Monthly Subscription Refund Policy</h2>
              <p>Monthly subscription purchases are eligible for refunds under the following conditions:</p>
              
              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.1. No Credits Used — Eligible for Refund</h3>
              <p>If you purchased a monthly subscription and have not consumed even a single subscription credit during the applicable billing period, you are eligible to request a full refund.</p>
              <p>Conditions:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>No monthly subscription credits have been consumed.</li>
                <li>The refund request relates to the current monthly subscription purchase.</li>
                <li>You submit the request to <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a>.</li>
                <li>The request is subject to transaction and subscription verification.</li>
              </ul>
              <p>Eligible monthly subscription refunds will be processed in accordance with Section 10.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.2. One or More Credits Used — No Standard Refund</h3>
              <p>If you have consumed even one credit from your monthly subscription entitlement, the subscription is considered used for the purposes of the standard refund policy.</p>
              <p>Therefore:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Consuming 1 credit makes the monthly subscription non-refundable under the standard cancellation rule.</li>
                <li>Consuming 5 credits makes it non-refundable.</li>
                <li>Consuming all allocated credits makes it non-refundable.</li>
              </ul>
              <p>The same rule applies regardless of whether you generated one page, a complete website or a larger project. A User cannot obtain a standard monthly subscription refund after consuming any subscription credit.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 4 */}
            <section id="sec-4" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">4. Accidental Monthly Subscription Purchase Exception</h2>
              <p>Mavly understands that a User may occasionally select the wrong monthly plan or accidentally complete a purchase. A limited one-time exception is available for genuine accidental monthly subscription purchases.</p>
              <p>Examples include accidentally selecting the wrong monthly plan, accidentally completing a monthly subscription purchase, or an unintended duplicate monthly subscription purchase.</p>
              
              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">Eligibility Conditions</h3>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>You must email <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a> within 24 hours of the original transaction.</li>
                <li>The request must relate to a genuine mistaken monthly subscription purchase.</li>
                <li>The exception is available only once per account.</li>
                <li>A maximum of one subscription credit may have been consumed.</li>
                <li>The subscription must not have been substantially used.</li>
                <li>The User must cooperate with transaction verification.</li>
              </ul>
              <p>This exception may allow a refund even where one credit has been consumed, but is not intended for ordinary change-of-mind requests or intentional use followed by a refund request.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 5 */}
            <section id="sec-5" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">5. Yearly Subscription Cancellation and Refund Policy</h2>
              <p>Users may cancel their yearly subscription at any time. Cancellation is permitted, but cancellation does not create a refund entitlement.</p>
              
              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">5.1. No Refund for Yearly Plans</h3>
              <p>Yearly subscription payments are non-refundable once successfully purchased and activated, subject to mandatory legal rights. This applies regardless of whether the User consumed credits, generated a website, actively used the platform, or how many months remain in the annual subscription.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">5.2. No Partial or Pro-Rated Refund</h3>
              <p>Mavly does not provide voluntary partial or pro-rated refunds for unused portions of yearly subscription periods.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">5.3. Automatic Renewal Cancellation</h3>
              <p>Users may cancel their yearly subscription to prevent future renewal charges. Where supported by the active subscription, paid access may continue until the end of the already-paid subscription period.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 6 */}
            <section id="sec-6" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">6. Credit Pack Refund Policy</h2>
              <p>Credit packs are separately purchased digital usage products. <strong>All standalone credit pack purchases are non-refundable.</strong></p>
              <p>This applies whether the purchased credits are completely unused, partially used, or fully consumed. Credit packs cannot ordinarily be returned or exchanged for money.</p>
              <p>Any mandatory statutory rights relating to duplicate charges, payment errors or non-delivery of a purchased service remain unaffected.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 7 */}
            <section id="sec-7" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">7. Subscription Cancellation</h2>
              <p>Users may cancel either their monthly or yearly subscription at any time through available account billing controls or by emailing <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a>.</p>
              <p>Cancellation stops future recurring renewal charges. Cancelling a plan does not automatically initiate a refund; refund eligibility remains governed by Sections 3 and 4.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 8 */}
            <section id="sec-8" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">8. Subscription Renewal and Billing</h2>
              <p>Monthly and yearly plans automatically renew according to billing terms disclosed during purchase. Users are responsible for understanding the selected billing period. Duplicate payments will be investigated and corrected where appropriate.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 9 */}
            <section id="sec-9" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">9. Refund Request Procedure</h2>
              <p>To request an eligible refund, email <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a> with your registered account email, transaction ID or payment reference, purchased plan, purchase date, and reason for the refund request.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 10 */}
            <section id="sec-10" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">10. Refund Processing Time</h2>
              <p>Approved refunds will be initiated within <strong>7–10 business days</strong> after review and approval, and will generally be sent to the original payment method.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 11 */}
            <section id="sec-11" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">11. Refund Eligibility Summary</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[var(--color-border)] text-[var(--color-text-primary)]">
                      <th className="py-2.5 px-3 font-semibold">Purchase Type</th>
                      <th className="py-2.5 px-3 font-semibold">Refund Conditions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    <tr>
                      <td className="py-2.5 px-3">Monthly plan — 0 credits consumed</td>
                      <td className="py-2.5 px-3 text-[var(--color-accent)] font-medium">Eligible for full refund</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-3">Monthly plan — 1 or more credits consumed</td>
                      <td className="py-2.5 px-3">No standard refund</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-3">Accidental monthly purchase (within 24h, max 1 credit used)</td>
                      <td className="py-2.5 px-3">Eligible for one-time exception after verification</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-3">Yearly subscription cancellation</td>
                      <td className="py-2.5 px-3">No voluntary refund</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-3">Credit pack (unused / partially used / fully used)</td>
                      <td className="py-2.5 px-3">Non-refundable</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-3">Verified duplicate payment</td>
                      <td className="py-2.5 px-3 text-[var(--color-accent)] font-medium">Investigated and corrected</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 12 */}
            <section id="sec-12" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">12. Exceptional Circumstances</h2>
              <p>Mavly investigates duplicate transactions, unauthorized transactions, payment collected without successful subscription activation, un-delivered credit packs, and technical payment failures. Mandatory consumer rights always take precedence.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 13 */}
            <section id="sec-13" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">13. Changes to Refund Policy</h2>
              <p>Mavly may update this Refund and Cancellation Policy to reflect service changes, payment provider requirements or legal obligations. Updated versions will be published on <a href="https://mavly.xyz" className="text-[var(--color-accent)] hover:underline">https://mavly.xyz</a>.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 14 */}
            <section id="sec-14" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">14. Contact Information</h2>
              <p>For subscription cancellation, refund requests, billing disputes and other payment-related inquiries:</p>
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-5 space-y-2 text-sm">
                <p><strong>Business / Brand Name:</strong> Mavly</p>
                <p><strong>Business Structure:</strong> Sole Proprietorship</p>
                <p><strong>Proprietor:</strong> Mohammad Ashad</p>
                <p><strong>Registered Business Address:</strong><br />Benar Road, Parvati Nagar,<br />Jaipur, Rajasthan – 302012,<br />India.</p>
                <p><strong>Official Email:</strong> <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
                <p><strong>Jurisdiction:</strong> Jaipur, Rajasthan, India.</p>
              </div>
            </section>
          </article>

          {/* Back to Top Floating Button */}
          {showBackToTop && (
            <button
              onClick={scrollToTop}
              className="fixed bottom-6 right-6 z-40 flex items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2.5 text-xs font-semibold text-[var(--color-text-primary)] shadow-lg transition-all hover:bg-[var(--color-accent)] hover:text-white focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
              aria-label="Back to top"
            >
              <ArrowUp className="h-4 w-4" />
              Top
            </button>
          )}
        </main>
      </div>
    </div>
  );
};
