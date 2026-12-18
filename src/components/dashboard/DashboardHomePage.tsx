import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useInView,
  useReducedMotion,
} from 'motion/react';
import { ArrowRight, Info, X } from 'lucide-react';
import {
  ComposerBottomToolbar,
  ComposerStatusBars,
  FixedComposerTextarea,
  useComposerAttachments,
} from '../ComposerControls';
import { HomeBannerBackground } from '../Hero';
import {
  BLUR_RESUME_DELAY_MS,
  TypewriterPlaceholder,
} from '../IdeaComposer';
import { useAuth } from '../../context/AuthContext';
import {
  claimPendingPrompt,
  clearPendingPrompt,
  savePendingPrompt,
} from '../../lib/pendingPrompt';
import {
  clearGenerationOperationId,
  generationOperationId,
  shouldClearGenerationOperationId,
} from '../../lib/generationOperation';
import {
  launchTotalumProject,
  TotalumApiClientError,
  type AgentTier,
} from '../../services/totalumApi';
import { getAllTemplates } from '../../../templates/registry';
import type { LazyTemplateEntry } from '../../../templates/types';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

interface DashboardHomePageProps {
  onProjectLaunched?: (projectId: string) => void;
  onNavigateLogin?: () => void;
  onNavigateToTemplates?: () => void;
  onNavigateToPricing?: () => void;
  onSelectTemplate?: (templateId: string) => void;
}

export const DashboardHomePage: React.FC<DashboardHomePageProps> = ({
  onProjectLaunched,
  onNavigateLogin,
  onNavigateToTemplates,
  onNavigateToPricing,
  onSelectTemplate,
}) => {
  const { accessToken, user } = useAuth();
  const shouldReduceMotion = useReducedMotion();
  const heroComposerRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const blurDelayTimerRef = useRef<number | null>(null);
  const isComposerInView = useInView(heroComposerRef, { amount: 0.15 });
  const [prompt, setPrompt] = useState('');
  // A pending prompt from the landing page is claimed once, then kept in
  // storage so refreshes, remounts and new tabs all restore the same text.
  const restoredPendingPromptRef = useRef(false);
  const draftDirtyRef = useRef(false);

  const [isFocused, setIsFocused] = useState(false);
  const [isBlurCooldown, setIsBlurCooldown] = useState(false);
  const [selectedTier, setSelectedTier] = useState<AgentTier>('auto');
  const [isLaunching, setIsLaunching] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] =
    useState<string | null>(null);
  const [submissionNotice, setSubmissionNotice] = useState<{
    message: string;
    isError?: boolean;
    needsAuth?: boolean;
    projectLimitReached?: boolean;
    attachmentNames?: string[];
  } | null>(null);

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

  // Restore the prompt that was entered on the landing page before sign-in.
  // It is not submitted automatically; the user reviews and sends it.
  useEffect(() => {
    if (restoredPendingPromptRef.current || !user?.id) return;
    restoredPendingPromptRef.current = true;
    const pending = claimPendingPrompt(user.id);
    if (pending) {
      setPrompt((current) => current || pending);
    }
  }, [user?.id]);

  // Keep editable text across refreshes until it is submitted or cleared.
  useEffect(() => {
    if (!user?.id || !draftDirtyRef.current) return;
    const timer = window.setTimeout(() => {
      if (prompt.trim()) {
        savePendingPrompt(prompt, user.id);
      } else {
        clearPendingPrompt();
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [prompt, user?.id]);

  const homeTemplates = useMemo(() => {
    return getAllTemplates().slice(0, 4);
  }, []);

  const selectedTemplate =
    homeTemplates.find((t) => t.id === selectedTemplateId) ?? null;

  const canSubmit =
    prompt.trim().length > 0 ||
    selectedTemplate !== null ||
    attachments.length > 0;

  const handleToggleTemplate = (id: string) => {
    setSelectedTemplateId((prev) => (prev === id ? null : id));
    setSubmissionNotice(null);
  };

  const handleBuildSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isLaunching) return;

    if (!canSubmit) {
      setSubmissionNotice({
        message:
          'Enter a brief description, attach a reference file, or pick a template below.',
      });
      textareaRef.current?.focus();
      return;
    }

    const attachmentNames = attachments.map((a) => a.name);

    if (!accessToken) {
      setSubmissionNotice({
        message:
          'Sign in with Google or GitHub to launch a live project on your account, or open the V1 sample workspace.',
        needsAuth: true,
        attachmentNames,
      });
      return;
    }

    const promptSegments: string[] = [];
    if (prompt.trim()) {
      promptSegments.push(prompt.trim());
    }
    if (selectedTemplate) {
      promptSegments.push(
        `Visual & structural inspiration template: ${selectedTemplate.name} (${selectedTemplate.category}).`
      );
    }
    if (attachmentNames.length > 0) {
      promptSegments.push(
        `User reference attachments noted: ${attachmentNames.join(', ')}.`
      );
    }

    const combinedPrompt = promptSegments.join('\n\n');

    setIsLaunching(true);
    setSubmissionNotice({
      message: 'Creating your project…',
    });

    try {
      const launched = await launchTotalumProject(accessToken, {
        prompt: combinedPrompt,
        tier: selectedTier,
        operationId: generationOperationId(user?.id ?? null, combinedPrompt),
      });

      // The prompt is now a real project, so the local draft is no longer
      // needed. A failed launch keeps it for recovery.
      clearPendingPrompt();
      clearGenerationOperationId();

      if (onProjectLaunched) {
        onProjectLaunched(launched.projectId);
      }
    } catch (err) {
      let msg =
        err instanceof Error ? err.message : 'Unable to launch project.';
      if (
        err instanceof TotalumApiClientError &&
        shouldClearGenerationOperationId({
          status: err.status,
          errorCode: err.errorCode,
        })
      ) {
        clearGenerationOperationId();
      }
      if (err instanceof TotalumApiClientError && err.retryAfterSeconds) {
        msg = `${msg} Please retry in ${err.retryAfterSeconds}s.`;
      }
      setSubmissionNotice({
        message: msg,
        isError: true,
        needsAuth:
          err instanceof TotalumApiClientError &&
          (err.status === 401 || err.status === 403),
        projectLimitReached:
          err instanceof TotalumApiClientError &&
          err.errorCode === 'PROJECT_LIMIT_REACHED',
      });
    } finally {
      setIsLaunching(false);
    }
  };

  const handleTextareaKeyDown = (
    e: React.KeyboardEvent<HTMLTextAreaElement>
  ) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleBuildSubmit();
    }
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
    <div className="relative flex-1 w-full bg-[var(--color-background)]">
      {/* Full-bleed continuous HomeBanner background across Dashboard Home main area */}
      <div
        aria-hidden="true"
        className="pointer-events-none sticky top-[64px] z-0 h-[calc(100dvh-64px)] w-full overflow-hidden"
      >
        <HomeBannerBackground />
      </div>

      <div className="relative z-10 -mt-[calc(100dvh-64px)] mx-auto w-full max-w-[1120px] px-4 pb-14 pt-8 sm:px-8 sm:pb-16 sm:pt-16">
        {/* A. Home Hero Content directly over full-bleed background (no outer card) */}
        <motion.section
          aria-labelledby="dashboard-home-heading"
          initial={shouldReduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.4, ease: easeMinimal }}
        >
          <div className="mx-auto max-w-[740px]">
            <div className="text-center">
              <h1
                id="dashboard-home-heading"
                className="text-[clamp(1.68rem,3.4vw,2.5rem)] font-semibold leading-[1.12] tracking-[-0.03em] text-[var(--color-text-primary)]"
              >
                Build Interactive Websites.
              </h1>
              <p className="mt-2.5 text-[15.5px] leading-[1.6] text-[var(--color-text-secondary)] sm:text-[16.5px]">
                Turn your ideas into websites with Mavly.
              </p>
            </div>

            {/* B. Main Website Prompt Composer */}
            <form
              ref={heroComposerRef}
              onSubmit={handleBuildSubmit}
              className="mt-7 rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-surface)] p-4 shadow-[var(--color-shadow-card)] transition-colors duration-150 focus-within:border-[var(--color-accent)] sm:p-5"
            >
              {selectedTemplate && (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--color-text-muted)]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--color-accent)]">
                    <span>Template: {selectedTemplate.name}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedTemplateId(null)}
                      aria-label={`Clear ${selectedTemplate.name} template selection`}
                      className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                </div>
              )}

              <ComposerStatusBars
                attachments={attachments}
                onRemoveAttachment={removeAttachment}
                attachmentError={attachmentError}
                onDismissAttachmentError={() => setAttachmentError(null)}
              />

              <label htmlFor="dashboard-prompt-input" className="sr-only">
                Describe the website you want to build
              </label>
              <div className="relative text-left">
                <TypewriterPlaceholder
                  visible={showPlaceholderOverlay}
                  isAnimating={isPlaceholderAnimating}
                  textClassName="text-[15px] leading-[1.6]"
                />
                <FixedComposerTextarea
                  ref={textareaRef}
                  sizeVariant="dashboard"
                  id="dashboard-prompt-input"
                  value={prompt}
                  onChange={(e) => {
                    draftDirtyRef.current = true;
                    setPrompt(e.target.value);
                    if (submissionNotice) setSubmissionNotice(null);
                  }}
                  onFocus={handleTextareaFocus}
                  onBlur={handleTextareaBlur}
                  onKeyDown={handleTextareaKeyDown}
                  placeholder=""
                  className="bg-transparent p-0 text-left text-[15px] leading-[1.6] text-[var(--color-text-primary)] focus:outline-none"
                />
              </div>

              <ComposerBottomToolbar
                onFilesSelected={(files) => {
                  addFiles(files);
                  setSubmissionNotice(null);
                  textareaRef.current?.focus();
                }}
                canSubmit={canSubmit}
                submitLabel="Build website"
                isSubmitting={isLaunching}
              />
            </form>

            {/* Launch Status / Auth / Error Notice */}
            <AnimatePresence>
              {submissionNotice && (
                <motion.div
                  role={submissionNotice.isError ? 'alert' : 'status'}
                  initial={shouldReduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                  transition={{ duration: 0.2, ease: easeMinimal }}
                  className={`mt-3 flex flex-col gap-2.5 rounded-xl border px-4 py-3 text-[13px] leading-[1.5] ${
                    submissionNotice.isError
                      ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                      : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <Info
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          submissionNotice.isError
                            ? 'text-[var(--color-danger)]'
                            : 'text-[var(--color-accent)]'
                        }`}
                        strokeWidth={1.85}
                      />
                      <div>
                        <p>{submissionNotice.message}</p>
                        {submissionNotice.attachmentNames &&
                          submissionNotice.attachmentNames.length > 0 && (
                            <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">
                              Attachments:{' '}
                              {submissionNotice.attachmentNames.join(', ')}
                            </p>
                          )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSubmissionNotice(null)}
                      aria-label="Dismiss message"
                      className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {submissionNotice.needsAuth && onNavigateLogin && (
                    <div className="flex flex-wrap items-center justify-end gap-4 border-t border-[var(--color-divider)] pt-2">
                      <button
                        type="button"
                        onClick={onNavigateLogin}
                        className="inline-flex cursor-pointer items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-accent)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                      >
                        <span>Sign in to launch</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {submissionNotice.projectLimitReached && onNavigateToPricing && (
                    <div className="flex flex-wrap items-center justify-end gap-4 border-t border-[var(--color-divider)] pt-2">
                      <button
                        type="button"
                        onClick={onNavigateToPricing}
                        className="inline-flex cursor-pointer items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-accent)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                      >
                        <span>View plans</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.section>

        {/* C. Template Selection Gallery */}
        <section aria-labelledby="dashboard-templates-heading" className="mt-12 sm:mt-14">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2
                id="dashboard-templates-heading"
                className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)] sm:text-[21px]"
              >
                Pick a template to start from
              </h2>
              <p className="mt-1 text-[14px] text-[var(--color-text-muted)]">
                Choose a starting point for your next website.
              </p>
            </div>

            <div className="flex items-center gap-3">
              {selectedTemplate && (
                <button
                  type="button"
                  onClick={() => setSelectedTemplateId(null)}
                  className="cursor-pointer text-[13px] font-medium text-[var(--color-accent)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  Clear selection
                </button>
              )}
              {onNavigateToTemplates && (
                <button
                  type="button"
                  onClick={onNavigateToTemplates}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[13.5px] font-medium text-[var(--color-accent)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <span>All Templates</span>
                  <ArrowRight className="h-4 w-4" strokeWidth={1.85} />
                </button>
              )}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {homeTemplates.map((template: LazyTemplateEntry, index: number) => {
              const isSelected = selectedTemplateId === template.id;

              return (
                <motion.article
                  key={template.id}
                  tabIndex={0}
                  role="button"
                  aria-pressed={isSelected}
                  aria-label={`Preview ${template.name} template`}
                  onClick={() => {
                    if (onSelectTemplate) {
                      onSelectTemplate(template.id);
                    } else {
                      handleToggleTemplate(template.id);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (onSelectTemplate) {
                        onSelectTemplate(template.id);
                      } else {
                        handleToggleTemplate(template.id);
                      }
                    }
                  }}
                  initial={shouldReduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{
                    duration: 0.35,
                    delay: 0.04 + index * 0.04,
                    ease: easeMinimal,
                  }}
                  className={`group flex w-full cursor-pointer flex-col justify-between overflow-hidden rounded-xl border bg-[var(--color-surface)] text-left transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                    isSelected
                      ? 'border-[var(--color-accent)] shadow-[0_0_20px_rgba(87,106,90,0.14)]'
                      : 'border-[var(--color-border)] hover:border-[var(--color-accent)]/55 hover:shadow-[var(--color-shadow-card)]'
                  }`}
                >
                  <div>
                    {/* Unique Template Poster Thumbnail */}
                    <div className="relative aspect-[16/10.5] w-full overflow-hidden border-b border-[var(--color-divider)] bg-[var(--color-background)]">
                      <img
                        src={template.previewPoster}
                        alt={`${template.name} preview poster`}
                        className="h-full w-full object-cover transition-opacity duration-200 md:group-hover:opacity-90"
                        loading="lazy"
                      />
                      <span className="absolute left-2.5 top-2.5 rounded-full border border-[var(--color-border)] bg-[var(--color-surface-elevated)]/95 px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-text-primary)] shadow-sm">
                        {template.category}
                      </span>
                    </div>

                    {/* Card Metadata */}
                    <div className="p-4">
                      <div className="flex items-baseline justify-between gap-1.5">
                        <h3 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]">
                          {template.name}
                        </h3>
                        <span className="shrink-0 text-[11px] font-medium text-[var(--color-text-muted)]">
                          {template.styleLabel}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[12.5px] leading-[1.5] text-[var(--color-text-secondary)]">
                        {template.shortDescription}
                      </p>
                    </div>
                  </div>

                  {/* Card Metadata Footer */}
                  <div className="flex items-center justify-between border-t border-[var(--color-divider)] px-4 py-3 text-[12px]">
                    <span className="text-[11.5px] font-medium text-[var(--color-text-muted)]">
                      {template.pagesList.length} pages · 3D
                    </span>

                    <span className="inline-flex items-center gap-1 font-medium text-[var(--color-accent)] transition-colors group-hover:text-[var(--color-text-primary)]">
                      <span>Preview</span>
                      <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.85} />
                    </span>
                  </div>
                </motion.article>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
