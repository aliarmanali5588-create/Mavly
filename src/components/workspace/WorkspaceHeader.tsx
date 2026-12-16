import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  LayoutGrid,
  Loader2,
  Monitor,
  Moon,
  MoreHorizontal,
  Palette,
  RotateCw,
  Share2,
  Smartphone,
  Sparkles,
  Sun,
  Tablet,
  X,
} from 'lucide-react';
import mainLogoUrl from '../../../Mainlogo.png';
import { useTheme } from '../../context/ThemeContext';
import { MavlyButton } from '../MavlyButton';
import {
  MavlyCreditCard,
  MavlyCreditEmblem,
} from '../credits/MavlyCreditWidget';
import { useCreditBalance } from '../../hooks/useCreditBalance';
import { useEntitlements } from '../../hooks/useEntitlements';
import { formatCredits } from '../../services/creditsApi';
import {
  ILLUSTRATIVE_PREVIEW_URL,
  PREVIEW_PAGES,
  type PreviewDevice,
  type PreviewPageId,
  type WorkspaceMode,
} from './workspaceData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;
const easeSegmented = [0.4, 0, 0.2, 1] as const;

type PublishUiState =
  | 'not_published'
  | 'building'
  | 'deploying'
  | 'domain_pending'
  | 'published'
  | 'failed';

function resolvePublishUiState(
  deployState: WorkspaceDeployState | undefined,
  productionUrl: string | null
): PublishUiState {
  const status = (deployState?.status || 'not_deployed').trim().toLowerCase();
  if (
    status === 'failed' ||
    status === 'error' ||
    status === 'cancelled' ||
    status === 'canceled' ||
    status === 'reconciliation_required'
  ) {
    return 'failed';
  }
  if (status === 'published' || status === 'deployment_ready') {
    return productionUrl ? 'published' : 'domain_pending';
  }
  if (status === 'building' || status === 'build') return 'building';
  if (
    deployState?.isDeploying ||
    status === 'queued' ||
    status === 'preparing_files' ||
    status === 'creating_vercel_project' ||
    status === 'uploading_files' ||
    status === 'creating_deployment' ||
    status === 'domain_verifying' ||
    status === 'deploying' ||
    status === 'running' ||
    status === 'upload' ||
    status === 'migration' ||
    status === 'probe' ||
    status === 'fixing'
  ) {
    return 'deploying';
  }
  return 'not_published';
}

export interface WorkspaceDeployState {
  status: string;
  step: string | null;
  isDeploying: boolean;
  needsDestructiveConfirm: boolean;
  errorMessage: string | null;
  deploymentUrl?: string | null;
  productionUrl?: string | null;
  canRollback?: boolean;
  lastSuccessfulDeploymentId?: string | null;
}

export interface WorkspaceHeaderProps {
  mode: WorkspaceMode;
  onChangeMode: (next: WorkspaceMode) => void;
  onOpenDomains?: () => void;
  projectTitle: string;
  onNavigateExternal: (path: string) => void;
  onResetWorkspace?: () => void;

  // Unified Preview Controls
  onOpenStylePanel: () => void;
  isStyleOpen: boolean;
  onRefreshPreview: () => void;
  refreshCount: number;
  activePage: PreviewPageId;
  onSelectPage: (page: PreviewPageId) => void;
  standalonePreviewHref: string;
  onPersistSnapshot?: () => void;
  device: PreviewDevice;
  onSelectDevice: (device: PreviewDevice) => void;

  // Live Totalum Project Controls (Optional — defaults preserve V1 behavior)
  isLiveProject?: boolean;
  livePreviewUrl?: string | null;
  productionUrl?: string | null;
  deployState?: WorkspaceDeployState;
  onTriggerDeploy?: (confirmDestructive?: boolean) => void;
  onRefreshDeployStatus?: () => void;
  onRollbackDeploy?: () => void;
}

export const WorkspaceHeader: React.FC<WorkspaceHeaderProps> = ({
  mode,
  onChangeMode,
  onOpenDomains,
  projectTitle,
  onNavigateExternal,
  onOpenStylePanel,
  isStyleOpen,
  onRefreshPreview,
  activePage,
  onSelectPage,
  standalonePreviewHref,
  onPersistSnapshot,
  device,
  onSelectDevice,
  isLiveProject = false,
  livePreviewUrl = null,
  productionUrl = null,
  deployState,
  onTriggerDeploy,
  onRefreshDeployStatus,
  onRollbackDeploy,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const { theme, toggleTheme } = useTheme();
  const { summary: creditSummary, error: creditError } =
    useCreditBalance();
  const { entitlements } = useEntitlements();
  const creditsLive = Boolean(creditSummary);
  const creditRemaining = creditSummary
    ? Number(creditSummary.totalAvailableCredits)
    : 0;
  const creditTotal = creditSummary
    ? Number(creditSummary.periodAllocatedCredits)
    : 0;
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [pageDropdownOpen, setPageDropdownOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);
  const [copiedProductionUrl, setCopiedProductionUrl] = useState(false);
  const [isReloading, setIsReloading] = useState(false);

  const creditsRef = useRef<HTMLDivElement>(null);
  const shareRef = useRef<HTMLDivElement>(null);
  const publishRef = useRef<HTMLDivElement>(null);
  const pageDropdownDesktopRef = useRef<HTMLDivElement>(null);
  const pageDropdownMobileRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const productionCopyTimerRef = useRef<number | null>(null);
  const reloadTimerRef = useRef<number | null>(null);

  // Never show a Totalum runtime URL as the customer production URL.
  const safeProductionUrl =
    productionUrl && !/totalum-project\.com/i.test(productionUrl)
      ? productionUrl
      : null;
  const publishUiState = resolvePublishUiState(deployState, safeProductionUrl);
  const publishBusy =
    publishUiState === 'building' || publishUiState === 'deploying';
  const shownProductionUrl =
    publishUiState === 'published' ? safeProductionUrl : null;
  const publishStatusLabel =
    publishUiState === 'not_published'
      ? 'Not Deployed'
      : publishUiState === 'building'
        ? 'Building'
        : publishUiState === 'deploying'
          ? 'Deploying to Vercel'
          : publishUiState === 'domain_pending'
            ? 'Deployment Ready'
            : publishUiState === 'published'
              ? 'Published'
              : 'Deployment Failed';

  const activePageLabel =
    PREVIEW_PAGES.find((p) => p.id === activePage)?.label ?? 'Home';

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCreditsOpen(false);
        setShareOpen(false);
        setPublishOpen(false);
        setPageDropdownOpen(false);
        setMoreOpen(false);
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (creditsRef.current && !creditsRef.current.contains(target)) {
        setCreditsOpen(false);
      }
      if (shareRef.current && !shareRef.current.contains(target)) {
        setShareOpen(false);
      }
      if (publishRef.current && !publishRef.current.contains(target)) {
        setPublishOpen(false);
      }
      if (
        (!pageDropdownDesktopRef.current ||
          !pageDropdownDesktopRef.current.contains(target)) &&
        (!pageDropdownMobileRef.current ||
          !pageDropdownMobileRef.current.contains(target))
      ) {
        setPageDropdownOpen(false);
      }
      if (moreRef.current && !moreRef.current.contains(target)) {
        setMoreOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleMouseDown);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current);
      }
      if (productionCopyTimerRef.current !== null) {
        window.clearTimeout(productionCopyTimerRef.current);
      }
    };
  }, []);

  const effectiveShareUrl = isLiveProject
    ? safeProductionUrl || livePreviewUrl || ILLUSTRATIVE_PREVIEW_URL
    : ILLUSTRATIVE_PREVIEW_URL;

  const effectiveExternalHref =
    isLiveProject && (livePreviewUrl || safeProductionUrl)
      ? (livePreviewUrl || safeProductionUrl)!
      : standalonePreviewHref;

  const handleCopyPreviewLink = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(effectiveShareUrl);
      }
    } catch {
      // Clipboard fallback
    }
    setCopiedShareUrl(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedShareUrl(false);
      copyTimerRef.current = null;
    }, 2200);
  };

  const handleCopyProductionUrl = async () => {
    if (!shownProductionUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shownProductionUrl);
      }
    } catch {
      // Clipboard fallback
    }
    setCopiedProductionUrl(true);
    if (productionCopyTimerRef.current !== null) {
      window.clearTimeout(productionCopyTimerRef.current);
    }
    productionCopyTimerRef.current = window.setTimeout(() => {
      setCopiedProductionUrl(false);
      productionCopyTimerRef.current = null;
    }, 2200);
  };

  const handleReloadClick = () => {
    if (isReloading) return;
    setIsReloading(true);
    onRefreshPreview();
    if (reloadTimerRef.current !== null) {
      window.clearTimeout(reloadTimerRef.current);
    }
    reloadTimerRef.current = window.setTimeout(() => {
      setIsReloading(false);
      reloadTimerRef.current = null;
    }, 450);
  };

  const handleCycleDevice = () => {
    if (device === 'desktop') {
      onSelectDevice('tablet');
    } else if (device === 'tablet') {
      onSelectDevice('mobile');
    } else {
      onSelectDevice('desktop');
    }
  };

  const getDeviceTooltip = (current: PreviewDevice): string => {
    if (current === 'desktop') return 'Switch to Tablet';
    if (current === 'tablet') return 'Switch to Mobile';
    return 'Switch to Desktop';
  };

  const handlePageDropdownKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!pageDropdownOpen) return;
    const currentIdx = PREVIEW_PAGES.findIndex((p) => p.id === activePage);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = PREVIEW_PAGES[(currentIdx + 1) % PREVIEW_PAGES.length];
      onSelectPage(next.id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev =
        PREVIEW_PAGES[
          (currentIdx - 1 + PREVIEW_PAGES.length) % PREVIEW_PAGES.length
        ];
      onSelectPage(prev.id);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onSelectPage(PREVIEW_PAGES[0].id);
    } else if (e.key === 'End') {
      e.preventDefault();
      onSelectPage(PREVIEW_PAGES[PREVIEW_PAGES.length - 1].id);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setPageDropdownOpen(false);
    }
  };

  const themeToggleLabel =
    theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';

  const closeAllMenus = () => {
    setCreditsOpen(false);
    setShareOpen(false);
    setPublishOpen(false);
    setPageDropdownOpen(false);
    setMoreOpen(false);
  };

  const renderModeSwitcher = (layoutSuffix: 'desktop' | 'mobile', compact: boolean) => (
    <div
      role="tablist"
      aria-label="Workspace mode"
      className="relative inline-flex shrink-0 items-center rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-0.5 sm:p-1"
    >
      {(
        [
          { id: 'preview', label: 'Preview', icon: Eye },
          { id: 'dashboard', label: 'Dashboard', icon: LayoutGrid },
        ] as const
      ).map((tab) => {
        const Icon = tab.icon;
        const isActive = mode === tab.id;

        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onChangeMode(tab.id)}
            className={`relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg font-medium transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
              compact
                ? 'px-2 text-[12px] sm:px-2.5 sm:text-[12.5px]'
                : 'px-2.5 text-[12.5px] sm:px-3 sm:text-[13px]'
            } ${
              isActive
                ? 'text-[var(--color-text-primary)]'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            {isActive && (
              <motion.span
                layoutId={`workspace-header-mode-indicator-${layoutSuffix}`}
                transition={
                  shouldReduceMotion
                    ? { duration: 0 }
                    : { duration: 0.28, ease: easeSegmented }
                }
                aria-hidden="true"
                className="absolute inset-0 z-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)]"
              />
            )}
            <Icon
              className={`relative z-10 h-3.5 w-3.5 transition-colors duration-200 ${
                compact ? 'hidden min-[400px]:inline-block' : ''
              } ${
                isActive ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'
              }`}
              strokeWidth={1.85}
            />
            <span className="relative z-10 whitespace-nowrap">{tab.label}</span>
          </button>
        );
      })}
    </div>
  );

  const renderPreviewToolbar = (
    dropdownRef: React.RefObject<HTMLDivElement | null>,
    dropdownAlignClass: string
  ) => (
    <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
      {/* 1. Style Button */}
      <button
        type="button"
        onClick={onOpenStylePanel}
        aria-pressed={isStyleOpen}
        title="Style & Theme Editor"
        aria-label="Open Style editor"
        className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-[12.5px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] sm:px-2.5 ${
          isStyleOpen
            ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint)] text-[var(--color-text-primary)]'
            : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)]'
        }`}
      >
        <Palette
          className={`h-3.5 w-3.5 ${
            isStyleOpen ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'
          }`}
          strokeWidth={1.85}
        />
        <span className="hidden sm:inline">Style</span>
      </button>

      {/* 2. Reload Button with subtle spin feedback */}
      <button
        type="button"
        disabled={isReloading}
        onClick={handleReloadClick}
        title="Reload preview"
        aria-label="Reload preview"
        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] transition-colors duration-150 hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-60"
      >
        <RotateCw
          className={`h-3.5 w-3.5 ${
            isReloading ? 'animate-spin text-[var(--color-accent)]' : ''
          }`}
          strokeWidth={1.85}
        />
      </button>

      {/* 3. Website Page Selector Dropdown */}
      <div
        ref={dropdownRef}
        onKeyDown={handlePageDropdownKeyDown}
        className="relative"
      >
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={pageDropdownOpen}
          aria-label={`Select website page, current page ${activePageLabel}`}
          title={`Page: ${activePageLabel}`}
          onClick={() => {
            const next = !pageDropdownOpen;
            closeAllMenus();
            setPageDropdownOpen(next);
          }}
          className={`inline-flex h-8 min-w-[72px] max-w-[116px] cursor-pointer items-center justify-between gap-1 rounded-lg border bg-[var(--color-surface)] px-2 text-[12px] font-medium text-[var(--color-text-primary)] transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] sm:min-w-[96px] sm:max-w-[124px] sm:gap-1.5 sm:px-2.5 sm:text-[12.5px] ${
            pageDropdownOpen
              ? 'border-[var(--color-accent)] bg-[var(--color-surface-subtle)]'
              : 'border-[var(--color-border)] hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-subtle)]'
          }`}
        >
          <span className="truncate">{activePageLabel}</span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)] transition-transform duration-150 ${
              pageDropdownOpen ? 'rotate-180' : ''
            }`}
            strokeWidth={1.85}
          />
        </button>

        <AnimatePresence>
          {pageDropdownOpen && (
            <motion.div
              role="listbox"
              aria-label="Website pages"
              initial={shouldReduceMotion ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={shouldReduceMotion ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: 0.14, ease: easeSegmented }}
              className={`absolute top-full z-40 mt-1.5 w-[164px] max-w-[calc(100vw-24px)] max-h-[70dvh] overflow-y-auto rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] p-1 shadow-[var(--color-shadow-popover)] ${dropdownAlignClass}`}
            >
              <p className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--color-text-muted)]">
                WEBSITE PAGES
              </p>
              {PREVIEW_PAGES.map((page) => {
                const selected = page.id === activePage;
                return (
                  <button
                    key={page.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onSelectPage(page.id);
                      setPageDropdownOpen(false);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-[12.5px] font-medium transition-colors duration-150 focus:outline-none focus-visible:bg-[var(--color-accent-tint)] ${
                      selected
                        ? 'bg-[var(--color-accent-tint-soft)] text-[var(--color-text-primary)]'
                        : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    <span>{page.label}</span>
                    {selected && (
                      <Check
                        className="h-3.5 w-3.5 text-[var(--color-accent)]"
                        strokeWidth={2.2}
                      />
                    )}
                  </button>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 4. Open in New Tab Button */}
      <a
        href={effectiveExternalHref}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Open preview in new tab"
        title="Open preview in new tab"
        onMouseDown={onPersistSnapshot}
        onClick={onPersistSnapshot}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.85} />
      </a>

      {/* 5. Single Responsive Device Switch (Cycles Desktop -> Tablet -> Mobile -> Desktop) */}
      <button
        type="button"
        onClick={handleCycleDevice}
        title={getDeviceTooltip(device)}
        aria-label={`Current preview device: ${device}. ${getDeviceTooltip(device)}`}
        className="relative flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={device}
            initial={shouldReduceMotion ? false : { opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={shouldReduceMotion ? undefined : { opacity: 0, scale: 0.85 }}
            transition={{ duration: 0.14, ease: easeMinimal }}
            className="inline-flex items-center justify-center text-[var(--color-accent)]"
          >
            {device === 'desktop' && (
              <Monitor className="h-3.5 w-3.5" strokeWidth={1.85} />
            )}
            {device === 'tablet' && (
              <Tablet className="h-3.5 w-3.5" strokeWidth={1.85} />
            )}
            {device === 'mobile' && (
              <Smartphone className="h-3.5 w-3.5" strokeWidth={1.85} />
            )}
          </motion.span>
        </AnimatePresence>
      </button>
    </div>
  );

  return (
    <header className="relative z-30 w-full shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface)]">
      {/* PRIMARY HEADER ROW */}
      <div className="relative flex h-[56px] w-full items-center justify-between gap-2 px-3 sm:h-[60px] sm:px-5">
        {/* LEFT AREA: Mavly Wordmark + Project Title */}
        <div className="flex min-w-0 shrink-0 items-center gap-2 sm:gap-2.5">
          <a
            href="/dashboard"
            onClick={(e) => {
              e.preventDefault();
              onNavigateExternal('/dashboard');
            }}
            aria-label="Mavly Dashboard"
            className="inline-flex shrink-0 items-center rounded-md px-1 py-1 transition-opacity duration-150 hover:opacity-85 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          >
            <img
              src={mainLogoUrl}
              alt="Mavly"
              className="mavly-logo-img h-[20px] w-auto sm:h-[24px]"
              decoding="async"
            />
          </a>

          <span className="hidden max-w-[150px] truncate text-[13px] font-medium text-[var(--color-text-secondary)] sm:inline lg:hidden xl:inline 2xl:max-w-[170px]">
            {projectTitle}
          </span>
        </div>

        {/* CENTER AREA (lg+): Preview / Dashboard Mode Switcher + Unified Preview Toolbar */}
        <div className="hidden min-w-0 items-center gap-2 lg:flex">
          {renderModeSwitcher('desktop', false)}
          <span
            aria-hidden="true"
            className="inline-block h-5 w-px shrink-0 bg-[var(--color-border)]"
          />
          {renderPreviewToolbar(pageDropdownDesktopRef, 'left-0')}
        </div>

        {/* RIGHT AREA: Credits Widget, Upgrade Plan, Global Theme Toggle (Exclusive), Share, Publish, Overflow */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {/* Workspace Credit Widget */}
          <div ref={creditsRef} className="sm:relative block">
            <button
              type="button"
              aria-expanded={creditsOpen}
              aria-haspopup="dialog"
              aria-label={
                creditsLive
                  ? `Credits: ${creditRemaining} of ${creditTotal} available`
                  : 'Credits: balance is loading'
              }
              title={
                creditsLive
                  ? `Credits: ${creditRemaining}/${creditTotal} (${creditSummary?.planName ?? 'No plan'})`
                  : creditError
                    ? 'Credits: balance unavailable'
                    : 'Credits: loading'
              }
              onClick={() => {
                const next = !creditsOpen;
                closeAllMenus();
                setCreditsOpen(next);
              }}
              className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border px-1.5 text-[12px] font-medium whitespace-nowrap transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] sm:gap-1.5 sm:px-2 sm:text-[12.5px] ${
                creditsOpen
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)] text-[var(--color-text-primary)]'
                  : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] hover:border-[var(--color-accent)]/50 hover:bg-[var(--color-surface-subtle)]'
              }`}
            >
              <MavlyCreditEmblem sizeClassName="h-[17px] w-[17px] sm:h-[18px] sm:w-[18px]" decorative />
              <span className="tabular-nums font-semibold">
                {creditsLive ? formatCredits(creditRemaining) : '—'}
              </span>
              <span className="hidden text-[11.5px] font-normal text-[var(--color-text-muted)] tabular-nums xl:inline">
                / {creditsLive ? formatCredits(creditTotal) : '—'}
              </span>
              <ChevronDown
                className={`h-3 w-3 shrink-0 text-[var(--color-text-muted)] transition-transform duration-150 ${
                  creditsOpen ? 'rotate-180' : ''
                }`}
                strokeWidth={1.85}
              />
            </button>

            <AnimatePresence>
              {creditsOpen && (
                <motion.div
                  role="dialog"
                  aria-label="Workspace credit balance"
                  initial={shouldReduceMotion ? false : { opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: easeMinimal }}
                  className="absolute right-3 top-[58px] z-50 w-[288px] max-w-[calc(100vw-24px)] max-h-[80dvh] overflow-y-auto overscroll-y-contain rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] p-2.5 shadow-[var(--color-shadow-popover)] sm:right-0 sm:top-full sm:mt-2"
                >
                  <MavlyCreditCard
                    variant="popover"
                    isLive={creditsLive}
                    remaining={Number(formatCredits(creditRemaining))}
                    used={Number(
                      formatCredits(creditSummary?.periodUsedCredits ?? 0)
                    )}
                    total={Number(formatCredits(creditTotal))}
                    planName={
                      entitlements?.planName ??
                      creditSummary?.planName ??
                      'No plan'
                    }
                    note={
                      creditSummary
                        ? creditSummary.pendingSettlement
                          ? 'Settlement pending confirmation'
                          : creditSummary.latestUsage
                            ? `Last use ${formatCredits(creditSummary.latestUsage.mavlyCredits)} credits`
                            : 'Verified balance'
                        : creditError
                          ? 'Balance unavailable'
                          : 'Loading balance'
                    }
                    pending={creditSummary?.pendingSettlement ?? false}
                    subscriptionCredits={Number(
                      formatCredits(
                        creditSummary?.availableSubscriptionCredits ?? 0
                      )
                    )}
                    adminPlanCredits={Number(
                      formatCredits(
                        creditSummary?.availableAdminPlanCredits ?? 0
                      )
                    )}
                    purchasedCredits={Number(
                      formatCredits(
                        creditSummary?.availablePurchasedCredits ?? 0
                      )
                    )}
                    referralCredits={Number(
                      formatCredits(
                        creditSummary?.availableReferralCredits ?? 0
                      )
                    )}
                    onOpenCredits={() => {
                      setCreditsOpen(false);
                      onNavigateExternal('/dashboard/credits');
                    }}
                    onUpgrade={() => {
                      setCreditsOpen(false);
                      onNavigateExternal('/dashboard/pricing');
                    }}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <button
            type="button"
            onClick={() => onNavigateExternal('/dashboard/pricing')}
            className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-accent)]/35 bg-[var(--color-surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--color-accent)] whitespace-nowrap transition-colors duration-150 hover:border-[var(--color-accent)] hover:bg-[var(--color-accent-tint-soft)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] xl:inline-flex"
          >
            <Sparkles className="h-3.5 w-3.5" strokeWidth={1.85} />
            <span>Upgrade Plan</span>
          </button>

          {/* Exclusive Global Theme Toggle (Workspace Header Only — always visible) */}
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={themeToggleLabel}
            title={themeToggleLabel}
            aria-pressed={theme === 'dark'}
            data-testid="workspace-theme-toggle"
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-accent)]/55 hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 text-[var(--color-accent)]" strokeWidth={1.85} />
            ) : (
              <Moon className="h-4 w-4" strokeWidth={1.85} />
            )}
          </button>

          {/* Share Popover (button shown sm+, accessible via More menu < sm) */}
          <div ref={shareRef} className="sm:relative">
            <div className="hidden sm:block">
              <MavlyButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  const next = !shareOpen;
                  closeAllMenus();
                  setShareOpen(next);
                }}
                aria-expanded={shareOpen}
                aria-label="Share project"
              >
                <Share2 className="h-3.5 w-3.5" strokeWidth={1.85} />
                <span className="hidden md:inline">Share</span>
              </MavlyButton>
            </div>

            <AnimatePresence>
              {shareOpen && (
                <motion.div
                  role="dialog"
                  aria-label="Share project"
                  initial={shouldReduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                  transition={{ duration: 0.16, ease: easeMinimal }}
                  className="absolute right-3 top-[58px] z-50 w-[310px] max-w-[calc(100vw-24px)] max-h-[80dvh] overflow-y-auto overscroll-y-contain rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] p-4 shadow-[var(--color-shadow-popover)] sm:right-0 sm:top-full sm:mt-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-[14.5px] font-semibold text-[var(--color-text-primary)]">
                        Share Project
                      </h2>
                      <p className="mt-0.5 text-[12px] leading-[1.45] text-[var(--color-text-muted)]">
                        {isLiveProject
                          ? safeProductionUrl
                            ? 'Live published production link ready to share.'
                            : 'Development preview link for testing your build.'
                          : 'Illustrative preview URL. Live publishing and sharing permissions are not connected yet.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShareOpen(false)}
                      aria-label="Close share dialog"
                      className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="mt-3.5">
                    <label htmlFor="workspace-share-url" className="sr-only">
                      Project preview link
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="workspace-share-url"
                        type="text"
                        readOnly
                        value={effectiveShareUrl}
                        onFocus={(e) => e.currentTarget.select()}
                        className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)] px-2.5 text-[12.5px] text-[var(--color-text-primary)] focus:border-[var(--color-accent)] focus:outline-none"
                      />
                      <MavlyButton
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={handleCopyPreviewLink}
                      >
                        {copiedShareUrl ? (
                          <>
                            <Check className="h-3.5 w-3.5" strokeWidth={2} />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" strokeWidth={1.85} />
                            <span>Copy</span>
                          </>
                        )}
                      </MavlyButton>
                    </div>
                    {copiedShareUrl && (
                      <p
                        role="status"
                        className="mt-2 text-[11.5px] font-medium text-[var(--color-accent)]"
                      >
                        {isLiveProject
                          ? 'Project URL copied to clipboard.'
                          : 'Illustrative preview link copied to clipboard.'}
                      </p>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Publish Preview Popover */}
          <div ref={publishRef} className="sm:relative">
            <MavlyButton
              type="button"
              variant="primary"
              size="sm"
              className="px-2.5 sm:px-3"
              onClick={() => {
                const next = !publishOpen;
                closeAllMenus();
                setPublishOpen(next);
              }}
              aria-expanded={publishOpen}
            >
              <Globe className="h-3.5 w-3.5" strokeWidth={1.85} />
              <span>Publish</span>
            </MavlyButton>

            <AnimatePresence>
              {publishOpen && (
                <motion.div
                  role="dialog"
                  aria-label="Publishing preview"
                  initial={shouldReduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                  transition={{ duration: 0.16, ease: easeMinimal }}
                  className="absolute right-3 top-[58px] z-50 w-[320px] max-w-[calc(100vw-24px)] max-h-[80dvh] overflow-y-auto overscroll-y-contain rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] p-4 shadow-[var(--color-shadow-popover)] sm:right-0 sm:top-full sm:mt-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--color-accent-tint)] text-[var(--color-accent)]">
                        <Globe className="h-3.5 w-3.5" strokeWidth={1.85} />
                      </span>
                      <h2 className="text-[14.5px] font-semibold text-[var(--color-text-primary)]">
                        {isLiveProject ? 'Publish to Production' : 'Publishing Preview'}
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPublishOpen(false)}
                      aria-label="Close publish dialog"
                      className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {isLiveProject ? (
                    <>
                      <p className="mt-3 text-[12.5px] leading-[1.55] text-[var(--color-text-secondary)]">
                        {publishUiState === 'not_published'
                          ? 'Your website is currently available in preview. Publish it to make it publicly accessible.'
                          : 'Build and deploy your latest generated website to Vercel, then publish it on your production address.'}
                      </p>

                      {deployState && (
                        <div className="mt-3 rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2.5 text-[12px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                              Deployment Status
                            </span>
                            {onRefreshDeployStatus && (
                              <button
                                type="button"
                                onClick={onRefreshDeployStatus}
                                className="cursor-pointer text-[11px] font-medium text-[var(--color-accent)] hover:underline"
                              >
                                Sync
                              </button>
                            )}
                          </div>
                          <p className="mt-1 flex items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
                            {(publishBusy || deployState.isDeploying) && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--color-accent)]" />
                            )}
                            <span>{publishStatusLabel}</span>
                          </p>
                          {publishUiState === 'building' && (
                            <p className="mt-1 text-[11.5px] text-[var(--color-text-muted)]">
                              Building your latest website on Vercel.
                            </p>
                          )}
                          {publishUiState === 'deploying' && (
                            <p className="mt-1 text-[11.5px] text-[var(--color-text-muted)]">
                              Uploading files and starting the Vercel deployment.
                            </p>
                          )}
                          {publishUiState === 'domain_pending' && (
                            <>
                              <p className="mt-1 text-[11.5px] font-medium text-[var(--color-accent)]">
                                Domain Configuration Pending
                              </p>
                              <p className="mt-1 text-[11.5px] text-[var(--color-text-muted)]">
                                DNS and SSL verification is still pending. The production URL appears after verification.
                              </p>
                            </>
                          )}
                        </div>
                      )}

                      {shownProductionUrl && (
                        <div className="mt-2.5 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-tint-soft)] px-3 py-2 text-[12px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                              Production URL
                            </span>
                            <button
                              type="button"
                              onClick={handleCopyProductionUrl}
                              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--color-accent)] hover:underline"
                            >
                              {copiedProductionUrl ? (
                                <>
                                  <Check className="h-3.5 w-3.5" strokeWidth={2} />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5" strokeWidth={1.85} />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          </div>
                          <a
                            href={shownProductionUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-0.5 flex items-center justify-between gap-2 font-medium text-[var(--color-accent)] hover:underline"
                          >
                            <span className="truncate">{shownProductionUrl}</span>
                            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                          </a>
                        </div>
                      )}

                      {deployState?.deploymentUrl &&
                        deployState.deploymentUrl !== shownProductionUrl && (
                          <div className="mt-2 rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2 text-[12px]">
                            <span className="block text-[10.5px] font-medium uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                              Vercel deployment
                            </span>
                            <a
                              href={deployState.deploymentUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-0.5 flex items-center justify-between gap-2 font-medium text-[var(--color-accent)] hover:underline"
                            >
                              <span className="truncate">
                                {deployState.deploymentUrl}
                              </span>
                              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                            </a>
                          </div>
                        )}

                      {deployState?.needsDestructiveConfirm && (
                        <div
                          role="alert"
                          className="mt-2.5 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-2.5 text-[12px] text-[var(--color-danger)]"
                        >
                          <div className="flex items-start gap-2">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                            <div>
                              <p className="font-medium">
                                Destructive schema migration detected
                              </p>
                              <p className="mt-0.5 opacity-90">
                                {deployState.errorMessage ||
                                  'Confirming will drop or alter existing columns in your live database.'}
                              </p>
                              <button
                                type="button"
                                onClick={() => onTriggerDeploy?.(true)}
                                disabled={deployState.isDeploying}
                                className="mt-2 inline-flex cursor-pointer items-center rounded-md bg-[var(--color-danger)] px-2.5 py-1 text-[11.5px] font-medium text-white"
                              >
                                Confirm &amp; Deploy Anyway
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      {(deployState?.errorMessage || publishUiState === 'failed') &&
                        !deployState?.needsDestructiveConfirm && (
                          <p
                            role="alert"
                            className="mt-2.5 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2.5 py-2 text-[12px] text-[var(--color-danger)]"
                          >
                            {deployState?.errorMessage ||
                              'The deployment failed. Please try again.'}
                          </p>
                        )}

                      <div className="mt-3.5 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setPublishOpen(false);
                            if (onOpenDomains) {
                              onOpenDomains();
                            } else {
                              onChangeMode('dashboard');
                            }
                          }}
                          className="cursor-pointer text-[12px] font-medium text-[var(--color-accent)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                        >
                          Open Domains →
                        </button>
                        {deployState?.canRollback && onRollbackDeploy && (
                          <button
                            type="button"
                            disabled={Boolean(deployState?.isDeploying)}
                            onClick={onRollbackDeploy}
                            className="mr-2 cursor-pointer text-[12px] font-medium text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Restore previous
                          </button>
                        )}
                        <MavlyButton
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={Boolean(deployState?.isDeploying) || publishBusy}
                          onClick={() => onTriggerDeploy?.(false)}
                        >
                          {deployState?.isDeploying || publishBusy ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              <span>Deploying...</span>
                            </>
                          ) : (
                            <span>
                              {publishUiState === 'published' ||
                              publishUiState === 'domain_pending'
                                ? 'Republish'
                                : publishUiState === 'failed'
                                  ? 'Retry Publish'
                                  : 'Publish to Live'}
                            </span>
                          )}
                        </MavlyButton>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="mt-3 text-[12.5px] leading-[1.55] text-[var(--color-text-secondary)]">
                        Website publishing integration will be connected in a later
                        implementation. No live deployment or DNS routing has been
                        triggered.
                      </p>

                      <div className="mt-3 rounded-xl border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2.5 text-[12px]">
                        <span className="block text-[11px] font-medium uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                          Target Address (Preview)
                        </span>
                        <span className="mt-0.5 block truncate font-medium text-[var(--color-text-primary)]">
                          {ILLUSTRATIVE_PREVIEW_URL}
                        </span>
                      </div>

                      <div className="mt-3.5 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setPublishOpen(false);
                            if (onOpenDomains) {
                              onOpenDomains();
                            } else {
                              onChangeMode('dashboard');
                            }
                          }}
                          className="cursor-pointer text-[12px] font-medium text-[var(--color-accent)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                        >
                          Open Domains →
                        </button>
                        <MavlyButton
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => setPublishOpen(false)}
                        >
                          Close
                        </MavlyButton>
                      </div>
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Overflow Actions Menu (< xl) for Upgrade Plan & Mobile Share */}
          <div ref={moreRef} className="sm:relative xl:hidden">
            <button
              type="button"
              onClick={() => {
                const next = !moreOpen;
                closeAllMenus();
                setMoreOpen(next);
              }}
              aria-expanded={moreOpen}
              aria-haspopup="menu"
              aria-label="More workspace actions"
              className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                moreOpen
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint-soft)] text-[var(--color-text-primary)]'
                  : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/50 hover:text-[var(--color-text-primary)]'
              }`}
            >
              <MoreHorizontal className="h-4 w-4" strokeWidth={1.85} />
            </button>

            <AnimatePresence>
              {moreOpen && (
                <motion.div
                  role="menu"
                  aria-label="More workspace actions"
                  initial={shouldReduceMotion ? false : { opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0, y: -4 }}
                  transition={{ duration: 0.14, ease: easeMinimal }}
                  className="absolute right-3 top-[58px] z-50 w-[210px] max-w-[calc(100vw-24px)] rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] p-1.5 shadow-[var(--color-shadow-popover)] sm:right-0 sm:top-full sm:mt-2"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      onNavigateExternal('/dashboard/pricing');
                    }}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-medium text-[var(--color-accent)] transition-colors hover:bg-[var(--color-accent-tint-soft)]"
                  >
                    <Sparkles className="h-4 w-4 shrink-0" strokeWidth={1.85} />
                    <span>Upgrade Plan</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      setShareOpen(true);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-medium text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-surface-subtle)] sm:hidden"
                  >
                    <Share2 className="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" strokeWidth={1.85} />
                    <span>Share Project</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* SECONDARY COMPACT TOOLBAR ROW (< lg): Mode Switcher + Preview Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-divider)] bg-[var(--color-surface)] px-3 py-1.5 sm:px-5 lg:hidden">
        {renderModeSwitcher('mobile', true)}
        {renderPreviewToolbar(pageDropdownMobileRef, 'right-0 sm:left-0 sm:right-auto')}
      </div>
    </header>
  );
};
