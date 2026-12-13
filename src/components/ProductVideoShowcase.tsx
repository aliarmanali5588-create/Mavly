import React, { useEffect, useRef, useState } from 'react';
import { motion, useInView, useReducedMotion } from 'motion/react';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const WISTIA_MEDIA_ID = '7t12kxe6cl';
const WISTIA_SWATCH_URL = `https://fast.wistia.com/embed/medias/${WISTIA_MEDIA_ID}/swatch`;

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'wistia-player': React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement>,
        HTMLElement
      > & {
        'media-id': string;
        aspect: string;
        preload?: string;
      };
    }
  }
}

let wistiaScriptsPromise: Promise<void> | undefined;

function loadWistiaScripts(): Promise<void> {
  if (!wistiaScriptsPromise) {
    wistiaScriptsPromise = Promise.all(
      [
        { src: 'https://fast.wistia.com/player.js', type: 'text/javascript' },
        {
          src: `https://fast.wistia.com/embed/${WISTIA_MEDIA_ID}.js`,
          type: 'module',
        },
      ].map(
        ({ src, type }) =>
          new Promise<void>((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.async = true;
            if (type === 'module') script.type = type;
            script.onload = () => resolve();
            script.onerror = () =>
              reject(new Error(`Failed to load Wistia player script: ${src}`));
            document.head.appendChild(script);
          })
      )
    )
      .then(() => undefined)
      .catch((error: unknown) => {
        wistiaScriptsPromise = undefined;
        throw error;
      });
  }

  return wistiaScriptsPromise;
}

export const ProductVideoShowcase: React.FC = () => {
  const containerRef = useRef<HTMLElement>(null);
  const isInView = useInView(containerRef, { once: true, amount: 0.2 });
  const shouldReduceMotion = useReducedMotion();
  const [isWistiaReady, setIsWistiaReady] = useState(false);
  const [wistiaLoadError, setWistiaLoadError] = useState(false);

  useEffect(() => {
    if (!isInView) return;

    let isActive = true;
    loadWistiaScripts()
      .then(() => {
        if (isActive) setIsWistiaReady(true);
      })
      .catch(() => {
        if (isActive) setWistiaLoadError(true);
      });

    return () => {
      isActive = false;
    };
  }, [isInView]);

  return (
    <section
      ref={containerRef}
      aria-labelledby="product-video-heading"
      className="w-full border-t border-[var(--color-border)] bg-[var(--color-background)] px-4 py-16 sm:px-10 sm:py-32"
    >
      <div className="mx-auto max-w-[1000px]">
        {/* Section Introduction */}
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={
            isInView || shouldReduceMotion ? { opacity: 1 } : { opacity: 0 }
          }
          transition={{ duration: 0.5, ease: easeMinimal }}
          className="mx-auto max-w-[660px] text-center"
        >
          <p className="text-[12px] font-medium tracking-[0.08em] uppercase text-[var(--color-accent)]">
            MEET MAVLY
          </p>
          <h2
            id="product-video-heading"
            className="mt-3 text-[clamp(1.68rem,3.4vw,2.75rem)] font-semibold leading-[1.12] tracking-[-0.028em] text-[var(--color-text-primary)]"
          >
            Your Ideas Deserve to Be Seen.
          </h2>
          <p className="mt-4 text-[15.5px] leading-[1.65] text-[var(--color-text-secondary)] sm:text-[16.5px]">
            From a simple idea to a beautiful website. See how Mavly turns your
            vision into reality with the power of AI.
          </p>
        </motion.div>

        {/* Cinematic Video Container */}
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
          animate={
            isInView || shouldReduceMotion
              ? { opacity: 1, y: 0 }
              : { opacity: 0, y: 12 }
          }
          transition={{ duration: 0.55, delay: 0.1, ease: easeMinimal }}
          className="mt-10 sm:mt-14"
        >
          <div
            className="relative w-full overflow-hidden rounded-[18px] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] shadow-[var(--color-shadow-card)]"
            style={{ aspectRatio: '16 / 9' }}
          >
            {isWistiaReady ? (
              <wistia-player
                className="absolute inset-0 h-full w-full"
                media-id={WISTIA_MEDIA_ID}
                aspect="1.7777777777777777"
                preload="none"
              />
            ) : wistiaLoadError ? (
              <p
                role="alert"
                className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-[var(--color-text-secondary)]"
              >
                The product video couldn’t be loaded. Please try again later.
              </p>
            ) : (
              <div
                role="status"
                className="absolute inset-0 flex items-center justify-center bg-center bg-contain bg-no-repeat text-sm text-[var(--color-text-secondary)]"
                style={{ backgroundImage: `url("${WISTIA_SWATCH_URL}")` }}
              >
                Loading video…
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </section>
  );
};