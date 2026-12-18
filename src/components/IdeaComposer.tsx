import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useInView,
  useReducedMotion,
} from 'motion/react';
import {
  ComposerBottomToolbar,
  ComposerStatusBars,
  FixedComposerTextarea,
  useComposerAttachments,
} from './ComposerControls';
import { useAuth } from '../context/AuthContext';
import {
  clearPendingPrompt,
  savePendingPrompt,
} from '../lib/pendingPrompt';
import {
  clearGenerationOperationId,
  generationOperationId,
  shouldClearGenerationOperationId,
} from '../lib/generationOperation';
import {
  launchTotalumProject,
  TotalumApiClientError,
} from '../services/totalumApi';

interface IdeaComposerProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  focusTrigger: number;
  onNavigateToLogin: () => void;
  onNavigateToPricing?: () => void;
  onNavigateToWorkspace: (projectId: string) => void;
}

const TYPEWRITER_PLACEHOLDERS = [
  'Build a modern SaaS dashboard with analytics...',
  'Create a luxury fashion e-commerce website...',
  'Design a professional personal portfolio...',
  'Build a restaurant website with online reservations...',
  'Create a modern real estate listing platform...',
  'Build a fitness and wellness website...',
  'Design a premium digital marketing agency website...',
  'Create an online learning platform...',
  'Build a hotel booking website...',
  'Design a modern project management platform...',
  'Create a creative photography portfolio...',
  'Build a subscription-based SaaS website...',
  'Design a modern travel agency website...',
  'Create an online furniture shopping website...',
  'Build a professional consulting business website...',
] as const;

const PLACEHOLDER_TYPING_MS = 35;
const PLACEHOLDER_ERASING_MS = 20;
const PLACEHOLDER_PAUSE_TYPED_MS = 1500;
const PLACEHOLDER_PAUSE_NEXT_MS = 320;
export const BLUR_RESUME_DELAY_MS = 380;

interface TypewriterPlaceholderProps {
  visible: boolean;
  isAnimating: boolean;
  textClassName?: string;
}

export const TypewriterPlaceholder: React.FC<TypewriterPlaceholderProps> = React.memo(
  ({
    visible,
    isAnimating,
    textClassName = 'text-[16px] leading-[1.6] sm:text-[17px]',
  }) => {
    const shouldReduceMotion = useReducedMotion();
    const [promptIndex, setPromptIndex] = useState(0);
    const [charCount, setCharCount] = useState(0);
    const [phase, setPhase] = useState<
      'typing' | 'pausing' | 'deleting' | 'waiting'
    >('typing');
    const wasAnimatingRef = useRef(false);

    useEffect(() => {
      if (shouldReduceMotion) return;

      if (!isAnimating) {
        if (wasAnimatingRef.current) {
          wasAnimatingRef.current = false;
          setCharCount(0);
          setPhase('typing');
        }
        return;
      }

      wasAnimatingRef.current = true;
      const targetText = TYPEWRITER_PLACEHOLDERS[promptIndex];
      let timeoutId: number;

      if (phase === 'typing') {
        if (charCount < targetText.length) {
          timeoutId = window.setTimeout(() => {
            setCharCount((prev) => prev + 1);
          }, PLACEHOLDER_TYPING_MS);
        } else {
          timeoutId = window.setTimeout(() => {
            setPhase('pausing');
          }, 0);
        }
      } else if (phase === 'pausing') {
        timeoutId = window.setTimeout(() => {
          setPhase('deleting');
        }, PLACEHOLDER_PAUSE_TYPED_MS);
      } else if (phase === 'deleting') {
        if (charCount > 0) {
          timeoutId = window.setTimeout(() => {
            setCharCount((prev) => prev - 1);
          }, PLACEHOLDER_ERASING_MS);
        } else {
          timeoutId = window.setTimeout(() => {
            setPhase('waiting');
          }, 0);
        }
      } else {
        timeoutId = window.setTimeout(() => {
          setPromptIndex((prev) => (prev + 1) % TYPEWRITER_PLACEHOLDERS.length);
          setPhase('typing');
        }, PLACEHOLDER_PAUSE_NEXT_MS);
      }

      return () => window.clearTimeout(timeoutId);
    }, [charCount, isAnimating, phase, promptIndex, shouldReduceMotion]);

    if (!visible) return null;

    if (shouldReduceMotion) {
      return (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 select-none overflow-hidden text-left text-[var(--color-text-muted)] ${textClassName}`}
        >
          <span>{TYPEWRITER_PLACEHOLDERS[0]}</span>
        </div>
      );
    }

    const activeText = TYPEWRITER_PLACEHOLDERS[promptIndex].slice(0, charCount);

    return (
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 select-none overflow-hidden text-left text-[var(--color-text-muted)] ${textClassName}`}
      >
        <span>{activeText}</span>
        {isAnimating && (
          <motion.span
            animate={{ opacity: [1, 1, 0, 0] }}
            transition={{
              duration: 0.95,
              repeat: Infinity,
              times: [0, 0.49, 0.5, 1],
              ease: 'linear',
            }}
            className="ml-[1.5px] inline-block h-[1.05em] w-[1.5px] translate-y-[2.5px] bg-[var(--color-accent)]"
          />
        )}
      </div>
    );
  }
);

TypewriterPlaceholder.displayName = 'TypewriterPlaceholder';

interface PromptStarter {
  label: string;
  text: string;
}

const PROMPT_STARTERS: PromptStarter[] = [
  {
    label: 'Architecture studio',
    text: 'An editorial website for a Zurich-based residential architecture studio featuring project monographs, spatial philosophy, and private consultation booking.',
  },
  {
    label: 'Botanical skincare',
    text: 'A refined digital flagship for a cold-pressed botanical skincare house with formulation stories, ingredient provenance, and a calm product showcase.',
  },
  {
    label: 'Climate SaaS',
    text: 'An enterprise SaaS homepage for a carbon accounting platform with clear workflow architecture, audit readiness metrics, and a demo request flow.',
  },
];

const easeMinimal = [0.16, 1, 0.3, 1] as const;

export const IdeaComposer: React.FC<IdeaComposerProps> = ({
  prompt,
  onPromptChange,
  focusTrigger,
  onNavigateToLogin,
  onNavigateToPricing,
  onNavigateToWorkspace,
}) => {
  const { user, accessToken } = useAuth();
  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const blurDelayTimerRef = useRef<number | null>(null);

  const isComposerInView = useInView(containerRef, { amount: 0.15 });
  const [isFocused, setIsFocused] = useState(false);
  const [isBlurCooldown, setIsBlurCooldown] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [limitReached, setLimitReached] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const {
    attachments,
    attachmentError,
    setAttachmentError,
    addFiles,
    removeAttachment,
  } = useComposerAttachments();

  useEffect(() => {
    return () => {
      if (blurDelayTimerRef.current !== null) {
        window.clearTimeout(blurDelayTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (focusTrigger > 0) {
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [focusTrigger]);

  const canSubmit = prompt.trim().length > 0 || attachments.length > 0;

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting) return;

    const trimmed = prompt.trim();
    if (!trimmed) {
      setValidationError('Describe your website idea to begin.');
      textareaRef.current?.focus();
      return;
    }
    setValidationError(null);

    // The exact prompt survives the auth boundary and any failed request.
    savePendingPrompt(prompt);

    if (!user || !accessToken) {
      onNavigateToLogin();
      return;
    }

    setIsSubmitting(true);
    try {
      // Real project creation through the existing Totalum launch API: the
      // backend verifies the Supabase session, inserts the owned
      // totalum_projects row and starts the existing generation pipeline.
      const launched = await launchTotalumProject(accessToken, {
        prompt: trimmed,
        tier: 'auto',
        operationId: generationOperationId(user?.id ?? null, trimmed),
      });

      const projectId = launched.projectId?.trim();
      if (!projectId) {
        throw new Error(
          'The backend did not return a project ID. Please try again.'
        );
      }

      clearPendingPrompt();
      clearGenerationOperationId();
      onNavigateToWorkspace(projectId);
    } catch (err) {
      // Keep the composer text and the stored prompt for a safe retry.
      savePendingPrompt(prompt, user.id);

      if (err instanceof TotalumApiClientError && err.status === 401) {
        clearGenerationOperationId();
        setValidationError(
          'Your session expired. Sign in again to create the project.'
        );
        onNavigateToLogin();
        return;
      }

      // A definitive rejection will never produce a run, so a retry should use
      // a fresh operation id. Ambiguous failures keep it for idempotent retry.
      if (
        err instanceof TotalumApiClientError &&
        shouldClearGenerationOperationId({
          status: err.status,
          errorCode: err.errorCode,
        })
      ) {
        clearGenerationOperationId();
      }

      if (
        err instanceof TotalumApiClientError &&
        err.errorCode === 'PROJECT_LIMIT_REACHED'
      ) {
        setValidationError(err.message);
        setLimitReached(true);
        return;
      }

      setLimitReached(false);
      setValidationError(
        err instanceof Error
          ? err.message
          : 'Unable to create your project. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleSelectStarter = (starterText: string) => {
    setValidationError(null);
    onPromptChange(starterText);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const handleTextareaFocus = () => {
    if (blurDelayTimerRef.current !== null) {
      window.clearTimeout(blurDelayTimerRef.current);
      blurDelayTimerRef.current = null;
    }
    setIsBlurCooldown(false);
    setIsFocused(true);
  };

  const handleTextareaBlur = () => {
    setIsFocused(false);
    if (blurDelayTimerRef.current !== null) {
      window.clearTimeout(blurDelayTimerRef.current);
      blurDelayTimerRef.current = null;
    }
    if (prompt.length === 0) {
      setIsBlurCooldown(true);
      blurDelayTimerRef.current = window.setTimeout(() => {
        blurDelayTimerRef.current = null;
        setIsBlurCooldown(false);
      }, BLUR_RESUME_DELAY_MS);
    }
  };

  const showPlaceholderOverlay = !isFocused && prompt.length === 0;
  const isPlaceholderAnimating =
    showPlaceholderOverlay && !isBlurCooldown && isComposerInView;

  return (
    <div ref={containerRef} className="w-full max-w-[740px]">
      <form onSubmit={handleSubmit} noValidate>
        {/* Clean Surface matching Mavly & Workspace Composer */}
        <div
          className={`relative rounded-2xl border bg-[var(--color-surface)] px-4 pt-4 pb-3 transition-colors duration-150 sm:px-6 sm:pt-6 sm:pb-4 ${
            isFocused
              ? 'border-[var(--color-accent)] shadow-[var(--color-shadow-card)]'
              : 'border-[var(--color-border-strong)] shadow-[var(--color-shadow-card)] hover:border-[var(--color-accent)]/45'
          }`}
        >
          <ComposerStatusBars
            attachments={attachments}
            onRemoveAttachment={removeAttachment}
            attachmentError={attachmentError}
            onDismissAttachmentError={() => setAttachmentError(null)}
          />

          <label htmlFor="idea-composer-input" className="sr-only">
            Describe the website you want to build
          </label>
          <div className="relative text-left">
            <TypewriterPlaceholder
              visible={showPlaceholderOverlay}
              isAnimating={isPlaceholderAnimating}
            />
            <FixedComposerTextarea
              ref={textareaRef}
              sizeVariant="hero"
              id="idea-composer-input"
              value={prompt}
              onChange={(e) => {
                onPromptChange(e.target.value);
                if (validationError && e.target.value.trim()) {
                  setValidationError(null);
                  setLimitReached(false);
                }
              }}
              onFocus={handleTextareaFocus}
              onBlur={handleTextareaBlur}
              onKeyDown={handleKeyDown}
              placeholder=""
              className="bg-transparent p-0 text-left text-[16px] leading-[1.6] text-[var(--color-text-primary)] focus:outline-none sm:text-[17px]"
            />
          </div>

          <ComposerBottomToolbar
            onFilesSelected={(files) => {
              addFiles(files);
              setValidationError(null);
              textareaRef.current?.focus();
            }}
            canSubmit={canSubmit}
            submitLabel="Build website"
            isSubmitting={isSubmitting}
          />
        </div>
      </form>

      {/* Quiet Prompt Starters & Clear Control below composer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-[12.5px] text-[var(--color-text-muted)]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-[var(--color-text-secondary)]">Examples:</span>
          {PROMPT_STARTERS.map((starter, idx) => (
            <React.Fragment key={starter.label}>
              {idx > 0 && (
                <span aria-hidden="true" className="text-[var(--color-text-muted)]/60">
                  ·
                </span>
              )}
              <button
                type="button"
                onClick={() => handleSelectStarter(starter.text)}
                className="cursor-pointer rounded px-1 py-0.5 text-[var(--color-text-muted)] transition-colors duration-150 hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] whitespace-nowrap"
              >
                {starter.label}
              </button>
            </React.Fragment>
          ))}
        </div>

        {prompt.trim().length > 0 && (
          <button
            type="button"
            onClick={() => {
              onPromptChange('');
              setValidationError(null);
              textareaRef.current?.focus();
            }}
            className="cursor-pointer rounded px-1.5 py-0.5 font-medium text-[var(--color-text-muted)] transition-colors duration-150 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] whitespace-nowrap"
          >
            Clear
          </button>
        )}
      </div>

      {/* Inline Validation Feedback */}
      <AnimatePresence>
        {validationError && (
          <motion.p
            initial={{ opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -3 }}
            transition={{ duration: 0.16, ease: easeMinimal }}
            role="alert"
            className="px-1 pt-2.5 text-left text-[13px] font-medium text-[var(--color-accent)]"
          >
            {validationError}
            {limitReached && onNavigateToPricing && (
              <button
                type="button"
                onClick={onNavigateToPricing}
                className="ml-2 cursor-pointer font-semibold underline underline-offset-2 transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                View plans
              </button>
            )}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
};
