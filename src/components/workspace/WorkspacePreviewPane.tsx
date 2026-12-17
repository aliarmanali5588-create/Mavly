import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { IllustrativeWebsitePreview } from './IllustrativeWebsitePreview';
import {
  type ColorPalettePreset,
  type FontPreset,
  type PreviewDevice,
  type PreviewPageId,
  type ThemePreset,
  type WorkspaceSiteSettings,
} from './workspaceData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

export type LivePreviewWorkerState =
  | 'idle'
  | 'loading'
  | 'updating'
  | 'ready'
  | 'error';

interface WorkspacePreviewPaneProps {
  activePage: PreviewPageId;
  onSelectPage: (page: PreviewPageId) => void;
  device: PreviewDevice;
  theme: ThemePreset;
  palette: ColorPalettePreset;
  font: FontPreset;
  siteSettings: WorkspaceSiteSettings;
  refreshCount: number;
  isLiveProject?: boolean;
  livePreviewUrl?: string | null;
  livePreviewState?: LivePreviewWorkerState;
  livePreviewError?: string | null;
  projectLabel?: string;
  onRetryLivePreview?: () => void;
}

export const WorkspacePreviewPane: React.FC<WorkspacePreviewPaneProps> = ({
  activePage,
  onSelectPage,
  device,
  theme,
  palette,
  font,
  siteSettings,
  refreshCount,
  isLiveProject = false,
  livePreviewUrl = null,
  livePreviewState = 'idle',
  livePreviewError = null,
  projectLabel = 'Live Preview',
  onRetryLivePreview,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const isSignedDesignPreview =
    Boolean(livePreviewUrl) &&
    livePreviewUrl!.startsWith('/api/totalum/design-preview');

  const getContainerMaxWidth = (): string | number => {
    if (device === 'desktop') return '100%';
    if (device === 'tablet') return 768;
    return 390;
  };

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-y-contain ${
        device === 'desktop' ? 'bg-[#FFFFFF]' : 'bg-[var(--color-background)]'
      }`}
    >
      <motion.div
        animate={
          shouldReduceMotion
            ? undefined
            : {
                maxWidth: getContainerMaxWidth(),
              }
        }
        transition={
          shouldReduceMotion
            ? { duration: 0 }
            : { duration: 0.26, ease: easeMinimal }
        }
        className={`mx-auto flex w-full min-w-0 min-h-full flex-1 flex-col bg-[#FFFFFF] ${
          device === 'desktop'
            ? ''
            : 'border-x border-[var(--color-border)] shadow-sm'
        }`}
      >
        {isLiveProject ? (
          livePreviewUrl &&
          (livePreviewState === 'ready' || isSignedDesignPreview) ? (
            <iframe
              key={`${livePreviewUrl}-${refreshCount}`}
              src={livePreviewUrl}
              title={`${projectLabel} live preview`}
              // The same-origin design preview proxy must not get
              // allow-same-origin, or generated site scripts could access the
              // Mavly workspace origin. Direct Totalum origins stay isolated
              // by their cross-origin URL.
              sandbox={
                livePreviewUrl.startsWith('/api/totalum/design-preview')
                  ? 'allow-scripts allow-forms allow-popups allow-modals'
                  : 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals'
              }
              referrerPolicy="no-referrer"
              className="h-full min-h-[600px] w-full flex-1 border-0 bg-[#FFFFFF]"
            />
          ) : (
            <div className="flex min-h-[420px] flex-1 flex-col items-center justify-center bg-[var(--color-background)] px-6 py-12 text-center">
              {livePreviewState === 'error' ? (
                <>
                  <p className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                    Preview could not load
                  </p>
                  <p className="mt-1.5 max-w-[42ch] text-[13px] leading-[1.55] text-[var(--color-text-muted)]">
                    {livePreviewError ??
                      'The preview worker did not respond in time. Try reloading the preview.'}
                  </p>
                </>
              ) : (
                <>
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--color-accent)]" />
                  <p className="mt-3 text-[15px] font-semibold text-[var(--color-text-primary)]">
                    {livePreviewState === 'updating'
                      ? 'Updating preview worker...'
                      : livePreviewUrl
                        ? 'Connecting to live preview...'
                        : 'Building your application...'}
                  </p>
                  <p className="mt-1.5 max-w-[44ch] text-[13px] leading-[1.55] text-[var(--color-text-muted)]">
                    {livePreviewState === 'updating'
                      ? 'Totalum is restarting your preview worker after the latest build. This usually completes within a few seconds.'
                      : 'Your live preview frame will appear here automatically once the build worker is ready.'}
                  </p>
                </>
              )}

              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                {onRetryLivePreview && (
                  <button
                    type="button"
                    onClick={onRetryLivePreview}
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-accent)]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Refresh preview</span>
                  </button>
                )}
                {livePreviewUrl && (
                  <a
                    href={livePreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12.5px] font-medium text-[var(--color-accent)] hover:border-[var(--color-accent)]"
                  >
                    <span>Open direct URL</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>
          )
        ) : (
          <IllustrativeWebsitePreview
            activePage={activePage}
            onNavigatePage={onSelectPage}
            theme={theme}
            palette={palette}
            font={font}
            siteSettings={siteSettings}
            isMobileDevice={device === 'mobile'}
            refreshVersion={refreshCount}
          />
        )}
      </motion.div>
    </div>
  );
};
