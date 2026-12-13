import React, { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChevronDown } from 'lucide-react';

interface FAQItem {
  id: string;
  number: string;
  question: string;
  answer: string;
}

const FAQ_ITEMS: FAQItem[] = [
  {
    id: 'what-is-mavly',
    number: '01',
    question: 'What is Mavly?',
    answer:
      'Mavly is a prompt-to-website workspace that turns plain-language ideas into structured, responsive websites backed by clean React and TypeScript code.',
  },
  {
    id: 'coding-knowledge',
    number: '02',
    question: 'Do I need coding knowledge to use Mavly?',
    answer:
      'No. You can start simply by describing what you want to build in everyday language, or choose a curated starter template to shape your website without writing code.',
  },
  {
    id: 'how-mavly-generates',
    number: '03',
    question: 'How does Mavly generate websites?',
    answer:
      'Mavly translates your prompt into structured page layouts, balanced typography, design tokens, and modular components—giving you both a visual preview and an organized project codebase.',
  },
  {
    id: 'edit-generated-website',
    number: '04',
    question: 'Can I edit my generated website?',
    answer:
      'Yes. You can iterate on your prompt, refine sections and design tokens, or modify the generated component files directly as your website evolves.',
  },
  {
    id: 'developers-continue',
    number: '05',
    question: 'Can developers continue working on projects created with Mavly?',
    answer:
      'Yes. Every project is structured as clean, readable React and TypeScript code so developers can inspect, customize, and extend the foundation without starting from scratch.',
  },
  {
    id: 'preview-before-publishing',
    number: '06',
    question: 'Can I preview my website before publishing?',
    answer:
      'Yes. You can inspect your website in a live preview across desktop and mobile viewports while building, ensuring layout proportions and interactions feel right before launch.',
  },
  {
    id: 'pricing-plans',
    number: '07',
    question: 'What pricing plans does Mavly offer?',
    answer:
      'Mavly offers Starter ($19/month), Pro ($29/month), Agency ($59/month), and Custom plans. Choosing yearly billing saves 20% across all standard plans.',
  },
  {
    id: 'teams-larger-projects',
    number: '08',
    question: 'Is there a plan for teams or larger projects?',
    answer:
      'Yes. The Agency plan supports multiple client project groups, client project organization and higher project limits, while Custom plans are tailored for teams and organizations with specific architectural requirements.',
  },
];

const easeMinimal = [0.16, 1, 0.3, 1] as const;

export const FAQSection: React.FC = () => {
  const [openFaqId, setOpenFaqId] = useState<string | null>(null);
  const shouldReduceMotion = useReducedMotion();

  const toggleItem = (id: string) => {
    setOpenFaqId((prev) => (prev === id ? null : id));
  };

  return (
    <section
      id="faq"
      aria-labelledby="faq-section-heading"
      className="w-full scroll-mt-[68px] sm:scroll-mt-[76px] border-t border-[var(--color-border)] bg-[var(--color-background)] px-4 py-16 sm:px-10 sm:py-32"
    >
      <div className="mx-auto max-w-[880px]">
        {/* Section Introduction */}
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.5, ease: easeMinimal }}
          className="mx-auto max-w-[580px] text-center"
        >
          <p className="text-[12px] font-medium tracking-[0.08em] uppercase text-[var(--color-accent)]">
            FREQUENTLY ASKED QUESTIONS
          </p>
          <h2
            id="faq-section-heading"
            className="mt-3 text-[clamp(1.68rem,3.4vw,2.75rem)] font-semibold leading-[1.12] tracking-[-0.028em] text-[var(--color-text-primary)]"
          >
            Questions? We&apos;ve got answers.
          </h2>
          <p className="mt-4 text-[16px] leading-[1.6] text-[var(--color-text-secondary)] sm:text-[17px]">
            Everything you need to know about building with Mavly.
          </p>
        </motion.div>

        {/* Minimalist Single-Open Accordion */}
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: 0.5, delay: 0.08, ease: easeMinimal }}
          className="mt-14 border-t border-[var(--color-border)] sm:mt-16"
        >
          {FAQ_ITEMS.map((item) => {
            const isOpen = openFaqId === item.id;
            const triggerId = `faq-trigger-${item.id}`;
            const panelId = `faq-panel-${item.id}`;

            return (
              <div
                key={item.id}
                className="border-b border-[var(--color-border)] transition-colors duration-200"
              >
                <button
                  id={triggerId}
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => toggleItem(item.id)}
                  className="group flex w-full cursor-pointer items-center justify-between gap-6 py-6 text-left transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-background)] sm:py-7"
                >
                  <div className="flex items-baseline gap-4 sm:gap-6">
                    <span
                      className={`shrink-0 text-[13px] font-medium tracking-[0.02em] tabular-nums transition-colors duration-150 ${
                        isOpen
                          ? 'text-[var(--color-accent)]'
                          : 'text-[var(--color-text-muted)] group-hover:text-[var(--color-accent)]'
                      }`}
                    >
                      {item.number}
                    </span>
                    <span
                      className={`text-[16px] font-medium leading-[1.4] tracking-[-0.015em] transition-colors duration-150 sm:text-[17.5px] ${
                        isOpen
                          ? 'text-[var(--color-text-primary)]'
                          : 'text-[var(--color-text-primary)] group-hover:text-[var(--color-accent)]'
                      }`}
                    >
                      {item.question}
                    </span>
                  </div>

                  <motion.span
                    aria-hidden="true"
                    initial={false}
                    animate={{ rotate: isOpen ? 180 : 0 }}
                    transition={
                      shouldReduceMotion
                        ? { duration: 0 }
                        : { duration: 0.28, ease: easeMinimal }
                    }
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors duration-150 ${
                      isOpen
                        ? 'border-[var(--color-accent)]/40 bg-[var(--color-accent-tint)] text-[var(--color-accent)]'
                        : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] group-hover:border-[var(--color-accent)]/45 group-hover:text-[var(--color-accent)]'
                    }`}
                  >
                    <ChevronDown className="h-4 w-4" strokeWidth={1.75} />
                  </motion.span>
                </button>

                <AnimatePresence initial={false}>
                  {isOpen && (
                    <motion.div
                      id={panelId}
                      role="region"
                      aria-labelledby={triggerId}
                      initial={
                        shouldReduceMotion
                          ? { opacity: 1 }
                          : { height: 0, opacity: 0 }
                      }
                      animate={
                        shouldReduceMotion
                          ? { opacity: 1 }
                          : { height: 'auto', opacity: 1 }
                      }
                      exit={
                        shouldReduceMotion
                          ? { opacity: 0 }
                          : { height: 0, opacity: 0 }
                      }
                      transition={
                        shouldReduceMotion
                          ? { duration: 0 }
                          : { duration: 0.3, ease: easeMinimal }
                      }
                      className="overflow-hidden"
                    >
                      <div className="pb-6 pl-6 pr-2 sm:pb-7 sm:pl-11 sm:pr-14">
                        <p className="max-w-[66ch] text-[15px] leading-[1.65] text-[var(--color-text-secondary)] sm:text-[15.5px]">
                          {item.answer}
                        </p>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </motion.div>
      </div>
    </section>
  );
};
