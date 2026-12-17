import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import homeBannerUrl from '../../HomeBanner.avif';
import { IdeaComposer } from './IdeaComposer';

interface HeroProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  focusTrigger: number;
  onNavigateToLogin: () => void;
  onNavigateToPricing?: () => void;
  onNavigateToWorkspace: (projectId: string) => void;
}

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const HEADLINE_KEYWORDS = [
  'Beautiful',
  'Modern',
  'Stunning',
  'Professional',
  'Creative',
  'Responsive',
  'Premium',
] as const;

const SUFFIX_TEXT = ' Websites.';
const LONGEST_PHRASE = `Professional${SUFFIX_TEXT}`;

const TYPING_INTERVAL_MS = 65;
const DELETING_INTERVAL_MS = 38;
const PAUSE_AFTER_PHRASE_MS = 2200;
const PAUSE_BEFORE_NEXT_MS = 260;

const TypewriterPhrase: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const [wordIndex, setWordIndex] = useState(0);
  const [charCount, setCharCount] = useState(0);
  const [phase, setPhase] = useState<'typing' | 'pausing' | 'deleting' | 'waiting'>('typing');

  useEffect(() => {
    if (shouldReduceMotion) return;

    const currentPhrase = `${HEADLINE_KEYWORDS[wordIndex]}${SUFFIX_TEXT}`;
    let timeoutId: number;

    if (phase === 'typing') {
      if (charCount < currentPhrase.length) {
        timeoutId = window.setTimeout(() => {
          setCharCount((c) => c + 1);
        }, TYPING_INTERVAL_MS);
      } else {
        timeoutId = window.setTimeout(() => {
          setPhase('pausing');
        }, 0);
      }
    } else if (phase === 'pausing') {
      timeoutId = window.setTimeout(() => {
        setPhase('deleting');
      }, PAUSE_AFTER_PHRASE_MS);
    } else if (phase === 'deleting') {
      if (charCount > 0) {
        timeoutId = window.setTimeout(() => {
          setCharCount((c) => c - 1);
        }, DELETING_INTERVAL_MS);
      } else {
        timeoutId = window.setTimeout(() => {
          setPhase('waiting');
        }, 0);
      }
    } else {
      timeoutId = window.setTimeout(() => {
        setWordIndex((idx) => (idx + 1) % HEADLINE_KEYWORDS.length);
        setPhase('typing');
      }, PAUSE_BEFORE_NEXT_MS);
    }

    return () => window.clearTimeout(timeoutId);
  }, [charCount, phase, shouldReduceMotion, wordIndex]);

  if (shouldReduceMotion) {
    return (
      <span className="inline-grid text-left align-baseline">
        <span
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 select-none whitespace-nowrap pr-[0.12em]"
        >
          {LONGEST_PHRASE}
        </span>
        <span className="col-start-1 row-start-1 whitespace-nowrap">
          <span className="text-[var(--color-accent)]">{HEADLINE_KEYWORDS[0]}</span>
          <span className="text-[var(--color-text-primary)]">{SUFFIX_TEXT}</span>
        </span>
      </span>
    );
  }

  const currentKeyword = HEADLINE_KEYWORDS[wordIndex];
  const currentPhrase = `${currentKeyword}${SUFFIX_TEXT}`;
  const displayedText = currentPhrase.slice(0, charCount);
  const keywordPart = displayedText.slice(0, currentKeyword.length);
  const suffixPart = displayedText.slice(currentKeyword.length);

  return (
    <span className="inline-grid text-left align-baseline" aria-hidden="true">
      {/* Reserve exact horizontal & vertical space for 'Professional Websites.' + cursor */}
      <span className="invisible col-start-1 row-start-1 select-none whitespace-nowrap pr-[0.12em]">
        {LONGEST_PHRASE}
      </span>
      <span className="col-start-1 row-start-1 whitespace-nowrap">
        <span className="text-[var(--color-accent)]">{keywordPart}</span>
        <span className="text-[var(--color-text-primary)]">{suffixPart}</span>
        <motion.span
          animate={{ opacity: [1, 1, 0, 0] }}
          transition={{
            duration: 1.0,
            repeat: Infinity,
            times: [0, 0.49, 0.5, 1],
            ease: 'linear',
          }}
          className="ml-[2px] inline-block h-[0.82em] w-[2px] translate-y-[0.06em] rounded-[1px] bg-[var(--color-accent)]"
        />
      </span>
    </span>
  );
};

export const HomeBannerBackground: React.FC = () => (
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
      style={{ backgroundColor: 'var(--color-banner-overlay)' }}
    />
    <div
      className="absolute inset-x-0 bottom-0 h-28"
      style={{
        background:
          'linear-gradient(to bottom, transparent 0%, var(--color-background) 100%)',
      }}
    />
  </div>
);

export const Hero: React.FC<HeroProps> = ({
  prompt,
  onPromptChange,
  focusTrigger,
  onNavigateToLogin,
  onNavigateToPricing,
  onNavigateToWorkspace,
}) => {
  return (
    <main className="relative flex min-h-[calc(100dvh-68px)] sm:min-h-[calc(100dvh-76px)] w-full flex-col items-center justify-center overflow-hidden px-4 pt-12 pb-16 sm:px-10 sm:pt-20 sm:pb-28">
      {/* Subtle Atmospheric Hero Banner */}
      <HomeBannerBackground />

      <div className="relative z-10 mx-auto flex w-full max-w-[960px] flex-col items-center text-center">
        {/* Hero Headline with Animated Typewriter Phrase */}
        <motion.h1
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: 0.06, ease: easeMinimal }}
          aria-label="Build Beautiful Websites."
          className="max-w-full text-[clamp(1.42rem,4.3vw,3.75rem)] font-semibold leading-[1.12] tracking-[-0.03em] text-[var(--color-text-primary)]"
        >
          <span className="block sm:inline">Build </span>
          <TypewriterPhrase />
        </motion.h1>

        {/* Hero Subheadline */}
        <motion.p
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: 0.1, ease: easeMinimal }}
          className="mt-4 max-w-[540px] text-[15.5px] font-normal leading-[1.6] text-[var(--color-text-secondary)] sm:mt-5 sm:text-[17.5px]"
        >
          You can build something of your own.
        </motion.p>

        {/* Central Interactive Element: Idea Input Composer */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.52, delay: 0.14, ease: easeMinimal }}
          className="mt-8 flex w-full justify-center sm:mt-10"
        >
          <IdeaComposer
            prompt={prompt}
            onPromptChange={onPromptChange}
            focusTrigger={focusTrigger}
            onNavigateToLogin={onNavigateToLogin}
            onNavigateToPricing={onNavigateToPricing}
            onNavigateToWorkspace={onNavigateToWorkspace}
          />
        </motion.div>
      </div>
    </main>
  );
};
