import React, { useEffect, useState, useRef } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, ShieldAlert, ArrowUp, Menu } from 'lucide-react';

interface AcceptableUsePageProps {
  onNavigateHome: () => void;
}

export const AcceptableUsePage: React.FC<AcceptableUsePageProps> = ({ onNavigateHome }) => {
  const [activeSection, setActiveSection] = useState<string>('intro');
  const [mobileTocOpen, setMobileTocOpen] = useState<boolean>(false);
  const [showBackToTop, setShowBackToTop] = useState<boolean>(false);
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Acceptable Use Policy — Mavly';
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
    { id: 'sec-2', number: '2', title: 'General Principles' },
    { id: 'sec-3', number: '3', title: 'Illegal Activities' },
    { id: 'sec-4', number: '4', title: 'Fraud, Scams and Deceptive Websites' },
    { id: 'sec-5', number: '5', title: 'Phishing and Credential Theft' },
    { id: 'sec-6', number: '6', title: 'Malware and Cybersecurity Abuse' },
    { id: 'sec-7', number: '7', title: 'Privacy Violations and Personal Data Abuse' },
    { id: 'sec-8', number: '8', title: 'Intellectual Property Violations' },
    { id: 'sec-9', number: '9', title: 'Harassment, Abuse and Harmful Content' },
    { id: 'sec-10', number: '10', title: 'AI-Generated and Synthetic Content' },
    { id: 'sec-11', number: '11', title: 'Spam and Unsolicited Communications' },
    { id: 'sec-12', number: '12', title: 'Account and Subscription Abuse' },
    { id: 'sec-13', number: '13', title: 'Platform Infrastructure Abuse' },
    { id: 'sec-14', number: '14', title: 'Unauthorized Scraping and Reverse Engineering' },
    { id: 'sec-15', number: '15', title: 'Website Hosting and Deployment Restrictions' },
    { id: 'sec-16', number: '16', title: 'Third-Party Services' },
    { id: 'sec-17', number: '17', title: 'User Responsibility for Generated Websites' },
    { id: 'sec-18', number: '18', title: 'Reporting Violations' },
    { id: 'sec-19', number: '19', title: 'Investigation and Enforcement' },
    { id: 'sec-20', number: '20', title: 'Appeals and Reviews' },
    { id: 'sec-21', number: '21', title: 'Relationship with Other Mavly Policies' },
    { id: 'sec-22', number: '22', title: 'Policy Updates' },
    { id: 'sec-23', number: '23', title: 'Contact Information' },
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
            <ShieldAlert className="h-4 w-4" />
            Acceptable Use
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
            Table of Contents (23 Sections)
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

        {/* Main Acceptable Use Policy Content */}
        <main className="min-w-0">
          <div className="mb-10">
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--color-accent)]">
              Official Legal Document
            </p>
            <h1
              id="intro"
              className="mt-3 text-3xl font-extrabold tracking-tight text-[var(--color-text-primary)] sm:text-4xl"
            >
              Acceptable Use Policy
            </h1>
            <div className="mt-4 flex flex-wrap items-center gap-y-2 gap-x-6 text-sm text-[var(--color-text-secondary)]">
              <span><strong>Website:</strong> <a href="https://mavly.xyz" className="text-[var(--color-accent)] hover:underline" target="_blank" rel="noreferrer">https://mavly.xyz</a></span>
              <span><strong>Business:</strong> Mavly</span>
              <span><strong>Last Updated:</strong> December 15, 2026</span>
              <span><strong>Effective Date:</strong> December 15, 2026</span>
            </div>
          </div>

          <article className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 sm:p-12 shadow-sm space-y-12">
            {/* Section 1 */}
            <div className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-lg font-bold text-[var(--color-text-primary)]">1. Introduction</h2>
              <p>Welcome to Mavly.</p>
              <p>
                This Acceptable Use Policy (&quot;AUP&quot;) explains the activities, content and behavior permitted and prohibited when using Mavly.
              </p>
              <p>
                Mavly is an AI-powered website building platform that enables Users to generate, edit, manage and publish websites.
              </p>
              <p>This Policy protects Mavly Users, website visitors, third-party service providers, intellectual property owners, platform infrastructure, and the wider online community.</p>
              <p>By accessing or using Mavly, you agree to comply with this Policy, the Mavly Terms & Conditions and all applicable laws.</p>
              <p>This Policy applies to AI prompts, AI-generated content, uploaded files, generated code, website projects, published websites, domains and subdomains, APIs and integrations, and other platform features.</p>
            </div>

            <hr className="border-[var(--color-border)]" />

            {/* Section 2 */}
            <section id="sec-2" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">2. General Principles</h2>
              <p>You may use Mavly to create lawful websites and digital experiences for personal, professional, educational and commercial purposes.</p>
              <p>You must:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>2.1. Follow applicable laws.</li>
                <li>2.2. Respect intellectual property rights.</li>
                <li>2.3. Respect other people&apos;s privacy and rights.</li>
                <li>2.4. Maintain account security.</li>
                <li>2.5. Use platform resources responsibly.</li>
                <li>2.6. Provide accurate information where required.</li>
                <li>2.7. Avoid deceptive, fraudulent or harmful activities.</li>
                <li>2.8. Follow third-party provider requirements.</li>
                <li>2.9. Avoid interfering with Mavly&apos;s infrastructure.</li>
                <li>2.10. Respect the rights of other Users.</li>
              </ul>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 3 */}
            <section id="sec-3" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">3. Illegal Activities</h2>
              <p>You must not use Mavly to create, generate, host, publish or distribute websites or content that facilitate illegal activities, including criminal services, fraudulent financial operations, illegal marketplaces, unauthorized gambling services, money laundering, illegal sale or distribution of restricted goods, criminal activity coordination, unlawful exploitation of individuals, or other activities prohibited by applicable law.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 4 */}
            <section id="sec-4" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">4. Fraud, Scams and Deceptive Websites</h2>
              <p>Mavly must not be used to facilitate fraud or deceive website visitors. Prohibited activities include creating fake investment platforms, fraudulent payment portals, deceptive financial websites, fake business websites, misrepresenting products or business identities, deceptive payment experiences, pyramid schemes, misleading users about business authorization, publishing deceptive testimonials, or impersonating legitimate service providers.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 5 */}
            <section id="sec-5" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">5. Phishing and Credential Theft</h2>
              <p>You must not use Mavly to create websites, forms or applications designed to steal credentials or sensitive information, such as fake login pages, payment portals, credential harvesting websites, fake authentication screens, unauthorized collection of API keys or banking credentials, and malicious redirects.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 6 */}
            <section id="sec-6" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">6. Malware and Cybersecurity Abuse</h2>
              <p>You must not use Mavly to create, distribute or host software intended to compromise systems or harm Users, including malware, ransomware, malicious scripts, unauthorized remote access tools, credential theft software, browser exploitation, unauthorized system access, data exfiltration, destructive scripts, and command-and-control infrastructure.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 7 */}
            <section id="sec-7" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">7. Privacy Violations and Personal Data Abuse</h2>
              <p>You must not use Mavly to violate the privacy rights of individuals, including collecting personal data without an appropriate lawful basis, unauthorized surveillance, doxxing, publishing private information without authorization, unauthorized tracking, and non-consensual personal data collection.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 8 */}
            <section id="sec-8" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">8. Intellectual Property Violations</h2>
              <p>You must respect copyrights, trademarks, patents, trade secrets and other intellectual property rights. You must not publish copyrighted materials without authorization, impersonate protected brands, create counterfeit brand websites, distribute unauthorized software, misuse trademarks or logos, or upload materials without rights.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 9 */}
            <section id="sec-9" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">9. Harassment, Abuse and Harmful Content</h2>
              <p>You must not use Mavly to facilitate unlawful harassment, intimidation or abuse, including targeted harassment, unlawful threats, stalking, non-consensual intimate content, child sexual abuse material, unlawful discrimination, and incitement to violence.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 10 */}
            <section id="sec-10" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">10. AI-Generated and Synthetic Content</h2>
              <p>Users are responsible for ensuring that AI-generated content is lawful and not used to deceive, exploit or harm others. Prohibited generated content includes deceptive impersonation, non-consensual intimate synthetic imagery, unlawful manipulated media, fabricated evidence, fraudulent deepfakes, and synthetic content facilitating identity theft or harassment.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 11 */}
            <section id="sec-11" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">11. Spam and Unsolicited Communications</h2>
              <p>You must not use Mavly to distribute abusive or unlawful communications, bulk unsolicited messages, spam websites, unauthorized email harvesting, fake subscription collection, or malicious redirect campaigns.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 12 */}
            <section id="sec-12" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">12. Account and Subscription Abuse</h2>
              <p>You must not circumvent Mavly account, subscription, billing or credit restrictions, including creating multiple accounts to evade restrictions, exploiting subscription activation bugs, manipulating credit balances, circumventing credit consumption, or sharing and selling credentials.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 13 */}
            <section id="sec-13" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">13. Platform Infrastructure Abuse</h2>
              <p>You must not interfere with Mavly&apos;s platform infrastructure or availability, including denial-of-service attacks, automated abusive requests, excessive resource consumption, unauthorized API access, bypassing rate limits, or unauthorized database access.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 14 */}
            <section id="sec-14" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">14. Unauthorized Scraping and Reverse Engineering</h2>
              <p>You must not scrape private or restricted platform information without authorization, extract private user data, reverse engineer proprietary platform components except where permitted by law, decompile protected technology, or bypass technical restrictions.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 15 */}
            <section id="sec-15" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">15. Website Hosting and Deployment Restrictions</h2>
              <p>Websites generated or deployed through Mavly must comply with this Policy. Mavly may restrict deployment or access to websites that facilitate fraud, distribute malware, host prohibited content, violate intellectual property rights, facilitate phishing, or create security threats.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 16 */}
            <section id="sec-16" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">16. Third-Party Services</h2>
              <p>When connecting external services, you must comply with their applicable terms and restrictions, ensuring you have authorization to connect external accounts and credentials.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 17 */}
            <section id="sec-17" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">17. User Responsibility for Generated Websites</h2>
              <p>You are responsible for reviewing your projects before publishing them, ensuring your website is lawful, accurate, appropriately licensed, provides required consumer disclosures, follows applicable privacy requirements, and uses suitable security practices.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 18 */}
            <section id="sec-18" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">18. Reporting Violations</h2>
              <p>If you identify content or activity that appears to violate this Policy, you may report it to: <strong>Email:</strong> <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 19 */}
            <section id="sec-19" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">19. Investigation and Enforcement</h2>
              <p>Mavly may investigate suspected violations of this Policy and take proportionate action, including issuing warnings, restricting functionality, suspending projects or accounts, or terminating accounts in appropriate cases.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 20 */}
            <section id="sec-20" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">20. Appeals and Reviews</h2>
              <p>If you believe that Mavly has incorrectly restricted your account, project or deployment, you may request a review by emailing <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a>.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 21 */}
            <section id="sec-21" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">21. Relationship with Other Mavly Policies</h2>
              <p>This Acceptable Use Policy forms part of the Mavly legal documentation and should be read together with the Terms & Conditions, Privacy Policy, Refund & Cancellation Policy, and Cookie Policy.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 22 */}
            <section id="sec-22" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">22. Policy Updates</h2>
              <p>Mavly may update this Policy to reflect new features, security requirements, changes in AI functionality, hosting, legal obligations or abuse patterns. Updated versions will be published on <a href="https://mavly.xyz" className="text-[var(--color-accent)] hover:underline">https://mavly.xyz</a>.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 23 */}
            <section id="sec-23" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">23. Contact Information</h2>
              <p>For policy questions, violation reports and appeals, contact:</p>
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-5 space-y-2 text-sm">
                <p><strong>Business / Brand Name:</strong> Mavly</p>
                <p><strong>Proprietor:</strong> Mohammad Ashad</p>
                <p><strong>Business Structure:</strong> Sole Proprietorship</p>
                <p><strong>Registered Address:</strong><br />Benar Road, Parvati Nagar,<br />Jaipur, Rajasthan – 302012, India.</p>
                <p><strong>Official Legal Email:</strong> <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
                <p><strong>Website:</strong> <a href="https://mavly.xyz" className="text-[var(--color-accent)] hover:underline" target="_blank" rel="noreferrer">https://mavly.xyz</a></p>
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
