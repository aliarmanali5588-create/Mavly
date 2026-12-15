import React, { useEffect, useState, useRef } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, FileText, ExternalLink, ArrowUp, Menu } from 'lucide-react';

interface TermsPageProps {
  onNavigateHome: () => void;
}

interface Section {
  id: string;
  number: string;
  title: string;
  content: React.ReactNode;
}

export const TermsPage: React.FC<TermsPageProps> = ({ onNavigateHome }) => {
  const [activeSection, setActiveSection] = useState<string>('intro');
  const [mobileTocOpen, setMobileTocOpen] = useState<boolean>(false);
  const [showBackToTop, setShowBackToTop] = useState<boolean>(false);
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Terms and Conditions — Mavly';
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
    { id: 'sec-1', number: '1', title: 'Definitions' },
    { id: 'sec-2', number: '2', title: 'Eligibility and Acceptance' },
    { id: 'sec-3', number: '3', title: 'Description of Services' },
    { id: 'sec-4', number: '4', title: 'Account Registration and Security' },
    { id: 'sec-5', number: '5', title: 'AI Website Generation and Generated Output' },
    { id: 'sec-6', number: '6', title: 'Intellectual Property and Ownership' },
    { id: 'sec-7', number: '7', title: 'User Responsibilities and Acceptable Use' },
    { id: 'sec-8', number: '8', title: 'Subscriptions and Paid Plans' },
    { id: 'sec-9', number: '9', title: 'Payments, Billing and Taxes' },
    { id: 'sec-10', number: '10', title: 'Credits and Usage Limits' },
    { id: 'sec-11', number: '11', title: 'Refunds and Cancellation' },
    { id: 'sec-12', number: '12', title: 'Website Publishing, Hosting and Deployment' },
    { id: 'sec-13', number: '13', title: 'Domains and Website Addresses' },
    { id: 'sec-14', number: '14', title: 'BYOK and Third-Party AI Providers' },
    { id: 'sec-15', number: '15', title: 'Third-Party Services and Integrations' },
    { id: 'sec-16', number: '16', title: 'Privacy and Personal Data' },
    { id: 'sec-17', number: '17', title: 'Security and Platform Integrity' },
    { id: 'sec-18', number: '18', title: 'Service Availability and Modifications' },
    { id: 'sec-19', number: '19', title: 'Suspension and Termination' },
    { id: 'sec-20', number: '20', title: 'Indemnification' },
    { id: 'sec-21', number: '21', title: 'Limitation of Liability' },
    { id: 'sec-22', number: '22', title: 'Disclaimers' },
    { id: 'sec-23', number: '23', title: 'Complaints and Dispute Resolution' },
    { id: 'sec-24', number: '24', title: 'Governing Law and Jurisdiction' },
    { id: 'sec-25', number: '25', title: 'Changes to These Terms' },
    { id: 'sec-26', number: '26', title: 'Severability' },
    { id: 'sec-27', number: '27', title: 'No Waiver' },
    { id: 'sec-28', number: '28', title: 'Entire Agreement' },
    { id: 'sec-29', number: '29', title: 'Contact Information and Business Details' },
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
            <FileText className="h-4 w-4" />
            Legal Document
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
            Table of Contents (29 Sections)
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

        {/* Main Legal Document Content */}
        <main className="min-w-0">
          <div className="mb-10">
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--color-accent)]">
              Official Legal Agreement
            </p>
            <h1
              id="intro"
              className="mt-3 text-3xl font-extrabold tracking-tight text-[var(--color-text-primary)] sm:text-4xl"
            >
              Terms and Conditions
            </h1>
            <div className="mt-4 flex flex-wrap items-center gap-y-2 gap-x-6 text-sm text-[var(--color-text-secondary)]">
              <span><strong>Website:</strong> <a href="https://mavly.xyz" className="text-[var(--color-accent)] hover:underline" target="_blank" rel="noreferrer">https://mavly.xyz</a></span>
              <span><strong>Business:</strong> Mavly</span>
              <span><strong>Last Updated:</strong> December 15, 2026</span>
              <span><strong>Effective Date:</strong> December 15, 2026</span>
            </div>
          </div>

          <article className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 sm:p-12 shadow-sm space-y-12">
            {/* Introduction body */}
            <div className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-lg font-bold text-[var(--color-text-primary)]">Introduction</h2>
              <p>Welcome to Mavly.</p>
              <p>
                Mavly is an AI-powered website building platform operated as an individual business under a sole proprietorship structure in India.
              </p>
              <p>
                Mavly enables individuals, creators, businesses and organizations to build, customize, manage and publish websites using artificial intelligence and associated development technologies.
              </p>
              <p>
                These Terms and Conditions (&quot;Terms&quot;, &quot;Terms of Service&quot; or &quot;Agreement&quot;) govern your access to and use of the Mavly website, platform, software, dashboard, workspace, products and related services.
              </p>
              <p>
                By accessing Mavly, creating an account, purchasing a subscription, using credits, generating a website, connecting third-party services or otherwise using our platform, you agree to these Terms.
              </p>
              <p className="font-medium text-[var(--color-text-primary)]">
                If you do not agree to these Terms, you must discontinue using Mavly.
              </p>
              <p>
                These Terms constitute a binding agreement between you (&quot;User&quot;, &quot;you&quot; or &quot;your&quot;) and the individual proprietor operating the Mavly business (&quot;Mavly&quot;, &quot;we&quot;, &quot;us&quot; or &quot;our&quot;).
              </p>
              <p>
                The proprietor&apos;s verified legal identity (Mohammad Ashad) and business contact information are displayed in the business information section of this document.
              </p>
            </div>

            <hr className="border-[var(--color-border)]" />

            {/* Section 1 */}
            <section id="sec-1" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">1. Definitions</h2>
              <p>For the purposes of these Terms:</p>
              <ul className="list-disc pl-5 space-y-2">
                <li><strong>1.1. Mavly:</strong> Refers to the AI-powered website building platform, its website, software, dashboard, workspace, services and related products operated by the individual proprietor.</li>
                <li><strong>1.2. User:</strong> Any individual, business, organization or legal entity accessing or using Mavly.</li>
                <li><strong>1.3. Account:</strong> A registered account created by a User to access Mavly services.</li>
                <li><strong>1.4. Platform:</strong> The Mavly website, dashboard, workspace, software, APIs, AI systems, backend infrastructure and related technology.</li>
                <li><strong>1.5. Services:</strong> All features provided through Mavly, including AI website generation, editing, code generation, project management, website publishing, integrations and subscription services.</li>
                <li><strong>1.6. Project:</strong> A website or associated development project created, generated, edited or managed using Mavly.</li>
                <li><strong>1.7. Generated Content:</strong> Any code, text, images, layouts, designs, configurations, components or other materials generated through Mavly&apos;s AI systems.</li>
                <li><strong>1.8. User Content:</strong> All prompts, text, images, files, source code, branding assets, business information and other materials provided or uploaded by a User.</li>
                <li><strong>1.9. Subscription:</strong> A paid recurring plan that provides access to specified platform features and usage entitlements.</li>
                <li><strong>1.10. Credits:</strong> Digital usage units that may be required to access certain AI-powered operations or platform features.</li>
                <li><strong>1.11. Third-Party Services:</strong> External products, infrastructure providers, APIs, AI model providers, hosting providers, payment processors and other integrations.</li>
                <li><strong>1.12. BYOK:</strong> Bring Your Own Key, a feature that allows eligible Users to connect their own supported third-party AI provider credentials.</li>
              </ul>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 2 */}
            <section id="sec-2" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">2. Eligibility and Acceptance</h2>
              <p>2.1. You must have the legal capacity to enter into a binding agreement to use Mavly.</p>
              <p>2.2. If you use Mavly on behalf of a business or organization, you represent that you have the authority to bind that organization to these Terms.</p>
              <p>2.3. You agree to provide accurate, complete and up-to-date registration information.</p>
              <p>2.4. You are responsible for ensuring your use of Mavly complies with applicable laws and regulations.</p>
              <p>2.5. Mavly is not intended for individuals who are legally prohibited from entering into binding agreements.</p>
              <p>2.6. By creating an account or using the platform, you confirm that you have read and accepted these Terms.</p>
              <p>2.7. Where applicable, you must comply with additional terms or agreements relating to particular features.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 3 */}
            <section id="sec-3" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">3. Description of Services</h2>
              <p>Mavly provides an AI-powered website creation and development platform.</p>
              <p>Depending on the subscription plan and available features, Mavly may provide:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>AI-powered website generation.</li>
                <li>Natural-language website editing.</li>
                <li>Frontend code generation.</li>
                <li>Backend code generation.</li>
                <li>Website layouts and component generation.</li>
                <li>Project management.</li>
                <li>File and code management.</li>
                <li>Live website previews.</li>
                <li>Website publishing and deployment.</li>
                <li>Managed website addresses and subdomains, where available.</li>
                <li>Custom domain configuration, where supported.</li>
                <li>AI model integrations.</li>
                <li>BYOK functionality, where available.</li>
                <li>Usage and credit management.</li>
                <li>Subscription and billing management.</li>
                <li>Other website development and productivity features.</li>
              </ul>
              <p>3.1. Available functionality may vary according to subscription plans, usage limits, technical availability and account eligibility.</p>
              <p>3.2. Mavly may introduce, modify, improve or discontinue features, subject to applicable legal requirements and contractual commitments.</p>
              <p>3.3. Mavly is a website building platform. Unless expressly advertised otherwise, it does not promise native mobile application development or application-store distribution.</p>
              <p>3.4. Mavly does not guarantee that every requested feature, design, integration or technical implementation can be generated successfully.</p>
              <p>3.5. Access to certain features may require a paid subscription or sufficient credits.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 4 */}
            <section id="sec-4" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">4. Account Registration and Security</h2>
              <p>4.1. You must create an account to access features requiring authentication.</p>
              <p>4.2. You are responsible for maintaining the confidentiality of your login credentials.</p>
              <p>4.3. You are responsible for activities conducted through your account, except where caused by circumstances for which Mavly is legally responsible.</p>
              <p>4.4. You must immediately notify Mavly if you suspect unauthorized access, account compromise or a security incident involving your account.</p>
              <p>4.5. You must not:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Share or sell accounts in violation of applicable restrictions.</li>
                <li>Use another person&apos;s identity without authorization.</li>
                <li>Create accounts to circumvent account restrictions.</li>
                <li>Attempt unauthorized access to other accounts.</li>
                <li>Circumvent platform security mechanisms.</li>
                <li>Use automated methods to abuse account registration.</li>
              </ul>
              <p>4.6. Mavly may implement reasonable account, device, usage and security restrictions to prevent fraud and abuse.</p>
              <p>4.7. Where implemented and disclosed by the platform, Mavly may limit the number of accounts associated with a single device, including a maximum of two accounts per device.</p>
              <p>4.8. Attempts to circumvent account restrictions or create additional accounts through deceptive methods may result in registration being blocked or account review.</p>
              <p>4.9. Mavly may temporarily restrict or suspend accounts where reasonably necessary to investigate suspected violations, fraud or security incidents.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 5 */}
            <section id="sec-5" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">5. AI Website Generation and Generated Output</h2>
              <p>5.1. Mavly uses artificial intelligence and third-party AI models to generate, modify and assist with website code and related content.</p>
              <p>5.2. AI-generated output may contain errors, inaccurate information, incomplete code, security vulnerabilities, unexpected behavior or content requiring manual correction.</p>
              <p>5.3. You are responsible for reviewing, testing and validating generated websites before publishing them or making them publicly available.</p>
              <p>5.4. Mavly does not guarantee that generated websites will:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Be entirely error-free.</li>
                <li>Meet every requested specification.</li>
                <li>Be compatible with every browser or device.</li>
                <li>Meet particular SEO or search ranking requirements.</li>
                <li>Meet specific accessibility standards.</li>
                <li>Be free from security vulnerabilities.</li>
                <li>Automatically comply with every applicable legal requirement.</li>
                <li>Achieve particular commercial outcomes.</li>
              </ul>
              <p>5.5. AI-generated content must not be treated as professional legal, financial, medical, cybersecurity or regulatory advice.</p>
              <p>5.6. You must independently verify important information generated by AI before relying on or publishing it.</p>
              <p>5.7. AI outputs may not be unique. Similar or substantially similar outputs may be generated for other Users.</p>
              <p>5.8. Mavly does not guarantee that every generation request will succeed. Provider errors, timeouts, failed operations and technical interruptions may occur.</p>
              <p>5.9. Credit restoration for failed operations will be handled according to the applicable credit policy and actual processing status.</p>
              <p>5.10. You remain responsible for the final website, its code, published information and functionality.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 6 */}
            <section id="sec-6" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">6. Intellectual Property and Ownership</h2>
              <h3 className="text-base font-semibold text-[var(--color-text-primary)]">6.1. User Content</h3>
              <p>You retain ownership of User Content that you provide to Mavly, subject to third-party rights.</p>
              <p>You represent that you own or have obtained all necessary rights, licenses and permissions to submit and use such content.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">6.2. Generated Websites and Output</h3>
              <p>As between you and Mavly, and to the extent permitted by applicable law, you may use and commercially exploit Generated Content created for your projects.</p>
              <p>To the extent Mavly owns transferable intellectual property rights in Generated Content, Mavly assigns those rights to you.</p>
              <p>This is subject to:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Third-party intellectual property rights.</li>
                <li>Open-source software licenses.</li>
                <li>Third-party AI provider terms.</li>
                <li>Stock media and asset licensing restrictions.</li>
                <li>Applicable laws governing AI-generated material.</li>
              </ul>
              <p>Mavly does not claim ownership of your original User Content or independently owned project materials.</p>
              <p>Nothing in these Terms guarantees that AI-generated materials qualify for copyright protection or that exclusive intellectual property rights exist in all Generated Content.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">6.3. Mavly Platform Ownership</h3>
              <p>Mavly and its licensors retain all rights, title and interest in:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>The Mavly platform and software.</li>
                <li>Proprietary source code.</li>
                <li>Platform architecture and infrastructure.</li>
                <li>Trademarks, logos and branding.</li>
                <li>Proprietary AI workflows.</li>
                <li>Platform interfaces and designs.</li>
                <li>Documentation and proprietary materials.</li>
                <li>Internal systems and technology.</li>
              </ul>
              <p>Nothing in these Terms transfers ownership of Mavly&apos;s underlying platform to you.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">6.4. License Granted to Mavly</h3>
              <p>You grant Mavly a limited, non-exclusive, worldwide license to host, store, process, reproduce, transmit and display your User Content only as reasonably necessary to:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Provide the Services.</li>
                <li>Generate and modify your projects.</li>
                <li>Operate and maintain the platform.</li>
                <li>Publish or deploy websites at your direction.</li>
                <li>Provide technical support.</li>
                <li>Maintain security and prevent abuse.</li>
                <li>Comply with legal obligations.</li>
              </ul>
              <p>This license ends when the relevant content is deleted, except for copies lawfully retained for backups, security, legal compliance or legitimate operational purposes.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">6.5. Third-Party Assets</h3>
              <p>You are responsible for ensuring that fonts, images, illustrations, videos, icons, libraries and other third-party assets used in your projects are appropriately licensed.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 7 */}
            <section id="sec-7" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">7. User Responsibilities and Acceptable Use</h2>
              <p>You agree to use Mavly only for lawful and legitimate purposes.</p>
              <p>You must not use Mavly to create, host, generate, publish or distribute material or services that:</p>
              <p>7.1. Violate applicable laws or regulations.</p>
              <p>7.2. Infringe copyrights, trademarks, patents, privacy rights or other intellectual property rights.</p>
              <p>7.3. Contain malware, ransomware, viruses or malicious scripts.</p>
              <p>7.4. Facilitate phishing, credential theft, identity theft or financial fraud.</p>
              <p>7.5. Promote scams, deceptive schemes or fraudulent business activities.</p>
              <p>7.6. Facilitate unauthorized surveillance, tracking or personal data collection.</p>
              <p>7.7. Distribute illegal content or facilitate criminal activities.</p>
              <p>7.8. Contain unlawful threats, targeted harassment or discrimination.</p>
              <p>7.9. Facilitate unauthorized access to computer systems, accounts or networks.</p>
              <p>7.10. Distribute spam or conduct abusive automated activities.</p>
              <p>7.11. Impersonate individuals, organizations or businesses without authorization.</p>
              <p>7.12. Violate applicable data protection or consumer protection laws.</p>
              <p>7.13. Exploit vulnerabilities in Mavly or third-party infrastructure.</p>
              <p>7.14. Interfere with the availability, security or performance of the platform.</p>
              <p>7.15. Circumvent subscription, payment, credit or usage restrictions.</p>
              <p>7.16. Resell or redistribute Mavly services in an unauthorized manner.</p>
              <p>7.17. Reverse engineer or extract proprietary platform technology except where expressly permitted by applicable law.</p>
              <p>7.18. Expose Mavly or other Users to significant legal, security or operational harm.</p>
              <p>Mavly may investigate suspected violations and take proportionate action where reasonably necessary.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 8 */}
            <section id="sec-8" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">8. Subscriptions and Paid Plans</h2>
              <p>8.1. Mavly may offer Free, Starter, Pro, Agency, Custom or other subscription plans.</p>
              <p>8.2. Each plan may include different features, usage allowances, credits and entitlements.</p>
              <p>8.3. Applicable prices, billing periods, features and restrictions will be displayed during the purchase process or on the official pricing page.</p>
              <p>8.4. Your paid subscription becomes active after successful payment confirmation and activation by Mavly.</p>
              <p>8.5. Paid subscriptions may be billed monthly or annually.</p>
              <p>8.6. Annual subscriptions may include a discounted price compared with monthly billing.</p>
              <p>8.7. Subscription benefits are subject to the applicable plan&apos;s published limits.</p>
              <p>8.8. Purchasing a subscription does not guarantee unlimited AI generation, deployment, storage or third-party infrastructure access.</p>
              <p>8.9. Mavly may change subscription prices for future billing periods, subject to applicable notice and legal requirements.</p>
              <p>8.10. A price change will not retroactively modify an already-paid billing period unless required by law or expressly agreed.</p>
              <p>8.11. Users will remain subject to the features and conditions of their active subscription.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 9 */}
            <section id="sec-9" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">9. Payments, Billing and Taxes</h2>
              <p>9.1. Payments for Mavly services may be processed through authorized third-party payment providers.</p>
              <p>9.2. You authorize the applicable payment provider to process payments according to your selected subscription or purchase.</p>
              <p>9.3. Mavly does not independently store complete payment card details unless expressly disclosed and lawfully supported by an authorized payment arrangement.</p>
              <p>9.4. You agree to provide accurate billing information.</p>
              <p>9.5. Applicable taxes, duties and government charges may be added to the displayed price where required.</p>
              <p>9.6. You are responsible for applicable taxes associated with your purchases, except taxes Mavly is legally required to collect and remit.</p>
              <p>9.7. If a payment fails, is reversed or is disputed, Mavly may restrict associated paid features until the issue is resolved.</p>
              <p>9.8. Mavly may investigate suspicious payments and transactions.</p>
              <p>9.9. Mavly will not knowingly charge you for a subscription or purchase without applicable authorization.</p>
              <p>9.10. Payment disputes should be reported through <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a>.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 10 */}
            <section id="sec-10" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">10. Credits and Usage Limits</h2>
              <p>10.1. Mavly may use a credit-based system to measure and control access to certain AI-powered operations.</p>
              <p>10.2. Credit costs may depend on the nature, complexity and resource requirements of an operation.</p>
              <p>10.3. Applicable credit costs or estimates will be communicated through the platform where supported.</p>
              <p>10.4. Credits may be included in subscription plans or purchased separately.</p>
              <p>10.5. Credits are digital usage units and do not constitute cash, deposits, bank balances or transferable financial instruments.</p>
              <p>10.6. Credits generally cannot be transferred between accounts unless expressly supported by Mavly.</p>
              <p>10.7. Purchased, subscription and promotional credits may have different expiry, allocation and usage conditions. Applicable conditions will be disclosed when credits are issued or purchased.</p>
              <p>10.8. Mavly may correct erroneous credit balances caused by technical errors, duplicate transactions or unauthorized activity.</p>
              <p>10.9. Mavly will not arbitrarily deduct credits for unrelated purposes.</p>
              <p>10.10. Credits consumed by successfully processed operations are generally non-refundable, except where required by law or expressly provided under an applicable refund policy.</p>
              <p>10.11. Where generation fails, credit restoration will depend on the processing status and applicable credit policy.</p>
              <p>10.12. Mavly may introduce reasonable usage limits to maintain platform stability and prevent abuse.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 11 */}
            <section id="sec-11" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">11. Refunds and Cancellation</h2>
              <p>11.1. Subscription cancellations, refunds and credit purchase disputes are governed by Mavly&apos;s applicable Refund and Cancellation Policy.</p>
              <p>11.2. Unless otherwise specified, cancelling a recurring subscription prevents future renewals but does not automatically refund the current paid billing period.</p>
              <p>11.3. You may continue using eligible paid features until the end of the applicable paid period, subject to account status and plan conditions.</p>
              <p>11.4. Unused subscription benefits may expire at the end of the subscription period unless expressly stated otherwise.</p>
              <p>11.5. Refund eligibility may depend on:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Whether payment was successfully processed.</li>
                <li>Whether the relevant service was delivered.</li>
                <li>Whether credits or paid entitlements were consumed.</li>
                <li>Whether a duplicate or unauthorized charge occurred.</li>
                <li>Whether Mavly failed to provide a purchased service.</li>
                <li>Applicable consumer protection laws.</li>
              </ul>
              <p>11.6. Refund requests must be submitted through <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a>.</p>
              <p>11.7. Nothing in these Terms limits mandatory consumer rights or statutory remedies available to you.</p>
              <p>11.8. Mavly will not use this section to exclude refunds or remedies legally required under applicable law.</p>
              <p>11.9. Applicable refunds will be processed through the original payment method or another lawful method.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 12 */}
            <section id="sec-12" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">12. Website Publishing, Hosting and Deployment</h2>
              <p>12.1. Mavly may provide website publishing, hosting, deployment and related infrastructure services directly or through third-party service providers.</p>
              <p>12.2. Publishing availability may depend on your subscription, project configuration, technical compatibility and third-party provider requirements.</p>
              <p>12.3. A successfully generated website is not necessarily a successfully published website. Generation and deployment are separate processes.</p>
              <p>12.4. Deployment may be delayed or fail because of:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Build errors.</li>
                <li>Invalid project configuration.</li>
                <li>Missing environment variables.</li>
                <li>Application runtime errors.</li>
                <li>Third-party provider outages.</li>
                <li>DNS propagation.</li>
                <li>Infrastructure restrictions.</li>
                <li>Security checks.</li>
                <li>Resource or usage limits.</li>
              </ul>
              <p>12.5. You are responsible for reviewing your website before publishing it.</p>
              <p>12.6. You are responsible for the legality, accuracy and content of websites published through your account.</p>
              <p>12.7. You must not use Mavly hosting or deployment infrastructure to distribute prohibited content or conduct unlawful activities.</p>
              <p>12.8. Mavly may suspend or disable publishing where reasonably necessary to address security threats, abuse, legal requirements or material violations of these Terms.</p>
              <p>12.9. Mavly does not guarantee uninterrupted hosting availability or permanent website accessibility unless a separate written service-level agreement expressly provides otherwise.</p>
              <p>12.10. Website deployment may depend on third-party infrastructure outside Mavly&apos;s direct control.</p>
              <p>12.11. You are responsible for maintaining independent copies of important website files, source code, data and configuration information.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 13 */}
            <section id="sec-13" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">13. Domains and Website Addresses</h2>
              <p>13.1. Mavly may offer managed subdomains, domain configuration and custom domain functionality where available.</p>
              <p>13.2. Domain registration, renewal and ownership may be subject to separate domain registrar agreements.</p>
              <p>13.3. You are responsible for ensuring that domain names do not infringe third-party rights.</p>
              <p>13.4. You are responsible for renewing domains that you own or register.</p>
              <p>13.5. Mavly does not guarantee that a requested domain name will be available.</p>
              <p>13.6. Domain registration and renewal fees may be separate from Mavly subscription fees.</p>
              <p>13.7. Mavly may suspend domain-related services where required by law, registrar requirements, security concerns or material violations of these Terms.</p>
              <p>13.8. You remain responsible for domain ownership, registration information and compliance with applicable domain registration policies.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 14 */}
            <section id="sec-14" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">14. BYOK and Third-Party AI Providers</h2>
              <p>14.1. Mavly may allow eligible Users to connect their own API keys or credentials from supported third-party AI providers.</p>
              <p>14.2. When using BYOK, you are responsible for:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Obtaining valid API credentials.</li>
                <li>Complying with the provider&apos;s terms.</li>
                <li>Maintaining credential security.</li>
                <li>Monitoring provider usage and charges.</li>
                <li>Understanding applicable rate limits.</li>
                <li>Managing provider billing and quotas.</li>
              </ul>
              <p>14.3. Third-party AI providers may independently charge you for usage.</p>
              <p>14.4. Mavly is not responsible for third-party provider pricing changes, outages, model changes, rate limits or independent account restrictions, except where Mavly is legally responsible.</p>
              <p>14.5. You must not submit credentials belonging to another person or organization without authorization.</p>
              <p>14.6. Mavly will handle API credentials according to its security practices and Privacy Policy.</p>
              <p>14.7. Connecting a third-party provider does not create a partnership or agency relationship between Mavly and that provider.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 15 */}
            <section id="sec-15" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">15. Third-Party Services and Integrations</h2>
              <p>15.1. Mavly may integrate with third-party platforms, APIs, infrastructure providers, payment processors, AI providers and other external services.</p>
              <p>15.2. Such services may have their own terms, privacy policies, pricing and restrictions.</p>
              <p>15.3. Your use of third-party services is subject to their applicable agreements.</p>
              <p>15.4. Mavly does not control third-party services and cannot guarantee their continued availability or performance.</p>
              <p>15.5. Mavly is not responsible for independent third-party service failures except where liability cannot lawfully be excluded or where Mavly is otherwise responsible.</p>
              <p>15.6. Third-party integrations may be added, modified or discontinued.</p>
              <p>15.7. You authorize Mavly to communicate with third-party services to the extent necessary to provide the features you request.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 16 */}
            <section id="sec-16" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">16. Privacy and Personal Data</h2>
              <p>16.1. Your use of Mavly is also governed by the Mavly Privacy Policy.</p>
              <p>16.2. Mavly may collect and process information necessary to provide, maintain, secure and improve the Services.</p>
              <p>16.3. Such information may include:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Account and registration information.</li>
                <li>Project information.</li>
                <li>User-submitted content.</li>
                <li>Usage and operational records.</li>
                <li>Billing and transaction records.</li>
                <li>Technical and diagnostic information.</li>
                <li>Security and authentication information.</li>
              </ul>
              <p>16.4. Mavly processes personal data in accordance with its Privacy Policy and applicable data protection laws.</p>
              <p>16.5. You must not upload or process personal data through Mavly unless you have a lawful basis and all required permissions.</p>
              <p>16.6. If you collect personal data through websites built using Mavly, you are responsible for providing appropriate privacy notices, obtaining required consent and complying with applicable privacy laws.</p>
              <p>16.7. Mavly&apos;s Privacy Policy explains applicable data rights, retention practices, disclosures, security measures and contact procedures.</p>
              <p>16.8. These Terms do not replace a separate Data Processing Agreement where one is legally required or expressly agreed.</p>
              <p>16.9. Mavly will assess its obligations under applicable Indian data protection legislation and rules according to their actual commencement dates and applicability.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 17 */}
            <section id="sec-17" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">17. Security and Platform Integrity</h2>
              <p>17.1. Mavly takes reasonable technical and organizational measures to protect its platform and services.</p>
              <p>17.2. No online service can guarantee absolute security.</p>
              <p>17.3. You must not:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>Attempt unauthorized access to platform infrastructure.</li>
                <li>Conduct vulnerability exploitation without authorization.</li>
                <li>Interfere with platform operations.</li>
                <li>Introduce malicious software.</li>
                <li>Bypass security controls.</li>
                <li>Access private information belonging to other Users.</li>
                <li>Conduct unauthorized security testing.</li>
              </ul>
              <p>17.4. Suspected security vulnerabilities should be reported through <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a>.</p>
              <p>17.5. Mavly may investigate security incidents and take necessary protective measures.</p>
              <p>17.6. You are responsible for using secure passwords and protecting your credentials.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 18 */}
            <section id="sec-18" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">18. Service Availability and Modifications</h2>
              <p>18.1. Mavly aims to provide reliable access to its services but does not guarantee uninterrupted availability.</p>
              <p>18.2. Services may be affected by maintenance, infrastructure failures, provider outages, network problems, security incidents or other technical circumstances.</p>
              <p>18.3. Mavly may modify or improve the platform to maintain security, functionality and performance.</p>
              <p>18.4. Where reasonably possible, Mavly will provide advance notice of material changes that substantially affect paid services.</p>
              <p>18.5. Nothing in this section removes any contractual or statutory rights you may have.</p>
              <p>18.6. Mavly may temporarily suspend affected features when required to address technical or security problems.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 19 */}
            <section id="sec-19" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">19. Suspension and Termination</h2>
              <p>19.1. You may stop using Mavly at any time.</p>
              <p>19.2. You may cancel your subscription through the available account or billing controls.</p>
              <p>19.3. Mavly may suspend, restrict or terminate access to your account where reasonably necessary if:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>You materially violate these Terms.</li>
                <li>Your account is involved in fraud or unauthorized activity.</li>
                <li>You use the platform for unlawful purposes.</li>
                <li>Your activities create significant security risks.</li>
                <li>You repeatedly abuse platform resources.</li>
                <li>You attempt to circumvent payment or usage restrictions.</li>
                <li>Mavly is legally required to restrict access.</li>
              </ul>
              <p>19.4. Where reasonably possible and legally permitted, Mavly will provide notice and an opportunity to address the issue before permanent termination.</p>
              <p>19.5. Immediate action may be taken where necessary to prevent fraud, serious harm, security incidents or unlawful activity.</p>
              <p>19.6. Where an account is terminated, access to projects, generated files, hosting and other services may be affected.</p>
              <p>19.7. You should export or preserve important project data before voluntarily closing your account.</p>
              <p>19.8. Mavly will handle account data and deletion requests according to its Privacy Policy and applicable law.</p>
              <p>19.9. Termination does not eliminate payment obligations that accrued before termination.</p>
              <p>19.10. Provisions that by their nature should survive termination will continue to apply, including intellectual property, liability, indemnification and dispute-related provisions.</p>
              <p>19.11. Suspension or termination will not be used to unlawfully deprive consumers of mandatory statutory rights.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 20 */}
            <section id="sec-20" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">20. Indemnification</h2>
              <p>To the extent permitted by applicable law, you agree to indemnify and hold harmless the proprietor operating Mavly and any authorized personnel against third-party claims, damages, liabilities and reasonable legal expenses arising directly from:</p>
              <p>20.1. Your unlawful use of Mavly.</p>
              <p>20.2. Your material violation of these Terms.</p>
              <p>20.3. Your infringement of third-party intellectual property rights.</p>
              <p>20.4. Content or materials you upload, publish or distribute through Mavly.</p>
              <p>20.5. Your violation of applicable privacy or data protection laws.</p>
              <p>20.6. Your fraudulent or unauthorized activities.</p>
              <p>This provision does not apply to the extent a claim results from Mavly&apos;s own breach, negligence, willful misconduct or other circumstances for which Mavly is legally responsible.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 21 */}
            <section id="sec-21" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">21. Limitation of Liability</h2>
              <p>21.1. To the maximum extent permitted by applicable law, Mavly will not be liable for indirect, incidental, special, exemplary or consequential losses arising from your use of the Services.</p>
              <p>21.2. Such losses may include loss of profits, revenue, business opportunities, goodwill or anticipated savings.</p>
              <p>21.3. Mavly is not responsible for losses resulting from:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>User-provided instructions or content.</li>
                <li>Unreviewed AI-generated code.</li>
                <li>Incorrect project configurations.</li>
                <li>Unauthorized disclosure of User credentials.</li>
                <li>Independent third-party provider outages.</li>
                <li>Domain registration failures.</li>
                <li>User modifications to generated websites.</li>
                <li>Failure to maintain independent backups.</li>
              </ul>
              <p>21.4. To the maximum extent permitted by applicable law, Mavly&apos;s aggregate liability arising from a paid Service will not exceed the amount paid by you to Mavly for that particular Service during the three months preceding the event giving rise to the claim.</p>
              <p>21.5. For free services, liability will be limited to the maximum extent permitted by applicable law.</p>
              <p>21.6. Nothing in these Terms excludes or limits liability that cannot legally be excluded or limited, including applicable consumer rights, fraud, willful misconduct or other non-excludable liabilities.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 22 */}
            <section id="sec-22" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">22. Disclaimers</h2>
              <p>22.1. Mavly is provided on an &quot;as available&quot; basis, subject to applicable law and express contractual commitments.</p>
              <p>22.2. Mavly does not warrant that all AI-generated content will be accurate, complete, secure or suitable for a particular purpose.</p>
              <p>22.3. Mavly does not guarantee specific commercial outcomes, search rankings, website traffic, conversions or business performance.</p>
              <p>22.4. Mavly does not guarantee that third-party integrations will remain available.</p>
              <p>22.5. You are responsible for evaluating whether Mavly and its generated output are suitable for your particular requirements.</p>
              <p>22.6. Nothing in this section excludes warranties or rights that cannot legally be excluded.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 23 */}
            <section id="sec-23" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">23. Complaints and Dispute Resolution</h2>
              <p>23.1. If you have a complaint or dispute concerning Mavly, you should first contact us through the official legal email.</p>
              <p>23.2. Complaints may be submitted to: <strong>Email:</strong> <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
              <p>23.3. Please include sufficient information about your account, transaction, project or complaint so that it can be investigated.</p>
              <p>23.4. Mavly will review legitimate complaints and respond within the time required by applicable law or within a reasonable period where no mandatory timeline applies.</p>
              <p>23.5. Both parties will attempt to resolve disputes through good-faith discussions.</p>
              <p>23.6. If the dispute cannot be resolved informally, either party may pursue remedies available under applicable law.</p>
              <p>23.7. Nothing in these Terms prevents a User from exercising statutory consumer rights or approaching an appropriate consumer protection authority or court.</p>
              <p>23.8. If Mavly is legally required to appoint a Grievance Officer or another designated complaint-handling officer, the relevant verified name, designation, contact details and complaint procedure must be published separately and kept current.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 24 */}
            <section id="sec-24" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">24. Governing Law and Jurisdiction</h2>
              <p>24.1. These Terms are governed by and interpreted in accordance with the laws of India.</p>
              <p>24.2. Subject to mandatory consumer protection laws, statutory rights and applicable jurisdictional requirements, courts of competent jurisdiction at Jaipur, Rajasthan, India will have jurisdiction over disputes arising from these Terms.</p>
              <p>24.3. Nothing in this section restricts a User from approaching any court, commission, tribunal or authority that has mandatory jurisdiction under applicable law.</p>
              <p>24.4. Nothing in these Terms removes any mandatory legal rights available to consumers under Indian law.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 25 */}
            <section id="sec-25" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">25. Changes to These Terms</h2>
              <p>25.1. Mavly may update these Terms from time to time to reflect changes in its services, business operations, legal obligations or security requirements.</p>
              <p>25.2. Updated Terms will be published on the official Mavly website.</p>
              <p>25.3. The Last Updated date will be revised whenever material changes are made.</p>
              <p>25.4. Where required by applicable law, Mavly will provide advance notice of material changes.</p>
              <p>25.5. Your continued use of Mavly after updated Terms become effective constitutes acceptance to the extent permitted by law.</p>
              <p>25.6. If you do not agree to updated Terms, you must discontinue using the affected Services.</p>
              <p>25.7. Material changes will not retroactively remove mandatory consumer rights or previously accrued legal rights.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 26 */}
            <section id="sec-26" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">26. Severability</h2>
              <p>
                If any provision of these Terms is found to be invalid, unlawful or unenforceable, that provision will be interpreted or modified to the minimum extent necessary to make it enforceable where legally possible.
              </p>
              <p>
                The remaining provisions will continue in full force and effect.
              </p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 27 */}
            <section id="sec-27" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">27. No Waiver</h2>
              <p>
                A failure or delay by Mavly to enforce any provision of these Terms does not constitute a waiver of its rights.
              </p>
              <p>
                Any waiver must be expressly provided in writing by an authorized representative of the business.
              </p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 28 */}
            <section id="sec-28" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">28. Entire Agreement</h2>
              <p>
                These Terms, together with the Mavly Privacy Policy, applicable Refund and Cancellation Policy and any additional agreements expressly incorporated into them, constitute the agreement governing your use of Mavly.
              </p>
              <p>
                If an additional written agreement expressly overrides a provision of these Terms, that additional agreement will control to the extent of the conflict.
              </p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 29 */}
            <section id="sec-29" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">29. Contact Information and Business Details</h2>
              <p>For questions, complaints, legal notices or requests concerning these Terms, contact Mavly using the following official information:</p>
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-5 space-y-2 text-sm">
                <p><strong>Business / Brand Name:</strong> Mavly</p>
                <p><strong>Business Structure:</strong> Individual Business / Sole Proprietorship</p>
                <p><strong>Proprietor&apos;s Full Legal Name:</strong> Mohammad Ashad</p>
                <p><strong>Website:</strong> <a href="https://mavly.xyz" className="text-[var(--color-accent)] hover:underline" target="_blank" rel="noreferrer">https://mavly.xyz</a></p>
                <p><strong>Registered Business Address:</strong><br />Benar Road, Parvati Nagar,<br />Jaipur, Rajasthan – 302012,<br />India.</p>
                <p><strong>Official Legal Email:</strong> <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
                <p><strong>Jurisdiction:</strong> Jaipur, Rajasthan, India.</p>
              </div>
              <p>For legal notices, complaints and formal communications, email <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a>.</p>
              <p>Mavly will review and respond to legitimate inquiries within a reasonable period and within applicable statutory timelines.</p>
              <p>Where additional contact or grievance officer information is legally required, it will be published on the appropriate legal or grievance page.</p>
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
