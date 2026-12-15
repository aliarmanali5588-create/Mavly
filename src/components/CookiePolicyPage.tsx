import React, { useEffect, useState, useRef } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, Cookie, ArrowUp, Menu } from 'lucide-react';

interface CookiePolicyPageProps {
  onNavigateHome: () => void;
}

export const CookiePolicyPage: React.FC<CookiePolicyPageProps> = ({ onNavigateHome }) => {
  const [activeSection, setActiveSection] = useState<string>('intro');
  const [mobileTocOpen, setMobileTocOpen] = useState<boolean>(false);
  const [showBackToTop, setShowBackToTop] = useState<boolean>(false);
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Cookie Policy — Mavly';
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
    { id: 'sec-2', number: '2', title: 'What Are Cookies?' },
    { id: 'sec-3', number: '3', title: 'Why Mavly Uses Cookies' },
    { id: 'sec-4', number: '4', title: 'Categories of Cookies' },
    { id: 'sec-5', number: '5', title: 'Third-Party Cookies' },
    { id: 'sec-6', number: '6', title: 'Cookies and Authentication' },
    { id: 'sec-7', number: '7', title: 'Managing Cookie Preferences' },
    { id: 'sec-8', number: '8', title: 'Browser Cookie Controls' },
    { id: 'sec-9', number: '9', title: 'Local Storage and Similar Technologies' },
    { id: 'sec-10', number: '10', title: 'Cookie Retention' },
    { id: 'sec-11', number: '11', title: 'Personal Data and Cookies' },
    { id: 'sec-12', number: '12', title: 'International Data Processing' },
    { id: 'sec-13', number: '13', title: 'Changes to This Cookie Policy' },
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
            <Cookie className="h-4 w-4" />
            Cookie Policy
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

        {/* Main Cookie Policy Content */}
        <main className="min-w-0">
          <div className="mb-10">
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--color-accent)]">
              Official Legal Document
            </p>
            <h1
              id="intro"
              className="mt-3 text-3xl font-extrabold tracking-tight text-[var(--color-text-primary)] sm:text-4xl"
            >
              Cookie Policy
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
                This Cookie Policy explains how Mavly uses cookies, browser storage and similar technologies when you visit or interact with our website and services.
              </p>
              <p>
                Mavly is an AI-powered website building platform operated by Mohammad Ashad as an individual business under a sole proprietorship structure in India.
              </p>
              <p>Cookies and similar technologies help websites remember information, maintain user sessions, provide essential functionality and understand how users interact with online services.</p>
              <p>This Policy explains what cookies are, why Mavly uses them, categories of cookies used, third-party cookies, how you can manage preferences, and how to contact Mavly.</p>
              <p>This Policy should be read together with the Mavly Privacy Policy and Terms & Conditions.</p>
            </div>

            <hr className="border-[var(--color-border)]" />

            {/* Section 2 */}
            <section id="sec-2" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">2. What Are Cookies?</h2>
              <p>Cookies are small text files that websites may store on your device when you visit them.</p>
              <p>They may contain information that helps a website recognize a browser, remember preferences, maintain a login session or support other website functionality.</p>
              <p>Cookies may be:</p>
              <ul className="list-disc pl-5 space-y-2">
                <li><strong>Session Cookies:</strong> Temporary cookies that generally expire when you close your browser or when the relevant session ends.</li>
                <li><strong>Persistent Cookies:</strong> Cookies that remain on your device until their defined expiration date or until you delete them.</li>
              </ul>
              <p>In addition to cookies, websites may use similar technologies such as local storage, session storage, pixel tags, web beacons and similar browser-based identifiers.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 3 */}
            <section id="sec-3" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">3. Why Mavly Uses Cookies</h2>
              <p>Mavly may use cookies and similar technologies for several purposes, including:</p>
              <ul className="list-disc pl-5 space-y-1.5">
                <li>3.1. Maintaining authentication sessions.</li>
                <li>3.2. Supporting secure account access.</li>
                <li>3.3. Remembering website and dashboard preferences.</li>
                <li>3.4. Remembering selected display themes where implemented.</li>
                <li>3.5. Supporting application functionality.</li>
                <li>3.6. Understanding website performance.</li>
                <li>3.7. Diagnosing application errors.</li>
                <li>3.8. Measuring usage and improving user experience where analytics technologies are enabled.</li>
                <li>3.9. Supporting marketing or advertising measurement where such technologies are actually used and legally permitted.</li>
              </ul>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 4 */}
            <section id="sec-4" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">4. Categories of Cookies</h2>
              <p>Mavly classifies cookies and similar technologies into the following categories according to their purposes:</p>
              
              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.1. Strictly Necessary Cookies</h3>
              <p>These cookies are necessary for essential website functionality, supporting user authentication, login sessions, security controls, session management, core application functionality, fraud prevention, and essential website navigation.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.2. Functional Cookies</h3>
              <p>Functional cookies help remember user preferences, such as light or dark mode preferences, user interface preferences, language preferences, and previously selected settings.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.3. Analytics and Performance Cookies</h3>
              <p>Where analytics technologies are enabled, Mavly may use these technologies to understand how visitors interact with the platform, measuring page visits, navigation patterns, feature usage, browser compatibility, application performance, technical errors, and general usage trends.</p>

              <h3 className="text-base font-semibold text-[var(--color-text-primary)] pt-2">4.4. Marketing and Advertising Cookies</h3>
              <p>Mavly may use advertising or marketing technologies if such functionality is introduced and enabled, helping measure advertising performance, campaign interactions, referrals, and marketing attribution.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 5 */}
            <section id="sec-5" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">5. Third-Party Cookies</h2>
              <p>Some features of Mavly may depend on external providers, including authentication providers, payment providers, analytics providers, AI service providers, infrastructure providers, and security services.</p>
              <p>Third-party providers may use cookies or similar technologies independently. Mavly does not control the independent cookie practices of external providers.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 6 */}
            <section id="sec-6" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">6. Cookies and Authentication</h2>
              <p>Mavly may use browser cookies or similar storage technologies to maintain authentication sessions, keep Users logged in, verify authentication, maintain secure sessions, prevent unauthorized access, and support account functionality.</p>
              <p>Deleting or blocking essential authentication cookies may cause logout or affect access to the platform.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 7 */}
            <section id="sec-7" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">7. Managing Cookie Preferences</h2>
              <p>Mavly may provide cookie preference controls where necessary or appropriate based on the technologies used and applicable legal requirements. Users may accept, reject, customize, or withdraw consent for optional cookies.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 8 */}
            <section id="sec-8" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">8. Browser Cookie Controls</h2>
              <p>Most modern browsers allow Users to control cookies through their settings. You may view stored cookies, delete existing cookies, block cookies, block third-party cookies, and configure browser privacy controls.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 9 */}
            <section id="sec-9" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">9. Local Storage and Similar Technologies</h2>
              <p>Mavly may use browser local storage, session storage or similar technologies where required by its application functionality to store preferences or temporary application information.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 10 */}
            <section id="sec-10" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">10. Cookie Retention</h2>
              <p>Cookies have different retention periods. Session cookies expire when their session ends, while persistent cookies remain until specified expiry or deletion. Third-party cookie retention is governed by the relevant provider&apos;s policies.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 11 */}
            <section id="sec-11" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">11. Personal Data and Cookies</h2>
              <p>Some cookies and similar technologies may process information that can identify or relate to an individual. Such processing is addressed through the Mavly Privacy Policy and applicable data protection laws.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 12 */}
            <section id="sec-12" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">12. International Data Processing</h2>
              <p>Certain third-party services used by Mavly may operate outside India. Where cookie-related information or personal data is transferred internationally, applicable data protection requirements and transfer restrictions will be considered.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 13 */}
            <section id="sec-13" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">13. Changes to This Cookie Policy</h2>
              <p>Mavly may update this Policy when website technology changes, new cookies are introduced, third-party providers change, analytics functionality changes, legal requirements change, or new application features are introduced.</p>
            </section>

            <hr className="border-[var(--color-border)]" />

            {/* Section 14 */}
            <section id="sec-14" className="space-y-4 text-sm sm:text-base leading-relaxed text-[var(--color-text-secondary)]">
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">14. Contact Information</h2>
              <p>For questions or requests concerning cookies and similar technologies, contact:</p>
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-5 space-y-2 text-sm">
                <p><strong>Business / Brand Name:</strong> Mavly</p>
                <p><strong>Proprietor:</strong> Mohammad Ashad</p>
                <p><strong>Business Structure:</strong> Sole Proprietorship</p>
                <p><strong>Registered Address:</strong><br />Benar Road, Parvati Nagar,<br />Jaipur, Rajasthan – 302012, India.</p>
                <p><strong>Legal Email:</strong> <a href="mailto:legal@mavly.xyz" className="text-[var(--color-accent)] hover:underline">legal@mavly.xyz</a></p>
                <p><strong>Website:</strong> <a href="https://mavly.xyz" className="text-[var(--color-accent)] hover:underline" target="_blank" rel="noreferrer">https://mavly.xyz</a></p>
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
