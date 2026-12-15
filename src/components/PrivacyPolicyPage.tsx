import React, { useEffect, useState, useRef } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, ShieldCheck, ArrowUp, Menu } from 'lucide-react';

interface PrivacyPolicyPageProps {
  onNavigateHome: () => void;
}

export const PrivacyPolicyPage: React.FC<PrivacyPolicyPageProps> = ({ onNavigateHome }) => {
  const [activeSection, setActiveSection] = useState<string>('intro');
  const [mobileTocOpen, setMobileTocOpen] = useState<boolean>(false);
  const [showBackToTop, setShowBackToTop] = useState<boolean>(false);
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Privacy Policy — Mavly';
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
    { id: 'sec-2', number: '2', title: 'Who We Are' },
    { id: 'sec-3', number: '3', title: 'Information We Collect' },
    { id: 'sec-4', number: '4', title: 'How We Use Information' },
    { id: 'sec-5', number: '5', title: 'AI Services and Third-Party Model Providers' },
    { id: 'sec-6', number: '6', title: 'Bring Your Own Key (BYOK)' },
    { id: 'sec-7', number: '7', title: 'Payments and Third-Party Payment Providers' },
    { id: 'sec-8', number: '8', title: 'Website Publishing and Hosting' },
    { id: 'sec-9', number: '9', title: 'Sharing and Disclosure of Information' },
    { id: 'sec-10', number: '10', title: 'International Data Transfers' },
    { id: 'sec-11', number: '11', title: 'Data Retention' },
    { id: 'sec-12', number: '12', title: 'Data Security' },
    { id: 'sec-13', number: '13', title: 'Your Privacy Rights' },
    { id: 'sec-14', number: '14', title: 'Account Deletion and Data Removal' },
    { id: 'sec-15', number: '15', title: "Children's Privacy" },
    { id: 'sec-16', number: '16', title: 'Cookies and Browser Storage' },
    { id: 'sec-17', number: '17', title: 'Third-Party Websites' },
    { id: 'sec-18', number: '18', title: 'Data Breaches and Security Incidents' },
    { id: 'sec-19', number: '19', title: 'Changes to This Privacy Policy' },
    { id: 'sec-20', number: '20', title: 'Contact and Privacy Complaints' },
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
            <ShieldCheck className="h-4 w-4" />
            Privacy & Data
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
            Table of Contents (20 Sections)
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

        {/* Main Privacy Policy Content */}
        <main className="min-w-0">
          <div className="mb-10">
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--color-accent)]">
              Official Legal Document
            </p>
            <h1
              id="intro"
              className="mt-3 text-3xl font-extrabold tracking-tight text-[var(--color-text-primary)] sm:text-4xl"
            >
              Privacy Policy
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
              <p>Welcome to Mavly.</p>
              <p>
                Mavly is an AI-powered website building platform operated as an individual business under a sole proprietorship structure in India.
              </p>
              <p>We value the privacy of our users and are committed to handling personal information responsibly.</p>
              <p>
                This Privacy Policy explains how Mavly collects, uses, stores, processes, shares and protects information when you access our website, create an account, generate websites, use AI-powered features, purchase subscriptions or otherwise interact with our Services.
              </p>
              <p>This Policy applies to:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Visitors to https://mavly.xyz.</li>
                <li>Registered Mavly users.</li>
                <li>Free and paid subscribers.</li>
                <li>Individuals using Mavly&apos;s website generation tools.</li>
                <li>Users connecting third-party integrations.</li>
                <li>Individuals contacting our support or legal team.</li>
              </ul>
              <p>By accessing or using Mavly, you acknowledge this Privacy Policy.</p>
              <p>
                Where processing requires consent under applicable law, we will obtain consent through an appropriate mechanism rather than treating mere access to this document as universal consent.
              </p>
            </div>

            <hr className="border-[var(--color-border)]" />

            {/* Section 2 */}
            <section id="sec-2" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">2. Who We Are</h2>
              <p>Mavly is operated by an individual proprietor.</p>
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-5 space-y-2 text-sm">
                <p><strong>Business / Brand Name:</strong> Mavly</p>
                <p><strong>Business Structure:</strong> Sole Proprietorship</p>
                <p><strong>Proprietor&apos;s Full Legal Name:</strong> Mohammad Ashad</p>
                <p><strong>Registered Business Address:</strong><br />Benar Road, Parvati Nagar,<br />Jaipur, Rajasthan – 302012,<br />India.</p>
                <p><strong>Privacy and Legal Contact:</strong> <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
              </div>
              <p>For privacy-related requests, complaints or questions, contact legal@mavly.xyz.</p>
              <p>Mavly will identify the applicable Data Fiduciary or other responsible legal role according to the services and processing activities actually performed.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 3 */}
            <section id="sec-3" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">3. Information We Collect</h2>
              <p>Depending on how you use Mavly, we may collect or process the following categories of information:</p>
              
              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.1. Account and Registration Information</h3>
              <p>When you create an account, we may process:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Name.</li>
                <li>Email address.</li>
                <li>Authentication identifiers.</li>
                <li>Account preferences.</li>
                <li>Account creation date.</li>
                <li>Account status.</li>
                <li>Login and authentication records.</li>
                <li>Other information you voluntarily provide.</li>
              </ul>
              <p>Authentication credentials and passwords are handled according to the actual authentication provider&apos;s implementation.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.2. Project and Website Information</h3>
              <p>When you create or manage projects, we may process:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Project names.</li>
                <li>Website source code.</li>
                <li>Project files.</li>
                <li>Website configurations.</li>
                <li>Design preferences.</li>
                <li>Project descriptions.</li>
                <li>Deployment information.</li>
                <li>Domain information.</li>
                <li>Generated website content.</li>
                <li>Project activity records.</li>
              </ul>
              <p>This information is required to provide the website building and project management services.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.3. AI Prompts and Generated Content</h3>
              <p>When you use Mavly&apos;s AI features, we may process:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Text prompts.</li>
                <li>Instructions submitted to AI agents.</li>
                <li>Uploaded files and reference materials.</li>
                <li>Project context.</li>
                <li>Source code.</li>
                <li>AI-generated code.</li>
                <li>Generated text and images.</li>
                <li>AI interaction records.</li>
                <li>Generation history and relevant diagnostics.</li>
              </ul>
              <p>This information is processed to understand your instructions and generate or modify your website projects.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.4. Billing and Payment Information</h3>
              <p>When you purchase a subscription or credits, we may process:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Transaction identifiers.</li>
                <li>Payment status.</li>
                <li>Subscription details.</li>
                <li>Selected plan.</li>
                <li>Payment amount.</li>
                <li>Currency.</li>
                <li>Billing dates.</li>
                <li>Invoice information.</li>
                <li>Refund information.</li>
                <li>Payment-provider reference identifiers.</li>
                <li>Other billing information required for accounting and support.</li>
              </ul>
              <p>Payment card and banking details may be handled directly by external payment providers. The exact payment information available to Mavly depends on the provider and integration.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.5. Subscription and Credit Information</h3>
              <p>We may process:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Current subscription plan.</li>
                <li>Subscription start and renewal dates.</li>
                <li>Subscription cancellation status.</li>
                <li>Credit balances.</li>
                <li>Credit allocation records.</li>
                <li>Credit consumption records.</li>
                <li>Purchased credit packs.</li>
                <li>Failed generation records.</li>
                <li>Refund eligibility records.</li>
                <li>Usage history.</li>
              </ul>
              <p>This information is used to manage subscriptions, credit balances, account entitlements and billing support.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.6. Technical and Device Information</h3>
              <p>When you access Mavly, technical information may be collected through the platform and its providers, including:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>IP address.</li>
                <li>Browser type.</li>
                <li>Operating system.</li>
                <li>Device information.</li>
                <li>Session information.</li>
                <li>Request timestamps.</li>
                <li>Network information.</li>
                <li>Error and diagnostic records.</li>
                <li>Security-related events.</li>
              </ul>
              <p>The exact data collected depends on actual system implementation.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.7. Communication and Support Information</h3>
              <p>If you contact Mavly, we may process:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Your email address.</li>
                <li>Messages and correspondence.</li>
                <li>Support requests.</li>
                <li>Screenshots or attachments you submit.</li>
                <li>Billing disputes.</li>
                <li>Refund requests.</li>
                <li>Legal notices.</li>
                <li>Relevant communication history.</li>
              </ul>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">3.8. Cookies and Similar Technologies</h3>
              <p>Mavly may use cookies, browser storage and similar technologies for purposes such as authentication, maintaining user sessions, remembering preferences, security, platform functionality and analytics where enabled.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 4 */}
            <section id="sec-4" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">4. How We Use Information</h2>
              <p>Mavly may use personal information for the following purposes:</p>
              
              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.1. Providing Services</h3>
              <p>To create and manage accounts, authenticate Users, generate websites, process AI prompts, store and manage projects, enable website previews, publish websites, manage domains and deployments, and provide available integrations.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.2. Payments and Subscriptions</h3>
              <p>To process subscription purchases, verify payments, activate subscriptions, manage renewals, track credit usage, handle cancellations, process eligible refunds, and prevent duplicate or fraudulent transactions.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.3. AI Processing</h3>
              <p>To understand User instructions, process prompts, provide AI-assisted development and generate requested outputs.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.4. Security and Fraud Prevention</h3>
              <p>To detect unauthorized access, investigate suspicious transactions, prevent account abuse, protect platform infrastructure, detect malicious activities, and enforce applicable usage restrictions.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.5. Customer Support</h3>
              <p>To respond to questions, troubleshoot problems, investigate billing issues and assist Users.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.6. Platform Improvement</h3>
              <p>To understand errors, performance, feature usage and operational issues and improve our Services.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.7. Legal Compliance</h3>
              <p>To comply with applicable laws, legal requests, accounting requirements and other legitimate legal obligations.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.8. Communications</h3>
              <p>To send essential service messages relating to account security, subscription status, payment confirmations, billing, service changes and important legal updates.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 5 */}
            <section id="sec-5" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">5. AI Services and Third-Party Model Providers</h2>
              <p>AI generation is a central part of Mavly.</p>
              <p>When you use AI-powered functionality, your prompts, relevant project context, files or code may be transmitted to third-party AI providers to process your request.</p>
              <p>5.1. The information transmitted depends on the operation you request.</p>
              <p>5.2. Third-party AI providers may process submitted information under their own applicable agreements and privacy policies.</p>
              <p>5.3. Different providers may have different retention, logging and model-training policies.</p>
              <p>5.4. Mavly will not make unsupported promises about whether a third-party provider retains submitted content or uses it for model training.</p>
              <p>5.5. Users should avoid submitting highly sensitive personal information or confidential material unless they are authorized to do so and understand the relevant processing arrangements.</p>
              <p>5.6. Mavly may use third-party providers to facilitate model selection, routing, processing and AI generation.</p>
              <p>5.7. If a User selects a model through a supported BYOK integration, the applicable provider&apos;s policies may also govern that processing.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 6 */}
            <section id="sec-6" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">6. Bring Your Own Key (BYOK)</h2>
              <p>Mavly may allow eligible Users to connect their own API keys from supported third-party AI providers.</p>
              <p>When you use BYOK:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>You provide or connect third-party credentials.</li>
                <li>Mavly processes those credentials as necessary to provide the requested functionality.</li>
                <li>Your third-party account remains subject to that provider&apos;s terms.</li>
                <li>Third-party providers may charge you independently.</li>
                <li>You are responsible for monitoring your provider usage and billing.</li>
              </ul>
              <p>Mavly will handle connected credentials according to its actual credential-storage and security implementation.</p>
              <p>Users should never share their API keys publicly or include them in website content intended for public distribution.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 7 */}
            <section id="sec-7" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">7. Payments and Third-Party Payment Providers</h2>
              <p>Mavly may use external payment processors to process subscriptions and credit purchases.</p>
              <p>When you make a payment:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>The payment provider may collect necessary payment details.</li>
                <li>Mavly may receive transaction references and payment confirmations.</li>
                <li>Subscription status may be updated based on payment-provider notifications.</li>
                <li>Billing and refund records may be retained for accounting and support.</li>
              </ul>
              <p>Payment providers operate under their own terms and privacy policies. Mavly does not control the independent privacy practices of external payment processors.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 8 */}
            <section id="sec-8" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">8. Website Publishing and Hosting</h2>
              <p>Mavly may use third-party infrastructure to host, publish or deploy User-generated websites.</p>
              <p>For this purpose, relevant project files and deployment information may be transmitted to external infrastructure providers, including source code, build files, deployment configurations, environment configuration metadata, domain information, deployment logs and technical error records.</p>
              <p>Websites published using Mavly may independently collect information from their own visitors. Users who publish websites are responsible for determining what information their websites collect and providing appropriate privacy notices and consent mechanisms.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 9 */}
            <section id="sec-9" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">9. Sharing and Disclosure of Information</h2>
              <p>Mavly may share relevant information with the following categories of recipients where necessary:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li><strong>9.1. Infrastructure Providers:</strong> For database, storage, hosting, deployment, networking, security and platform operations.</li>
                <li><strong>9.2. AI Providers:</strong> For AI model inference, prompt processing and generation requests.</li>
                <li><strong>9.3. Payment Providers:</strong> For payment processing, subscription management and refunds.</li>
                <li><strong>9.4. Email Providers:</strong> For authentication messages, transactional notifications and support communications.</li>
                <li><strong>9.5. Security and Monitoring Providers:</strong> For fraud prevention, error monitoring and service reliability, where implemented.</li>
                <li><strong>9.6. Legal and Regulatory Authorities:</strong> Where required by applicable law, valid legal process or a lawful government request.</li>
              </ul>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 10 */}
            <section id="sec-10" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">10. International Data Transfers</h2>
              <p>Some service providers used by Mavly may operate outside India.</p>
              <p>Where personal information is processed or stored outside India, applicable data protection requirements and transfer restrictions will be considered.</p>
              <p>Mavly will not claim that data is stored exclusively in India unless this is verified for every relevant service and system.</p>
              <p>Where legally required, appropriate safeguards and disclosures will be provided.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 11 */}
            <section id="sec-11" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">11. Data Retention</h2>
              <p>Mavly retains information only for as long as reasonably necessary for the purposes described in this Policy or as otherwise permitted or required by applicable law.</p>
              <p>Retention decisions may depend on account activity, active subscriptions, project requirements, legal obligations, fraud prevention, security investigations, and backup and recovery requirements.</p>
              <p>Mavly will not promise immediate deletion of all copies if backups, legal records or other lawful retention obligations apply.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 12 */}
            <section id="sec-12" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">12. Data Security</h2>
              <p>Mavly takes reasonable steps to protect information against unauthorized access, accidental loss, unauthorized modification, disclosure, misuse and destruction.</p>
              <p>Security measures depend on the actual infrastructure and may include technical, organizational and access-control safeguards.</p>
              <p>No internet-based system can guarantee absolute security. Users are responsible for protecting their accounts, passwords and API credentials.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 13 */}
            <section id="sec-13" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">13. Your Privacy Rights</h2>
              <p>Subject to applicable law and its commencement provisions, you may have rights relating to your personal information, including requesting information about personal data being processed, requesting correction of inaccurate information, requesting deletion where legally available, withdrawing consent, and raising privacy-related grievances.</p>
              <p>To make a request, email: <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
              <p>We may request reasonable information to verify your identity and protect your account.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 14 */}
            <section id="sec-14" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">14. Account Deletion and Data Removal</h2>
              <p>You may request account deletion through available account controls or by contacting <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a>.</p>
              <p>After receiving a valid request, Mavly will review and process the request according to its actual deletion functionality and applicable laws.</p>
              <p>Some information may be retained where required for legal compliance, payment records, security or dispute resolution.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 15 */}
            <section id="sec-15" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">15. Children&apos;s Privacy</h2>
              <p>Mavly is intended for individuals who have the legal capacity to enter into a binding agreement.</p>
              <p>The Services are not intentionally designed to collect personal information from children without legally required authorization.</p>
              <p>If Mavly becomes aware that personal information has been collected in circumstances requiring parental or guardian authorization and that authorization is absent, appropriate action will be taken in accordance with applicable law.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 16 */}
            <section id="sec-16" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">16. Cookies and Browser Storage</h2>
              <p>Mavly may use cookies or browser storage to maintain essential application functionality, login sessions, authentication, preferences, security, user experience and analytics where enabled.</p>
              <p>Users may manage available browser cookie settings. Where legally required, Mavly will obtain appropriate consent before using non-essential cookies or tracking technologies.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 17 */}
            <section id="sec-17" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">17. Third-Party Websites</h2>
              <p>Mavly may contain links to external websites and services. We are not responsible for the privacy practices, content or policies of independent third-party websites.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 18 */}
            <section id="sec-18" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">18. Data Breaches and Security Incidents</h2>
              <p>If a personal data breach occurs, Mavly will investigate the incident and take reasonable steps to contain and address it.</p>
              <p>Where required by applicable law, Mavly will notify the relevant individuals and authorities within applicable timelines.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 19 */}
            <section id="sec-19" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">19. Changes to This Privacy Policy</h2>
              <p>Mavly may update this Privacy Policy to reflect changes in platform functionality, data collection, AI services, third-party providers, security practices, legal requirements or business operations.</p>
              <p>Material updates will be reflected on the official Mavly website with a revised Last Updated date.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 20 */}
            <section id="sec-20" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">20. Contact and Privacy Complaints</h2>
              <p>For privacy-related questions, data requests, complaints or legal inquiries, contact:</p>
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-5 space-y-2 text-sm">
                <p><strong>Business / Brand Name:</strong> Mavly</p>
                <p><strong>Business Structure:</strong> Sole Proprietorship</p>
                <p><strong>Proprietor:</strong> Mohammad Ashad</p>
                <p><strong>Registered Business Address:</strong><br />Benar Road, Parvati Nagar,<br />Jaipur, Rajasthan – 302012,<br />India.</p>
                <p><strong>Legal and Privacy Email:</strong> <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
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
