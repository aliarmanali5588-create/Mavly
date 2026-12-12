import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Eye, MessageSquare } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  deployTotalumProject,
  getTotalumAgentProgress,
  getTotalumAgentStatus,
  getTotalumDeploymentStatus,
  getTotalumPreviewStatus,
  getTotalumProject,
  startTotalumAgent,
  TotalumApiClientError,
  type AgentTier,
  type TotalumProjectSummary,
} from '../../services/totalumApi';
import { WorkspaceComposer } from './WorkspaceComposer';
import { WorkspaceConversation } from './WorkspaceConversation';
import { WorkspaceDashboardPane } from './WorkspaceDashboardPane';
import {
  WorkspaceHeader,
  type WorkspaceDeployState,
} from './WorkspaceHeader';
import {
  WorkspacePreviewPane,
  type LivePreviewWorkerState,
} from './WorkspacePreviewPane';
import { WorkspaceStylePanel } from './WorkspaceStylePanel';
import { PlatformAnnouncementBanner } from '../announcements/PlatformAnnouncementBanner';
import type { LiveBuildTimelineState } from './TotalumBuildTimelineCard';
import {
  COLOR_PALETTE_PRESETS,
  FONT_PRESETS,
  INITIAL_SITE_SETTINGS,
  INITIAL_WORKSPACE_MESSAGES,
  PROJECT_WORKSPACE_PREVIEW_ROUTE,
  THEME_PRESETS,
  WORKSPACE_PREVIEW_STORAGE_KEY,
  type ColorPalettePreset,
  type FontPreset,
  type LeftPanelView,
  type PreviewDevice,
  type PreviewPageId,
  type StyleSubScreen,
  type ThemePreset,
  type WorkspaceDashboardTab,
  type WorkspaceMessage,
  type WorkspaceMode,
  type WorkspaceSiteSettings,
} from './workspaceData';

const easeCrossfade = [0.4, 0, 0.2, 1] as const;
const MAX_POLLING_DURATION_MS = 45 * 60 * 1000;
const AGENT_POLL_INTERVAL_MS = 11000;
const DEPLOY_POLL_INTERVAL_MS = 10000;

const ACTIVE_AGENT_STATES = new Set([
  'init',
  'queued',
  'provisioning',
  'sandbox',
  'starting',
  'thinking',
  'working',
  'running',
  'build',
  'deploy',
  'fixing',
  'wrapping-up',
  'entry-page',
  'finishing',
]);

function isAgentStatusActive(status: string): boolean {
  return ACTIVE_AGENT_STATES.has(status.trim().toLowerCase());
}

function isDeployStatusActive(status: string): boolean {
  const norm = status.trim().toLowerCase();
  return (
    norm === 'deploying' ||
    norm === 'queued' ||
    norm === 'running' ||
    norm === 'build' ||
    norm === 'migration' ||
    norm === 'upload' ||
    norm === 'probe' ||
    norm === 'fixing'
  );
}

interface ProjectWorkspacePageProps {
  onNavigate: (path: string) => void;
  liveProjectId?: string | null;
}

export const ProjectWorkspacePage: React.FC<ProjectWorkspacePageProps> = ({
  onNavigate,
  liveProjectId = null,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const { accessToken, isLoading: isAuthLoading } = useAuth();
  const isLiveProject = Boolean(liveProjectId);

  const [mode, setMode] = useState<WorkspaceMode>('preview');
  const [dashboardTab, setDashboardTab] =
    useState<WorkspaceDashboardTab>('database');
  const [leftView, setLeftView] = useState<LeftPanelView>('conversation');
  const [styleSubScreen, setStyleSubScreen] =
    useState<StyleSubScreen>('overview');
  const [mobilePane, setMobilePane] = useState<'assistant' | 'workspace'>(
    'workspace'
  );

  const [messages, setMessages] = useState<WorkspaceMessage[]>(
    INITIAL_WORKSPACE_MESSAGES
  );
  const [codeRefreshSignal, setCodeRefreshSignal] = useState(0);
  const [selectedTheme, setSelectedTheme] = useState<ThemePreset>(
    THEME_PRESETS[0]
  );
  const [selectedPalette, setSelectedPalette] = useState<ColorPalettePreset>(
    COLOR_PALETTE_PRESETS[0]
  );
  const [selectedFont, setSelectedFont] = useState<FontPreset>(FONT_PRESETS[0]);
  const [activePreviewPage, setActivePreviewPage] =
    useState<PreviewPageId>('home');
  const [previewDevice, setPreviewDevice] = useState<PreviewDevice>('desktop');
  const [refreshCount, setRefreshCount] = useState(0);
  const [siteSettings, setSiteSettings] = useState<WorkspaceSiteSettings>(
    INITIAL_SITE_SETTINGS
  );

  // Live Totalum project state (isolated from frozen V1 sample state)
  const [liveProject, setLiveProject] = useState<TotalumProjectSummary | null>(
    null
  );
  const [selectedTier, setSelectedTier] = useState<AgentTier>('auto');
  const [isSendingPrompt, setIsSendingPrompt] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [livePreviewState, setLivePreviewState] =
    useState<LivePreviewWorkerState>('idle');
  const [livePreviewError, setLivePreviewError] = useState<string | null>(null);

  const [timelineState, setTimelineState] = useState<LiveBuildTimelineState>({
    status: 'queued',
    stage: 'queued',
    message: null,
    steps: [],
    changedFiles: [],
    secretsNeeded: [],
    buildError: null,
    creditsSpent: null,
    isPolling: false,
    pollingTimedOut: false,
    retryInSeconds: null,
    pollError: null,
  });

  const [deployState, setDeployState] = useState<WorkspaceDeployState>({
    status: 'not_deployed',
    step: null,
    isDeploying: false,
    needsDestructiveConfirm: false,
    errorMessage: null,
  });

  const pollingStartRef = useRef<number>(Date.now());
  const retryDelayTimerRef = useRef<number | null>(null);
  const agentPollTimerRef = useRef<number | null>(null);
  const deployPollTimerRef = useRef<number | null>(null);
  const previewProbeTimerRef = useRef<number | null>(null);
  const livePreviewStateRef = useRef<LivePreviewWorkerState>(livePreviewState);
  const codeRefreshPendingRef = useRef(false);
  livePreviewStateRef.current = livePreviewState;
  const timelineStatusRef = useRef<string>(timelineState.status);
  timelineStatusRef.current = timelineState.status;

  const probeLivePreview = useCallback(
    async (projectIdToCheck: string, attempt = 0) => {
      if (!accessToken) return;
      if (previewProbeTimerRef.current !== null) {
        window.clearTimeout(previewProbeTimerRef.current);
        previewProbeTimerRef.current = null;
      }

      try {
        const probe = await getTotalumPreviewStatus(
          accessToken,
          projectIdToCheck
        );
        if (probe.status === 'ready') {
          setLivePreviewState('ready');
          setLivePreviewError(null);
          setRefreshCount((prev) => prev + 1);
          return;
        }
        if (probe.status === 'updating') {
          setLivePreviewState('updating');
          setLivePreviewError(null);
          if (attempt < 6) {
            previewProbeTimerRef.current = window.setTimeout(() => {
              void probeLivePreview(projectIdToCheck, attempt + 1);
            }, 4000);
          } else {
            setLivePreviewState('ready');
            setRefreshCount((prev) => prev + 1);
          }
          return;
        }
        setLivePreviewState('updating');
      } catch {
        setLivePreviewState('ready');
      }
    },
    [accessToken]
  );

  const syncLiveProjectData = useCallback(
    async (opts: { probePreview?: boolean } = {}) => {
      if (!isLiveProject || !liveProjectId || !accessToken) return;

      try {
        const [projectData, statusData, progressData] = await Promise.all([
          getTotalumProject(accessToken, liveProjectId),
          getTotalumAgentStatus(accessToken, liveProjectId),
          getTotalumAgentProgress(accessToken, liveProjectId).catch(() => null),
        ]);

        setLiveProject(projectData);
        setSelectedTier(projectData.defaultTier ?? 'auto');

        const nextStatus =
          progressData?.state ||
          progressData?.status ||
          statusData.status ||
          projectData.agentProcessStatus ||
          projectData.agentStatus ||
          'done';
        const nextStage = progressData?.stage || nextStatus;
        const buildErr =
          progressData?.failure ||
          statusData.errorMessage ||
          projectData.lastBuildError ||
          null;

        const nextSecrets = statusData.secretsNeeded ?? [];

        const active = isAgentStatusActive(nextStatus);
        if (active) {
          codeRefreshPendingRef.current = true;
        } else if (codeRefreshPendingRef.current) {
          codeRefreshPendingRef.current = false;
          setCodeRefreshSignal((value) => value + 1);
        }

        setTimelineState((prev) => ({
          ...prev,
          status: nextStatus,
          stage: nextStage,
          message: statusData.latestMessage ?? prev.message,
          steps: progressData?.steps ?? prev.steps,
          changedFiles: progressData?.files ?? prev.changedFiles,
          secretsNeeded: nextSecrets,
          buildError: buildErr,
          creditsSpent:
            typeof progressData?.creditsSpent === 'number'
              ? progressData.creditsSpent
              : typeof statusData.creditsSpent === 'number'
                ? statusData.creditsSpent
                : prev.creditsSpent,
          isPolling: active,
          retryInSeconds: null,
          pollError: null,
          needsAuth: false,
        }));

        const previewUrl =
          projectData.temporalDevelopmentProjectUrl ?? projectData.previewUrl;

        if (previewUrl) {
          if (opts.probePreview || !active) {
            void probeLivePreview(liveProjectId, 0);
          } else if (livePreviewStateRef.current === 'idle') {
            setLivePreviewState('loading');
          }
        } else {
          setLivePreviewState(active ? 'loading' : 'idle');
        }
      } catch (err) {
        if (err instanceof TotalumApiClientError && err.retryAfterSeconds) {
          const waitSec = err.retryAfterSeconds;
          setTimelineState((prev) => ({
            ...prev,
            retryInSeconds: waitSec,
            pollError: null,
            needsAuth: false,
          }));
          return waitSec;
        }
        const needsAuth =
          err instanceof TotalumApiClientError &&
          (err.status === 401 || err.status === 403);
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to sync build status.';
        setTimelineState((prev) => ({
          ...prev,
          isPolling: false,
          pollError: msg,
          needsAuth,
        }));
        if (needsAuth) {
          setLivePreviewState('error');
          setLivePreviewError(msg);
        }
      }
      return null;
    },
    [isLiveProject, liveProjectId, accessToken, probeLivePreview]
  );

  // Initialize live project messages and data when liveProjectId changes
  useEffect(() => {
    if (!isLiveProject || !liveProjectId) {
      setLiveProject(null);
      setMessages(INITIAL_WORKSPACE_MESSAGES);
      setLivePreviewState('idle');
      setLivePreviewError(null);
      return;
    }

    pollingStartRef.current = Date.now();
    codeRefreshPendingRef.current = false;
    setMessages([
      {
        id: `live-init-${liveProjectId}`,
        role: 'assistant',
        content: `Connected workspace to live project (${liveProjectId}). Build progress and live preview updates stream automatically below.`,
        timestamp: 'Live workspace',
      },
    ]);

    if (isAuthLoading) return;

    if (!accessToken) {
      const signInMsg =
        'Sign in with Google or GitHub on Mavly to inspect and edit this live project.';
      setTimelineState((prev) => ({
        ...prev,
        status: 'idle',
        stage: 'auth_required',
        isPolling: false,
        pollError: signInMsg,
        needsAuth: true,
      }));
      setLivePreviewState('error');
      setLivePreviewError(signInMsg);
      return;
    }

    setLivePreviewError(null);
    void syncLiveProjectData({ probePreview: true });
    void getTotalumDeploymentStatus(accessToken, liveProjectId)
      .then((dep) => {
        const st = dep.status || 'not_deployed';
        setDeployState({
          status: st,
          step: dep.step ?? null,
          isDeploying: isDeployStatusActive(st),
          needsDestructiveConfirm: false,
          errorMessage: dep.errorDetails?.message ?? dep.errorMessage ?? null,
        });
      })
      .catch(() => {
        // Project may not have any deployments yet
      });
  }, [
    isLiveProject,
    liveProjectId,
    isAuthLoading,
    accessToken,
    syncLiveProjectData,
  ]);

  // Active agent status polling loop (11s interval, 45m deadline, Retry-After backoff)
  useEffect(() => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;
    if (timelineState.pollingTimedOut) return;
    if (!isAgentStatusActive(timelineState.status)) return;

    let cancelled = false;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      agentPollTimerRef.current = window.setTimeout(async () => {
        if (cancelled) return;
        if (Date.now() - pollingStartRef.current > MAX_POLLING_DURATION_MS) {
          setTimelineState((prev) => ({
            ...prev,
            isPolling: false,
            pollingTimedOut: true,
          }));
          return;
        }

        const retrySec = await syncLiveProjectData({ probePreview: true });
        if (cancelled) return;
        // Keep polling while the run is active; a stable status must not stop
        // the loop just because the effect's dependencies did not change.
        if (!isAgentStatusActive(timelineStatusRef.current)) return;
        scheduleNext(
          typeof retrySec === 'number' && retrySec > 0
            ? retrySec * 1000
            : AGENT_POLL_INTERVAL_MS
        );
      }, delayMs);
    };

    scheduleNext(
      timelineState.retryInSeconds
        ? timelineState.retryInSeconds * 1000
        : AGENT_POLL_INTERVAL_MS
    );

    return () => {
      cancelled = true;
      if (agentPollTimerRef.current !== null) {
        window.clearTimeout(agentPollTimerRef.current);
        agentPollTimerRef.current = null;
      }
    };
  }, [
    isLiveProject,
    liveProjectId,
    accessToken,
    timelineState.status,
    timelineState.pollingTimedOut,
    syncLiveProjectData,
  ]);

  // Active deployment status polling loop
  useEffect(() => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;
    if (!deployState.isDeploying) return;

    let cancelled = false;

    const poll = () => {
      if (cancelled) return;
      deployPollTimerRef.current = window.setTimeout(async () => {
        if (cancelled) return;
        try {
          const dep = await getTotalumDeploymentStatus(
            accessToken,
            liveProjectId
          );
          if (cancelled) return;
          const st = dep.status || 'deploying';
          const stillDeploying = isDeployStatusActive(st);
          setDeployState({
            status: st,
            step: dep.step ?? null,
            isDeploying: stillDeploying,
            needsDestructiveConfirm: false,
            errorMessage: dep.errorDetails?.message ?? dep.errorMessage ?? null,
          });
          if (dep.productionProjectUrl) {
            setLiveProject((prev) =>
              prev
                ? {
                    ...prev,
                    productionUrl:
                      dep.productionProjectUrl ?? prev.productionUrl,
                    productionProjectUrl:
                      dep.productionProjectUrl ?? prev.productionProjectUrl,
                  }
                : prev
            );
          }
          if (stillDeploying) poll();
        } catch (err) {
          setDeployState((prev) => ({
            ...prev,
            isDeploying: false,
            errorMessage:
              err instanceof Error
                ? err.message
                : 'Failed to check deployment status.',
          }));
        }
      }, DEPLOY_POLL_INTERVAL_MS);
    };

    poll();

    return () => {
      cancelled = true;
      if (deployPollTimerRef.current !== null) {
        window.clearTimeout(deployPollTimerRef.current);
        deployPollTimerRef.current = null;
      }
    };
  }, [isLiveProject, liveProjectId, accessToken, deployState.isDeploying]);

  // Cleanup timers on unmount
  useEffect(() => {
    const retryTimer = retryDelayTimerRef.current;
    const previewTimer = previewProbeTimerRef.current;
    return () => {
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (previewTimer !== null) window.clearTimeout(previewTimer);
      if (agentPollTimerRef.current !== null) {
        window.clearTimeout(agentPollTimerRef.current);
      }
      if (deployPollTimerRef.current !== null) {
        window.clearTimeout(deployPollTimerRef.current);
      }
    };
  }, []);

  const persistPreviewSnapshot = useCallback(() => {
    if (isLiveProject) return;
    try {
      const payload = {
        themeId: selectedTheme.id,
        paletteId: selectedPalette.id,
        fontId: selectedFont.id,
        siteSettings,
      };
      window.localStorage.setItem(
        WORKSPACE_PREVIEW_STORAGE_KEY,
        JSON.stringify(payload)
      );
    } catch {
      try {
        const compactPayload = {
          themeId: selectedTheme.id,
          paletteId: selectedPalette.id,
          fontId: selectedFont.id,
          siteSettings: {
            ...siteSettings,
            faviconDataUrl: '',
            socialImageDataUrl: '',
          },
        };
        window.localStorage.setItem(
          WORKSPACE_PREVIEW_STORAGE_KEY,
          JSON.stringify(compactPayload)
        );
      } catch {
        // Ignore storage errors in restricted environments
      }
    }
  }, [
    isLiveProject,
    selectedTheme.id,
    selectedPalette.id,
    selectedFont.id,
    siteSettings,
  ]);

  useEffect(() => {
    persistPreviewSnapshot();
  }, [persistPreviewSnapshot]);

  const standalonePreviewHref = `${PROJECT_WORKSPACE_PREVIEW_ROUTE}?page=${encodeURIComponent(
    activePreviewPage
  )}`;

  const handleToggleStylePanel = () => {
    if (leftView === 'style') {
      setLeftView('conversation');
      setStyleSubScreen('overview');
    } else {
      setLeftView('style');
      setStyleSubScreen('overview');
      setMobilePane('assistant');
    }
  };

  const handleCloseStylePanel = () => {
    setLeftView('conversation');
    setStyleSubScreen('overview');
  };

  const handleSendMessage = async (
    content: string,
    attachmentName?: string
  ) => {
    if (!isLiveProject || !liveProjectId) {
      const userMsg: WorkspaceMessage = {
        id: `user-${Date.now()}`,
        role: 'user',
        content,
        attachmentName,
        timestamp: 'Just now',
      };

      const assistantMsg: WorkspaceMessage = {
        id: `assistant-${Date.now() + 1}`,
        role: 'assistant',
        content: `Noted "${content}". You can refine colors, typography, and theme framing in the Style panel while inspecting changes in the illustrative preview.`,
        timestamp: 'Preview note',
        isDemoResponse: true,
      };

      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setLeftView('conversation');
      return;
    }

    if (!accessToken) {
      setComposerError('Please sign in first to send follow-up prompts.');
      return;
    }

    const promptText = attachmentName
      ? `${content}\n\nReference file noted: ${attachmentName}`
      : content;

    setComposerError(null);
    setIsSendingPrompt(true);

    const userMsg: WorkspaceMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content,
      attachmentName,
      timestamp: 'Just now',
    };
    setMessages((prev) => [...prev, userMsg]);
    setLeftView('conversation');

    try {
      const started = await startTotalumAgent(accessToken, liveProjectId, {
        prompt: promptText,
        tier: selectedTier,
      });

      codeRefreshPendingRef.current = true;
      pollingStartRef.current = Date.now();
      setTimelineState((prev) => ({
        ...prev,
        status: started.status || 'init',
        stage: 'queued',
        message: 'Applying your requested changes...',
        buildError: null,
        isPolling: true,
        pollingTimedOut: false,
        pollError: null,
      }));
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to send prompt to agent.';
      setComposerError(msg);
    } finally {
      setIsSendingPrompt(false);
    }
  };

  const handleTriggerDeploy = async (confirmDestructive = false) => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;

    setDeployState((prev) => ({
      ...prev,
      isDeploying: true,
      needsDestructiveConfirm: false,
      errorMessage: null,
    }));

    try {
      const started = await deployTotalumProject(
        accessToken,
        liveProjectId,
        confirmDestructive
      );
      setDeployState({
        status: started.status || 'deploying',
        step: null,
        isDeploying: true,
        needsDestructiveConfirm: false,
        errorMessage: null,
      });
    } catch (err) {
      if (
        err instanceof TotalumApiClientError &&
        err.errorCode === 'DESTRUCTIVE_MIGRATION_NEEDS_CONFIRMATION'
      ) {
        setDeployState({
          status: 'confirmation_required',
          step: null,
          isDeploying: false,
          needsDestructiveConfirm: true,
          errorMessage: err.message,
        });
        return;
      }

      setDeployState((prev) => ({
        ...prev,
        isDeploying: false,
        needsDestructiveConfirm: false,
        errorMessage:
          err instanceof Error ? err.message : 'Unable to start deployment.',
      }));
    }
  };

  const handleRefreshDeployStatus = async () => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;
    try {
      const dep = await getTotalumDeploymentStatus(accessToken, liveProjectId);
      const st = dep.status || 'not_deployed';
      setDeployState({
        status: st,
        step: dep.step ?? null,
        isDeploying: isDeployStatusActive(st),
        needsDestructiveConfirm: false,
        errorMessage: dep.errorDetails?.message ?? dep.errorMessage ?? null,
      });
      if (dep.productionProjectUrl) {
        setLiveProject((prev) =>
          prev
            ? {
                ...prev,
                productionUrl: dep.productionProjectUrl ?? prev.productionUrl,
                productionProjectUrl:
                  dep.productionProjectUrl ?? prev.productionProjectUrl,
              }
            : prev
        );
      }
    } catch (err) {
      setDeployState((prev) => ({
        ...prev,
        errorMessage:
          err instanceof Error ? err.message : 'Unable to check deploy status.',
      }));
    }
  };

  const handleResetWorkspace = () => {
    if (isLiveProject) {
      void syncLiveProjectData({ probePreview: true });
      return;
    }
    setMode('preview');
    setDashboardTab('database');
    setLeftView('conversation');
    setStyleSubScreen('overview');
    setMessages(INITIAL_WORKSPACE_MESSAGES);
    setSelectedTheme(THEME_PRESETS[0]);
    setSelectedPalette(COLOR_PALETTE_PRESETS[0]);
    setSelectedFont(FONT_PRESETS[0]);
    setActivePreviewPage('home');
    setPreviewDevice('desktop');
    setRefreshCount((prev) => prev + 1);
    setSiteSettings(INITIAL_SITE_SETTINGS);
  };

  const handleSelectPreviewPageFromConversation = (page: PreviewPageId) => {
    setActivePreviewPage(page);
    setMode('preview');
    setMobilePane('workspace');
  };

  const isStyleOpen = leftView === 'style';
  const livePreviewUrl =
    liveProject?.temporalDevelopmentProjectUrl ?? liveProject?.previewUrl ?? null;
  const liveProductionUrl =
    liveProject?.productionProjectUrl ?? liveProject?.productionUrl ?? null;
  const resolvedProjectTitle = isLiveProject
    ? liveProject?.label || liveProjectId || 'Live Workspace'
    : siteSettings.siteTitle;

  const handleRefreshLiveProject = useCallback(async () => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;
    try {
      const next = await getTotalumProject(accessToken, liveProjectId);
      setLiveProject(next);
    } catch {
      // Panels surface their own errors; keep the last known project state.
    }
  }, [isLiveProject, liveProjectId, accessToken]);

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[var(--color-background)] text-[var(--color-text-primary)]">
      <PlatformAnnouncementBanner placement="workspace" />

      {/* Global Workspace Header with Unified Preview Controls */}
      <WorkspaceHeader
        mode={mode}
        onChangeMode={(nextMode) => {
          setMode(nextMode);
          setMobilePane('workspace');
        }}
        onOpenDomains={() => {
          setDashboardTab('domains');
          setMode('dashboard');
          setMobilePane('workspace');
        }}
        projectTitle={resolvedProjectTitle}
        onNavigateExternal={onNavigate}
        onResetWorkspace={handleResetWorkspace}
        onOpenStylePanel={handleToggleStylePanel}
        isStyleOpen={isStyleOpen}
        onRefreshPreview={() => {
          if (isLiveProject && liveProjectId) {
            void probeLivePreview(liveProjectId, 0);
          } else {
            setRefreshCount((prev) => prev + 1);
          }
        }}
        refreshCount={refreshCount}
        activePage={activePreviewPage}
        onSelectPage={setActivePreviewPage}
        standalonePreviewHref={standalonePreviewHref}
        onPersistSnapshot={persistPreviewSnapshot}
        device={previewDevice}
        onSelectDevice={setPreviewDevice}
        isLiveProject={isLiveProject}
        livePreviewUrl={livePreviewUrl}
        productionUrl={liveProductionUrl}
        deployState={isLiveProject ? deployState : undefined}
        onTriggerDeploy={isLiveProject ? handleTriggerDeploy : undefined}
        onRefreshDeployStatus={
          isLiveProject ? () => void handleRefreshDeployStatus() : undefined
        }
      />

      {/* Responsive Mobile Pane Switcher (< lg) */}
      <div className="flex shrink-0 items-center border-b border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 lg:hidden">
        <div
          role="tablist"
          aria-label="Mobile workspace view"
          className="grid w-full grid-cols-2 gap-1 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'assistant'}
            onClick={() => setMobilePane('assistant')}
            className={`inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12.5px] font-medium transition-colors ${
              mobilePane === 'assistant'
                ? 'border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] text-[var(--color-text-primary)]'
                : 'text-[var(--color-text-muted)]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5 text-[var(--color-accent)]" />
            <span>{leftView === 'style' ? 'Style' : 'Assistant'}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'workspace'}
            onClick={() => setMobilePane('workspace')}
            className={`inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12.5px] font-medium transition-colors ${
              mobilePane === 'workspace'
                ? 'border border-[var(--color-divider)] bg-[var(--color-surface-elevated)] text-[var(--color-text-primary)]'
                : 'text-[var(--color-text-muted)]'
            }`}
          >
            <Eye className="h-3.5 w-3.5 text-[var(--color-accent)]" />
            <span>{mode === 'preview' ? 'Preview' : 'Dashboard'}</span>
          </button>
        </div>
      </div>

      {/* Main Split Workspace: AI Chat panel on left (~30%), Preview / Dashboard workspace on right */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left AI Conversation / Style Panel */}
        <aside
          aria-label="Mavly AI assistant and style controls"
          className={`${
            mobilePane === 'assistant' ? 'flex w-full' : 'hidden'
          } min-h-0 shrink-0 flex-col overflow-hidden bg-[var(--color-surface)] lg:flex lg:w-[30%] lg:min-w-[300px] lg:max-w-[460px] lg:border-r lg:border-[var(--color-border)]`}
        >
          <div className="flex min-h-0 w-full flex-1 flex-col">
            {leftView === 'conversation' ? (
              <WorkspaceConversation
                messages={messages}
                selectedPalette={selectedPalette}
                onSelectPalette={setSelectedPalette}
                activePreviewPage={activePreviewPage}
                onSelectPreviewPage={handleSelectPreviewPageFromConversation}
                liveTimelineState={isLiveProject ? timelineState : null}
                onRefreshLiveStatus={() =>
                  void syncLiveProjectData({ probePreview: true })
                }
                onResumeLivePolling={() => {
                  pollingStartRef.current = Date.now();
                  setTimelineState((prev) => ({
                    ...prev,
                    pollingTimedOut: false,
                    isPolling: true,
                  }));
                  void syncLiveProjectData({ probePreview: true });
                }}
                onNavigateLogin={() => onNavigate('/login')}
                onOpenSampleWorkspace={() => onNavigate('/projectworkspace')}
              />
            ) : (
              <WorkspaceStylePanel
                subScreen={styleSubScreen}
                onChangeSubScreen={setStyleSubScreen}
                onCloseStylePanel={handleCloseStylePanel}
                selectedTheme={selectedTheme}
                onSelectTheme={setSelectedTheme}
                selectedPalette={selectedPalette}
                onSelectPalette={setSelectedPalette}
                selectedFont={selectedFont}
                onSelectFont={setSelectedFont}
              />
            )}

            {/* Persistent Bottom AI Composer */}
            <WorkspaceComposer
              onSendMessage={handleSendMessage}
              tier={isLiveProject ? selectedTier : undefined}
              onChangeTier={isLiveProject ? setSelectedTier : undefined}
              isSending={isLiveProject ? isSendingPrompt : false}
              submitError={isLiveProject ? composerError : null}
              onDismissError={() => setComposerError(null)}
            />
          </div>
        </aside>

        {/* Right Workspace: Occupies remaining width, showing Preview or Dashboard */}
        <main
          className={`${
            mobilePane === 'workspace' ? 'flex' : 'hidden'
          } relative min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-background)] lg:flex`}
        >
          <motion.div
            initial={false}
            animate={{
              opacity: mode === 'preview' ? 1 : 0,
              visibility: mode === 'preview' ? 'visible' : 'hidden',
            }}
            transition={
              shouldReduceMotion
                ? { duration: 0 }
                : { duration: 0.24, ease: easeCrossfade }
            }
            aria-hidden={mode !== 'preview'}
            className={`${
              mode === 'preview'
                ? 'relative z-10'
                : 'pointer-events-none absolute inset-0 z-0'
            } flex min-h-0 flex-1 flex-col`}
          >
            <WorkspacePreviewPane
              activePage={activePreviewPage}
              onSelectPage={setActivePreviewPage}
              device={previewDevice}
              theme={selectedTheme}
              palette={selectedPalette}
              font={selectedFont}
              siteSettings={siteSettings}
              refreshCount={refreshCount}
              isLiveProject={isLiveProject}
              livePreviewUrl={livePreviewUrl}
              livePreviewState={livePreviewState}
              livePreviewError={livePreviewError}
              projectLabel={resolvedProjectTitle}
              onRetryLivePreview={() => {
                if (liveProjectId) {
                  void probeLivePreview(liveProjectId, 0);
                }
              }}
            />
          </motion.div>

          <motion.div
            initial={false}
            animate={{
              opacity: mode === 'dashboard' ? 1 : 0,
              visibility: mode === 'dashboard' ? 'visible' : 'hidden',
            }}
            transition={
              shouldReduceMotion
                ? { duration: 0 }
                : { duration: 0.24, ease: easeCrossfade }
            }
            aria-hidden={mode !== 'dashboard'}
            className={`${
              mode === 'dashboard'
                ? 'relative z-10'
                : 'pointer-events-none absolute inset-0 z-0'
            } flex min-h-0 flex-1 flex-col`}
          >
            <WorkspaceDashboardPane
              activeTab={dashboardTab}
              onSelectTab={setDashboardTab}
              accessToken={accessToken}
              projectId={isLiveProject ? liveProjectId : null}
              project={liveProject}
              productionUrl={liveProductionUrl}
              onRefreshProject={handleRefreshLiveProject}
              codeRefreshSignal={codeRefreshSignal}
              agentRunning={isSendingPrompt || timelineState.isPolling}
            />
          </motion.div>
        </main>
      </div>
    </div>
  );
};
