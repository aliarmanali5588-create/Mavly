import React, { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Check,
  Compass,
  Layers,
  Mail,
  MapPin,
  Menu,
  Sparkles,
  X,
} from 'lucide-react';
import pavilionImg from '../../assets/images/architecture_studio_pavilion_1796755013032.jpg';
import {
  PREVIEW_PAGES,
  type ColorPalettePreset,
  type FontPreset,
  type PreviewPageId,
  type ThemePreset,
  type WorkspaceSiteSettings,
} from './workspaceData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

interface IllustrativeWebsitePreviewProps {
  activePage: PreviewPageId;
  onNavigatePage: (page: PreviewPageId) => void;
  theme: ThemePreset;
  palette: ColorPalettePreset;
  font: FontPreset;
  siteSettings: WorkspaceSiteSettings;
  isMobileDevice: boolean;
  refreshVersion: number;
}

export const IllustrativeWebsitePreview: React.FC<
  IllustrativeWebsitePreviewProps
> = ({
  activePage,
  onNavigatePage,
  theme,
  palette,
  font,
  siteSettings,
  isMobileDevice,
  refreshVersion,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [contactSubmitted, setContactSubmitted] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');

  const displayBrand =
    siteSettings.siteTitle.trim() || 'Atelier Nord Advisory';
  const displayDesc =
    siteSettings.siteDescription.trim() ||
    'Independent strategy and architectural design studio helping modern teams build lasting digital products.';

  const cardBg =
    theme.surfaceTint === 'tinted' ? palette.softSurface : palette.surface;
  const cardSurfaceClass = `${theme.radiusClass} ${theme.borderWidthClass} ${
    theme.cardShadowClass ?? ''
  }`.trim();

  const headingStyle: React.CSSProperties = {
    fontFamily: font.headingFamily,
    letterSpacing: theme.headingTracking,
    color: palette.text,
  };

  const bodyStyle: React.CSSProperties = {
    fontFamily: font.bodyFamily,
    color: palette.muted,
  };

  const handlePageSelect = (page: PreviewPageId) => {
    onNavigatePage(page);
    setMobileMenuOpen(false);
  };

  return (
    <motion.div
      key={`${activePage}-${refreshVersion}`}
      initial={shouldReduceMotion ? false : { opacity: 0.72 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2, ease: easeMinimal }}
      className="min-h-[560px] w-full transition-colors duration-200"
      style={{
        backgroundColor: palette.background,
        color: palette.text,
        fontFamily: font.bodyFamily,
      }}
    >
      {/* Preview Website Header */}
      <header
        className="border-b px-4 py-3 sm:px-5 sm:py-3.5"
        style={{
          backgroundColor: palette.surface,
          borderColor: palette.border,
        }}
      >
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => handlePageSelect('home')}
            className="flex min-w-0 cursor-pointer items-center gap-2.5 text-left focus:outline-none"
          >
            {siteSettings.faviconDataUrl ? (
              <img
                src={siteSettings.faviconDataUrl}
                alt=""
                className="h-6 w-6 rounded object-cover"
              />
            ) : (
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center text-[11px] font-semibold ${theme.buttonRadiusClass}`}
                style={{
                  backgroundColor: palette.accent,
                  color: palette.accentContrast,
                }}
              >
                {displayBrand.charAt(0).toUpperCase()}
              </span>
            )}
            <span
              className="truncate text-[14px] font-semibold"
              style={headingStyle}
            >
              {displayBrand}
            </span>
          </button>

          {!isMobileDevice ? (
            <nav
              aria-label="Preview site navigation"
              className="hidden items-center gap-5 sm:flex"
            >
              {PREVIEW_PAGES.map((page) => {
                const isActive = activePage === page.id;
                return (
                  <button
                    key={page.id}
                    type="button"
                    onClick={() => handlePageSelect(page.id)}
                    className="cursor-pointer text-[12.5px] font-medium transition-opacity duration-150 hover:opacity-75 focus:outline-none"
                    style={{
                      color: isActive ? palette.accent : palette.muted,
                      fontWeight: isActive ? 600 : 500,
                    }}
                  >
                    {page.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => handlePageSelect('contact')}
                className={`cursor-pointer px-3 py-1.5 text-[12px] font-medium transition-opacity duration-150 hover:opacity-90 focus:outline-none ${theme.buttonRadiusClass}`}
                style={{
                  backgroundColor: palette.accent,
                  color: palette.accentContrast,
                }}
              >
                Book Consult
              </button>
            </nav>
          ) : (
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label="Toggle mobile site menu"
              className={`flex h-8 w-8 cursor-pointer items-center justify-center ${theme.borderWidthClass} ${theme.buttonRadiusClass}`}
              style={{
                borderColor: palette.border,
                color: palette.text,
              }}
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4" />
              ) : (
                <Menu className="h-4 w-4" />
              )}
            </button>
          )}
        </div>

        {/* Mobile Nav Drawer inside preview */}
        {isMobileDevice && mobileMenuOpen && (
          <div
            className="mt-3 space-y-1 border-t pt-2.5"
            style={{ borderColor: palette.border }}
          >
            {PREVIEW_PAGES.map((page) => (
              <button
                key={page.id}
                type="button"
                onClick={() => handlePageSelect(page.id)}
                className={`block w-full cursor-pointer px-2.5 py-1.5 text-left text-[12.5px] font-medium ${theme.buttonRadiusClass}`}
                style={{
                  backgroundColor:
                    activePage === page.id
                      ? palette.softSurface
                      : 'transparent',
                  color: activePage === page.id ? palette.text : palette.muted,
                }}
              >
                {page.label}
              </button>
            ))}
          </div>
        )}
      </header>

      {/* Main Content By Active Page */}
      <main className="mx-auto max-w-4xl px-4 py-6 sm:px-7 sm:py-10">
        {activePage === 'home' && (
          <div className="space-y-8 sm:space-y-10">
            {/* Hero Section */}
            <section
              className={`grid gap-6 ${
                isMobileDevice ? 'grid-cols-1' : 'md:grid-cols-[1.15fr_0.85fr]'
              } items-center`}
            >
              <div>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium ${theme.buttonRadiusClass}`}
                  style={{
                    backgroundColor: palette.softSurface,
                    color: palette.accent,
                  }}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>Architectural Strategy &amp; Design</span>
                </span>
                <h1
                  className={`mt-4 font-semibold leading-[1.1] ${
                    isMobileDevice
                      ? 'text-[24px]'
                      : 'text-[clamp(1.5rem,4vw,2rem)]'
                  }`}
                  style={headingStyle}
                >
                  Measured digital clarity for modern teams.
                </h1>
                <p
                  className="mt-3.5 text-[14px] leading-[1.6]"
                  style={bodyStyle}
                >
                  {displayDesc}
                </p>

                <div className="mt-6 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handlePageSelect('services')}
                    className={`inline-flex cursor-pointer items-center gap-1.5 px-4 py-2 text-[12.5px] font-medium transition-opacity hover:opacity-90 ${theme.buttonRadiusClass}`}
                    style={{
                      backgroundColor: palette.accent,
                      color: palette.accentContrast,
                    }}
                  >
                    <span>Explore Capabilities</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePageSelect('about')}
                    className={`inline-flex cursor-pointer items-center px-4 py-2 text-[12.5px] font-medium ${theme.borderWidthClass} ${theme.buttonRadiusClass}`}
                    style={{
                      backgroundColor: palette.surface,
                      borderColor: palette.border,
                      color: palette.text,
                    }}
                  >
                    Our Story
                  </button>
                </div>
              </div>

              <div
                className={`overflow-hidden ${cardSurfaceClass}`}
                style={{
                  borderColor: palette.border,
                  backgroundColor: palette.surface,
                }}
              >
                <img
                  src={pavilionImg}
                  alt="Architectural pavilion illustration"
                  className="h-[180px] sm:h-[220px] w-full object-cover"
                />
                <div
                  className="border-t px-4 py-2.5 text-[11.5px]"
                  style={{
                    borderColor: palette.border,
                    color: palette.muted,
                  }}
                >
                  Selected Studio Work · Copenhagen &amp; Zurich
                </div>
              </div>
            </section>

            {/* About Summary Section */}
            <section
              className={`${cardSurfaceClass} p-5`}
              style={{
                backgroundColor: cardBg,
                borderColor: palette.border,
              }}
            >
              <div
                className={`grid gap-5 ${
                  isMobileDevice ? 'grid-cols-1' : 'sm:grid-cols-3'
                }`}
              >
                {[
                  {
                    title: 'Research-Led Systems',
                    body: 'Every engagement starts with structured discovery and technical alignment.',
                  },
                  {
                    title: 'Editorial Precision',
                    body: 'Calm typographic hierarchy built for clarity across desktop and mobile.',
                  },
                  {
                    title: 'Durable Delivery',
                    body: 'Modular foundations designed so internal teams ship faster with confidence.',
                  },
                ].map((item) => (
                  <div key={item.title}>
                    <h2
                      className="text-[14px] font-semibold"
                      style={headingStyle}
                    >
                      {item.title}
                    </h2>
                    <p
                      className="mt-1.5 text-[12.5px] leading-[1.55]"
                      style={bodyStyle}
                    >
                      {item.body}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* Features & Contact Band */}
            <section
              className={`grid gap-4 ${
                isMobileDevice ? 'grid-cols-1' : 'sm:grid-cols-2'
              }`}
            >
              <div
                className={`${cardSurfaceClass} p-5`}
                style={{
                  backgroundColor: palette.surface,
                  borderColor: palette.border,
                }}
              >
                <Compass
                  className="h-4 w-4"
                  style={{ color: palette.accent }}
                />
                <h3
                  className="mt-3 text-[15px] font-semibold"
                  style={headingStyle}
                >
                  Structured Brand Architecture
                </h3>
                <p
                  className="mt-1.5 text-[12.5px] leading-[1.6]"
                  style={bodyStyle}
                >
                  Harmonize product positioning, visual tokens, and multi-page
                  storytelling under one cohesive direction.
                </p>
              </div>

              <div
                className={`${cardSurfaceClass} flex flex-col justify-between p-5`}
                style={{
                  backgroundColor: palette.softSurface,
                  borderColor: palette.border,
                }}
              >
                <div>
                  <h3
                    className="text-[15px] font-semibold"
                    style={headingStyle}
                  >
                    Start a Conversation
                  </h3>
                  <p
                    className="mt-1.5 text-[12.5px] leading-[1.6]"
                    style={bodyStyle}
                  >
                    Schedule a 30-minute scoping review with our senior design
                    leads.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handlePageSelect('contact')}
                  className={`mt-4 inline-flex w-fit cursor-pointer items-center gap-1.5 px-3.5 py-2 text-[12px] font-medium ${theme.buttonRadiusClass}`}
                  style={{
                    backgroundColor: palette.accent,
                    color: palette.accentContrast,
                  }}
                >
                  <span>Contact Studio</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </section>
          </div>
        )}

        {activePage === 'about' && (
          <div className="space-y-8">
            <section>
              <span
                className="text-[11px] font-medium uppercase tracking-[0.06em]"
                style={{ color: palette.accent }}
              >
                Studio Story
              </span>
              <h1
                className="mt-2 text-[28px] font-semibold leading-[1.15]"
                style={headingStyle}
              >
                Founded on quiet craft and measurable outcomes.
              </h1>
              <p
                className="mt-3 max-w-2xl text-[14px] leading-[1.65]"
                style={bodyStyle}
              >
                {displayBrand} partners with leadership teams who value
                restraint, editorial clarity, and long-term engineering
                discipline over fleeting visual noise.
              </p>
            </section>

            <section
              className={`grid gap-4 ${
                isMobileDevice ? 'grid-cols-1' : 'sm:grid-cols-3'
              }`}
            >
              {[
                {
                  label: 'Principle 01',
                  title: 'Clarity before ornamentation',
                  detail:
                    'Every surface, spacing token, and heading serves reader comprehension.',
                },
                {
                  label: 'Principle 02',
                  title: 'Systems that scale',
                  detail:
                    'Reusable patterns keep growing product suites cohesive.',
                },
                {
                  label: 'Principle 03',
                  title: 'Calm collaboration',
                  detail:
                    'Weekly design reviews with transparent scope and clear milestones.',
                },
              ].map((p) => (
                <div
                  key={p.label}
                  className={`${cardSurfaceClass} p-4`}
                  style={{
                    backgroundColor: palette.surface,
                    borderColor: palette.border,
                  }}
                >
                  <span
                    className="text-[10.5px] font-semibold uppercase tracking-[0.06em]"
                    style={{ color: palette.accent }}
                  >
                    {p.label}
                  </span>
                  <h2
                    className="mt-2 text-[14px] font-semibold"
                    style={headingStyle}
                  >
                    {p.title}
                  </h2>
                  <p
                    className="mt-1.5 text-[12.5px] leading-[1.55]"
                    style={bodyStyle}
                  >
                    {p.detail}
                  </p>
                </div>
              ))}
            </section>
          </div>
        )}

        {activePage === 'services' && (
          <div className="space-y-8">
            <section>
              <span
                className="text-[11px] font-medium uppercase tracking-[0.06em]"
                style={{ color: palette.accent }}
              >
                Capabilities
              </span>
              <h1
                className="mt-2 text-[28px] font-semibold leading-[1.15]"
                style={headingStyle}
              >
                Focused retainers and flagship product launches.
              </h1>
              <p
                className="mt-3 max-w-2xl text-[14px] leading-[1.6]"
                style={bodyStyle}
              >
                Structured sprints engineered to take your web presence from
                early concept to durable production quality.
              </p>
            </section>

            <section
              className={`grid gap-4 ${
                isMobileDevice ? 'grid-cols-1' : 'sm:grid-cols-2'
              }`}
            >
              {[
                {
                  title: 'Digital Flagship & Web Architecture',
                  points: [
                    'Information architecture & content pacing',
                    'Responsive multi-page design system',
                    'Accessible component tokens',
                  ],
                },
                {
                  title: 'Product Interface Refinement',
                  points: [
                    'Design audit & hierarchy simplification',
                    'Interactive prototyping & handoff specs',
                    'Design-to-engineering QA partnership',
                  ],
                },
              ].map((service) => (
                <div
                  key={service.title}
                  className={`${cardSurfaceClass} p-5`}
                  style={{
                    backgroundColor: palette.surface,
                    borderColor: palette.border,
                  }}
                >
                  <Layers
                    className="h-4 w-4"
                    style={{ color: palette.accent }}
                  />
                  <h2
                    className="mt-3 text-[15px] font-semibold"
                    style={headingStyle}
                  >
                    {service.title}
                  </h2>
                  <ul className="mt-3 space-y-2">
                    {service.points.map((pt) => (
                      <li
                        key={pt}
                        className="flex items-start gap-2 text-[12.5px]"
                        style={bodyStyle}
                      >
                        <Check
                          className="mt-0.5 h-3.5 w-3.5 shrink-0"
                          style={{ color: palette.accent }}
                        />
                        <span>{pt}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          </div>
        )}

        {activePage === 'contact' && (
          <div
            className={`grid gap-6 ${
              isMobileDevice ? 'grid-cols-1' : 'md:grid-cols-[1.1fr_0.9fr]'
            }`}
          >
            <div
              className={`${cardSurfaceClass} p-5`}
              style={{
                backgroundColor: palette.surface,
                borderColor: palette.border,
              }}
            >
              <h1
                className="text-[22px] font-semibold"
                style={headingStyle}
              >
                Direct Inquiry
              </h1>
              <p className="mt-1.5 text-[12.5px]" style={bodyStyle}>
                Interactive preview form — submissions stay local inside this
                preview.
              </p>

              <form
                className="mt-4 space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  setContactSubmitted(true);
                }}
              >
                <div>
                  <label
                    htmlFor="preview-contact-name"
                    className="block text-[11.5px] font-medium"
                    style={{ color: palette.text }}
                  >
                    Full Name
                  </label>
                  <input
                    id="preview-contact-name"
                    type="text"
                    value={contactName}
                    onChange={(e) => {
                      setContactName(e.target.value);
                      setContactSubmitted(false);
                    }}
                    placeholder="Alex Morgan"
                    className={`mt-1 h-9 w-full px-3 text-[12.5px] focus:outline-none ${theme.borderWidthClass} ${theme.buttonRadiusClass}`}
                    style={{
                      backgroundColor: palette.background,
                      borderColor: palette.border,
                      color: palette.text,
                    }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="preview-contact-email"
                    className="block text-[11.5px] font-medium"
                    style={{ color: palette.text }}
                  >
                    Work Email
                  </label>
                  <input
                    id="preview-contact-email"
                    type="email"
                    value={contactEmail}
                    onChange={(e) => {
                      setContactEmail(e.target.value);
                      setContactSubmitted(false);
                    }}
                    placeholder="alex@company.com"
                    className={`mt-1 h-9 w-full px-3 text-[12.5px] focus:outline-none ${theme.borderWidthClass} ${theme.buttonRadiusClass}`}
                    style={{
                      backgroundColor: palette.background,
                      borderColor: palette.border,
                      color: palette.text,
                    }}
                  />
                </div>

                <button
                  type="submit"
                  className={`inline-flex cursor-pointer items-center gap-1.5 px-4 py-2 text-[12.5px] font-medium ${theme.buttonRadiusClass}`}
                  style={{
                    backgroundColor: palette.accent,
                    color: palette.accentContrast,
                  }}
                >
                  <span>Send Preview Inquiry</span>
                </button>

                {contactSubmitted && (
                  <p
                    className="text-[12px] font-medium"
                    style={{ color: palette.accent }}
                  >
                    Preview inquiry captured locally (not transmitted).
                  </p>
                )}
              </form>
            </div>

            <div className="space-y-3">
              <div
                className={`${cardSurfaceClass} p-4`}
                style={{
                  backgroundColor: palette.surface,
                  borderColor: palette.border,
                }}
              >
                <div className="flex items-center gap-2">
                  <Mail className="h-4 w-4" style={{ color: palette.accent }} />
                  <h2
                    className="text-[13.5px] font-semibold"
                    style={headingStyle}
                  >
                    Studio Desk
                  </h2>
                </div>
                <p className="mt-1.5 text-[12.5px]" style={bodyStyle}>
                  hello@atelier-nord.example · Mon–Fri, 09:00–17:30 CET
                </p>
              </div>

              <div
                className={`${cardSurfaceClass} p-4`}
                style={{
                  backgroundColor: palette.surface,
                  borderColor: palette.border,
                }}
              >
                <div className="flex items-center gap-2">
                  <MapPin
                    className="h-4 w-4"
                    style={{ color: palette.accent }}
                  />
                  <h2
                    className="text-[13.5px] font-semibold"
                    style={headingStyle}
                  >
                    Studios
                  </h2>
                </div>
                <p className="mt-1.5 text-[12.5px]" style={bodyStyle}>
                  Bredgade 45, Copenhagen · Talstrasse 18, Zurich
                </p>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Preview Website Footer */}
      <footer
        className="border-t px-5 py-5"
        style={{
          backgroundColor: palette.surface,
          borderColor: palette.border,
        }}
      >
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 text-[11.5px]">
          <span style={{ color: palette.muted }}>
            © {new Date().getFullYear()} {displayBrand}
          </span>

          <div className="flex items-center gap-4">
            {siteSettings.showAttribution && (
              <span
                className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: palette.background,
                  borderColor: palette.border,
                  color: palette.text,
                }}
              >
                Built with Mavly · Illustrative Preview
              </span>
            )}
          </div>
        </div>
      </footer>
    </motion.div>
  );
};
