import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Eye, MessageSquare } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  clearGenerationOperationId,
  generationOperationId,
} from '../../lib/generationOperation';
import {
  deployTotalumProject,
  getTotalumAgentHistory,
  getTotalumDeploymentStatus,
  getTotalumPreviewStatus,
  getTotalumProject,
  rollbackTotalumDeployment,
  startTotalumAgent,
  stopTotalumAgentJob,
  subscribeTotalumAgentEvents,
  TotalumApiClientError,
  type AgentBridgeEvent,
  type AgentBridgeSnapshot,
  type AgentMode,
  type AgentTier,
  type TotalumChangedFile,
  type TotalumConversationMessage,
  type TotalumProgressStep,
  type TotalumProjectSummary,
  type UploadedAttachment,
} from '../../services/totalumApi';
import {
  createDesignPreviewSession,
  generateAiDesignSystem,
  getProjectDesignSystem,
  getProjectDomain,
  saveProjectDesignSystem,
  type ProjectDomain,
} from '../../services/totalumWorkspaceApi';
import {
  DESIGN_SYSTEM_VERSION,
  applyFontCombinationToDesign,
  applyPalettePresetToDesign,
  applyThemePresetToDesign,
  createDefaultDesignSystem,
  normalizeHexColor,
  type DesignColors,
  type ProjectDesignSystem,
  type ThemePresetId,
} from '../../../shared/designSystem';
import {
  fontViewFromDesign,
  paletteViewFromDesign,
  themeViewFromDesign,
} from './designSystemView';
import {
  adaptTotalumSnapshotToUIMessages,
  formatTotalumStage,
  isTotalumRunActive,
  mapSnapshotToChatStatus,
} from './totalumMessageAdapter';
import { WorkspaceAgentStatusBar } from './WorkspaceAgentStatusBar';
import { WorkspaceComposer } from './WorkspaceComposer';
import { MavlyRunnerPanel } from './MavlyRunnerPanel';
import { TotalumWaitingExperience } from './TotalumWaitingExperience';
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
import { CreditExhaustionModal } from '../billing/CreditExhaustionModal';
import type { LiveBuildTimelineState } from './TotalumBuildTimelineCard';
import {
  INITIAL_SITE_SETTINGS,
  INITIAL_WORKSPACE_MESSAGES,
  PROJECT_WORKSPACE_PREVIEW_ROUTE,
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

function isPublishedDeployStatus(status: string): boolean {
  const norm = status.trim().toLowerCase();
  return norm === 'published' || norm === 'deployment_ready';
}

/** Only a verified domain with ready SSL/HTTPS can be shown as production. */
function isVerifiedProductionDomain(domain: ProjectDomain | null): boolean {
  if (!domain || !domain.hostname) return false;
  if (domain.status !== 'active' || domain.sslStatus !== 'active') return false;
  if (domain.verified === false) return false;
  const verification = domain.verificationState;
  if (
    verification &&
    verification !== 'verified' &&
    verification !== 'active'
  ) {
    return false;
  }
  if (domain.certificateStatus && domain.certificateStatus !== 'ready') {
    return false;
  }
  if (domain.httpsStatus && domain.httpsStatus !== 'verified') {
    return false;
  }
  return true;
}

function hostnameFromUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isDeployStatusActive(status: string): boolean {
  const norm = status.trim().toLowerCase();
  return (
    norm === 'deploying' ||
    norm === 'queued' ||
    norm === 'running' ||
    norm === 'build' ||
    norm === 'building' ||
    norm === 'migration' ||
    norm === 'upload' ||
    norm === 'uploading_files' ||
    norm === 'preparing_files' ||
    norm === 'creating_vercel_project' ||
    norm === 'creating_deployment' ||
    norm === 'domain_verifying' ||
    norm === 'probe' ||
    norm === 'fixing'
  );
}

interface ProjectWorkspacePageProps {
  onNavigate: (path: string) => void;
  liveProjectId?: string | null;
  resumeJobId?: string | null;
}

export const ProjectWorkspacePage: React.FC<ProjectWorkspacePageProps> = ({
  onNavigate,
  liveProjectId = null,
  resumeJobId = null,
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
  const [designSystem, setDesignSystem] = useState<ProjectDesignSystem>(() =>
    createDefaultDesignSystem()
  );
  const [designReady, setDesignReady] = useState(!isLiveProject);
  const [designSaveState, setDesignSaveState] = useState<
    'idle' | 'applying' | 'saving' | 'saved' | 'error'
  >('idle');
  const [designSaveError, setDesignSaveError] = useState<string | null>(null);
  const [designPreviewUrl, setDesignPreviewUrl] = useState<string | null>(null);
  const [designPreviewLoading, setDesignPreviewLoading] = useState(false);
  const [aiThemeState, setAiThemeState] = useState<'idle' | 'generating'>('idle');
  const [aiThemeError, setAiThemeError] = useState<string | null>(null);
  const [designHistory, setDesignHistory] = useState<{
    past: ProjectDesignSystem[];
    future: ProjectDesignSystem[];
    projectId: string;
  }>({ past: [], future: [], projectId: '' });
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
  const [awaitingRunStart, setAwaitingRunStart] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [livePreviewState, setLivePreviewState] =
    useState<LivePreviewWorkerState>('idle');
  const [livePreviewError, setLivePreviewError] = useState<string | null>(null);
  const [liveSnapshot, setLiveSnapshot] = useState<AgentBridgeSnapshot | null>(
    null
  );
  const [sseConnectionState, setSseConnectionState] = useState<
    'connecting' | 'connected' | 'reconnecting' | 'closed'
  >('closed');
  const [sseSessionKey, setSseSessionKey] = useState(0);
  const [pendingUserMessages, setPendingUserMessages] = useState<
    Array<{ id: string; content: string; attachmentNames?: string[] }>
  >([]);
  const [isStoppingWork, setIsStoppingWork] = useState(false);
  const [stopWorkError, setStopWorkError] = useState<string | null>(null);
  const resumeAttemptedRef = useRef(false);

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
    deploymentUrl: null,
    productionUrl: null,
    canRollback: false,
    lastSuccessfulDeploymentId: null,
  });
  const [productionDomain, setProductionDomain] =
    useState<ProjectDomain | null>(null);

  const liveProjectIdRef = useRef<string | null>(liveProjectId);
  liveProjectIdRef.current = liveProjectId;
  const initializedProjectRef = useRef<string | null>(null);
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

  // Per-project design system save/preview coordination.
  const designServerRevisionRef = useRef(0);
  const designReadyRef = useRef(designReady);
  const designDirtyRef = useRef(false);
  const designSavingRef = useRef(false);
  const designSaveTimerRef = useRef<number | null>(null);
  const designPreviewTimerRef = useRef<number | null>(null);
  const designLatestRef = useRef(designSystem);
  const lastSavedDesignRef = useRef(designSystem);
  const lastDesignHistoryRef = useRef<{ key: string; at: number }>({
    key: '',
    at: 0,
  });
  designReadyRef.current = designReady;
  designLatestRef.current = designSystem;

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

  const refreshProductionDomain = useCallback(
    async (projectIdToCheck: string) => {
      if (!accessToken || !projectIdToCheck) return null;
      try {
        const domain = await getProjectDomain(accessToken, projectIdToCheck);
        // Ignore a late answer for a project the workspace already left.
        if (liveProjectIdRef.current !== projectIdToCheck) return null;
        setProductionDomain(domain);
        return domain;
      } catch {
        // Domain status may be unavailable (for example without the publish
        // entitlement). Keep the production URL hidden instead of guessing.
        return null;
      }
    },
    [accessToken]
  );

  const refreshDesignPreview = useCallback(
    async (token: string, projectId: string, design: ProjectDesignSystem) => {
      if (liveProjectIdRef.current !== projectId) return;
      setDesignPreviewLoading(true);
      try {
        const session = await createDesignPreviewSession(
          token,
          projectId,
          design
        );
        if (liveProjectIdRef.current !== projectId) return;
        setDesignPreviewUrl(session.url);
      } catch {
        if (liveProjectIdRef.current === projectId) {
          setDesignPreviewUrl(null);
        }
      } finally {
        if (liveProjectIdRef.current === projectId) {
          setDesignPreviewLoading(false);
        }
      }
    },
    []
  );

  const scheduleDesignPreview = useCallback(
    (token: string, projectId: string, design: ProjectDesignSystem) => {
      if (designPreviewTimerRef.current !== null) {
        window.clearTimeout(designPreviewTimerRef.current);
      }
      designPreviewTimerRef.current = window.setTimeout(() => {
        designPreviewTimerRef.current = null;
        void refreshDesignPreview(token, projectId, design);
      }, 120);
    },
    [refreshDesignPreview]
  );

  const flushDesignSave = useCallback(
    async (token: string, projectId: string) => {
      if (designSavingRef.current) return;
      if (!designReadyRef.current) return;
      designSavingRef.current = true;
      try {
        while (designDirtyRef.current && liveProjectIdRef.current === projectId) {
          const snapshot = designLatestRef.current;
          designDirtyRef.current = false;
          setDesignSaveState('saving');
          setDesignSaveError(null);
          try {
            const saved = await saveProjectDesignSystem(
              token,
              projectId,
              snapshot,
              designServerRevisionRef.current
            );
            if (liveProjectIdRef.current !== projectId) return;
            designServerRevisionRef.current = saved.designSystem.revision;
            lastSavedDesignRef.current = saved.designSystem;
            if (designLatestRef.current === snapshot) {
              designLatestRef.current = saved.designSystem;
              setDesignSystem(saved.designSystem);
              setDesignSaveState('saved');
            } else {
              // Newer local edits arrived during the save. Keep them and save
              // again with the revision the server just assigned.
              const nextLocal: ProjectDesignSystem = {
                ...designLatestRef.current,
                revision: saved.designSystem.revision,
                updatedAt: saved.designSystem.updatedAt,
              };
              designLatestRef.current = nextLocal;
              setDesignSystem(nextLocal);
              designDirtyRef.current = true;
            }
          } catch (err) {
            if (liveProjectIdRef.current !== projectId) return;
            if (
              err instanceof TotalumApiClientError &&
              err.errorCode === 'DESIGN_SYSTEM_REVISION_CONFLICT'
            ) {
              const details = err.errorDetails as
                | { designSystem?: { revision?: number } }
                | undefined;
              if (typeof details?.designSystem?.revision === 'number') {
                designServerRevisionRef.current = details.designSystem.revision;
              }
            }
            designDirtyRef.current = true;
            setDesignSaveState('error');
            setDesignSaveError(
              err instanceof Error
                ? err.message
                : 'Unable to save the design system.'
            );
            break;
          }
        }
      } finally {
        designSavingRef.current = false;
      }
    },
    []
  );

  const persistDesignState = useCallback(
    (next: ProjectDesignSystem) => {
      if (
        !isLiveProject ||
        !liveProjectId ||
        !accessToken ||
        !designReadyRef.current
      ) {
        return;
      }
      setDesignSaveState('applying');
      setDesignSaveError(null);
      scheduleDesignPreview(accessToken, liveProjectId, next);
      designDirtyRef.current = true;
      if (designSaveTimerRef.current !== null) {
        window.clearTimeout(designSaveTimerRef.current);
      }
      designSaveTimerRef.current = window.setTimeout(() => {
        designSaveTimerRef.current = null;
        void flushDesignSave(accessToken, liveProjectId);
      }, 500);
    },
    [isLiveProject, liveProjectId, accessToken, scheduleDesignPreview, flushDesignSave]
  );

  const applyDesignSystem = useCallback(
    (
      updater: (current: ProjectDesignSystem) => ProjectDesignSystem,
      options: { recordHistory?: boolean; historyGroup?: string } = {}
    ) => {
      if (isLiveProject && !designReadyRef.current) return;
      const prev = designLatestRef.current;
      const nextRaw = updater(prev);
      const next: ProjectDesignSystem = {
        ...nextRaw,
        version: DESIGN_SYSTEM_VERSION,
        projectId:
          isLiveProject && liveProjectId
            ? liveProjectId
            : nextRaw.projectId,
        updatedAt: new Date().toISOString(),
      };
      if (options.recordHistory !== false) {
        const now = Date.now();
        const group = options.historyGroup;
        const coalesce =
          Boolean(group) &&
          lastDesignHistoryRef.current.key === group &&
          now - lastDesignHistoryRef.current.at < 800;
        if (coalesce) {
          lastDesignHistoryRef.current = { key: group ?? '', at: now };
        } else {
          lastDesignHistoryRef.current = { key: group ?? '', at: now };
          setDesignHistory((h) => ({
            past: [...h.past.slice(-29), prev],
            future: [],
            projectId: isLiveProject && liveProjectId ? liveProjectId : h.projectId,
          }));
        }
      }
      designLatestRef.current = next;
      setDesignSystem(next);
      persistDesignState(next);
    },
    [isLiveProject, liveProjectId, persistDesignState]
  );

  // Load the saved design for the current project. Each project has its own
  // row and revision; changing projects always replaces the local editor state.
  useEffect(() => {
    if (!isLiveProject || !liveProjectId || !accessToken || isAuthLoading) {
      if (!isLiveProject) {
        const def = createDefaultDesignSystem();
        designLatestRef.current = def;
        lastSavedDesignRef.current = def;
        designServerRevisionRef.current = 0;
        designDirtyRef.current = false;
        setDesignSystem(def);
        setDesignReady(true);
        setDesignSaveState('idle');
        setDesignSaveError(null);
        setDesignPreviewUrl(null);
        setDesignHistory({ past: [], future: [], projectId: '' });
      }
      return;
    }

    let cancelled = false;
    if (designSaveTimerRef.current !== null) {
      window.clearTimeout(designSaveTimerRef.current);
      designSaveTimerRef.current = null;
    }
    if (designPreviewTimerRef.current !== null) {
      window.clearTimeout(designPreviewTimerRef.current);
      designPreviewTimerRef.current = null;
    }
    designSavingRef.current = false;
    designDirtyRef.current = false;
    designServerRevisionRef.current = 0;
    setDesignReady(false);
    setDesignSaveState('idle');
    setDesignSaveError(null);
    setAiThemeError(null);
    setAiThemeState('idle');
    setDesignPreviewUrl(null);
    setDesignHistory({ past: [], future: [], projectId: liveProjectId });
    const def = createDefaultDesignSystem(liveProjectId);
    designLatestRef.current = def;
    setDesignSystem(def);

    void getProjectDesignSystem(accessToken, liveProjectId)
      .then((res) => {
        if (cancelled) return;
        designLatestRef.current = res.designSystem;
        designServerRevisionRef.current = res.designSystem.revision;
        lastSavedDesignRef.current = res.designSystem;
        setDesignSystem(res.designSystem);
        setDesignReady(true);
        setDesignSaveState(res.ready ? 'idle' : 'error');
        if (!res.ready) {
          setDesignSaveError(
            'Apply database migration 035_project_design_systems.sql to save design changes.'
          );
        }
        scheduleDesignPreview(accessToken, liveProjectId, res.designSystem);
      })
      .catch((err) => {
        if (cancelled) return;
        const fallback = createDefaultDesignSystem(liveProjectId);
        designLatestRef.current = fallback;
        lastSavedDesignRef.current = fallback;
        setDesignSystem(fallback);
        setDesignReady(true);
        setDesignSaveState('error');
        setDesignSaveError(
          err instanceof Error ? err.message : 'Unable to load saved design.'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [isLiveProject, liveProjectId, accessToken, isAuthLoading, scheduleDesignPreview]);

  const applyBridgeSnapshot = useCallback(
    (snapshot: AgentBridgeSnapshot, opts: { probePreview?: boolean } = {}) => {
      setAwaitingRunStart(false);
      setLiveSnapshot(snapshot);
      const active = isTotalumRunActive(snapshot.state);
      const buildErr = snapshot.failure || snapshot.errorMessage || null;

      if (active) {
        codeRefreshPendingRef.current = true;
      } else if (codeRefreshPendingRef.current) {
        codeRefreshPendingRef.current = false;
        setCodeRefreshSignal((value) => value + 1);
      }

      setTimelineState((prev) => ({
        ...prev,
        status: snapshot.state,
        stage: snapshot.stage,
        message: snapshot.latestMessage ?? prev.message,
        steps: snapshot.steps,
        changedFiles: snapshot.files,
        secretsNeeded: snapshot.secretsNeeded,
        buildError: buildErr,
        creditsSpent:
          typeof snapshot.creditsSpent === 'number'
            ? snapshot.creditsSpent
            : prev.creditsSpent,
        isPolling: active,
        retryInSeconds: null,
        pollError: null,
        needsAuth: false,
      }));

      // Prune optimistic user messages once Totalum echoes them
      if (snapshot.realtimeConversation.length > 0) {
        const echoed = new Set(
          snapshot.realtimeConversation
            .filter((m) => m.author === 'user' && typeof m.message === 'string')
            .map((m) => m.message!.trim())
        );
        setPendingUserMessages((prev) =>
          prev.filter((p) => !echoed.has(p.content.trim()))
        );
      }

      const previewUrl =
        liveProject?.temporalDevelopmentProjectUrl ??
        liveProject?.previewUrl ??
        snapshot.previewUrl;

      if (previewUrl) {
        if (
          opts.probePreview ||
          (!active && snapshot.build?.ok === true) ||
          Boolean(snapshot.previewAt)
        ) {
          void probeLivePreview(snapshot.projectId, 0);
        } else if (livePreviewStateRef.current === 'idle') {
          setLivePreviewState('loading');
        }
      } else {
        setLivePreviewState(active ? 'loading' : 'idle');
      }
    },
    [
      liveProject?.previewUrl,
      liveProject?.temporalDevelopmentProjectUrl,
      probeLivePreview,
    ]
  );

  const syncLiveProjectData = useCallback(
    async (opts: { probePreview?: boolean } = {}) => {
      if (!isLiveProject || !liveProjectId || !accessToken) return null;

      try {
        const [projectData, historyData] = await Promise.all([
          getTotalumProject(accessToken, liveProjectId),
          getTotalumAgentHistory(accessToken, liveProjectId),
        ]);

        setLiveProject(projectData);
        setSelectedTier(projectData.defaultTier ?? 'auto');
        applyBridgeSnapshot(historyData.snapshot, opts);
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
        // A 404 is terminal: the project id does not resolve for this owner.
        // Leaving the timeline on its `queued` default is what produced the
        // perpetual "Building your application..." screen, so mark it failed
        // and say so plainly instead.
        const isMissing =
          err instanceof TotalumApiClientError &&
          (err.status === 404 || err.errorCode === 'PROJECT_NOT_FOUND');
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to sync build status.';
        setTimelineState((prev) => ({
          ...prev,
          ...(isMissing
            ? { status: 'error', stage: 'error', message: msg }
            : {}),
          isPolling: false,
          pollError: msg,
          needsAuth,
        }));
        if (needsAuth || isMissing) {
          setLivePreviewState('error');
          setLivePreviewError(msg);
        }
      }
      return null;
    },
    [isLiveProject, liveProjectId, accessToken, applyBridgeSnapshot]
  );

  // Initialize live project messages and data when liveProjectId changes
  useEffect(() => {
    setAwaitingRunStart(false);
    const activeProjectKey = liveProjectId ?? null;
    if (initializedProjectRef.current !== activeProjectKey) {
      initializedProjectRef.current = activeProjectKey;
      setProductionDomain(null);
      setDeployState({
        status: 'not_deployed',
        step: null,
        isDeploying: false,
        needsDestructiveConfirm: false,
        errorMessage: null,
        deploymentUrl: null,
        productionUrl: null,
        canRollback: false,
        lastSuccessfulDeploymentId: null,
      });
    }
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
          deploymentUrl: dep.deploymentUrl ?? null,
          productionUrl: dep.productionProjectUrl ?? null,
          canRollback: Boolean(dep.canRollback),
          lastSuccessfulDeploymentId: dep.lastSuccessfulDeploymentId ?? null,
        });
        if (isPublishedDeployStatus(st)) {
          void refreshProductionDomain(liveProjectId);
        }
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
    refreshProductionDomain,
  ]);

  // Real-time SSE event bridge subscription while an agent run is active
  const isRunActive = isAgentStatusActive(
    liveSnapshot?.state ?? timelineState.status
  );

  useEffect(() => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;
    if (!isRunActive && sseSessionKey === 0) return;

    const applyIncrementalEvent = (ev: AgentBridgeEvent) => {
      if (ev.type === 'status_change' || ev.type === 'done') {
        setAwaitingRunStart(false);
      }
      setLiveSnapshot((prev) => {
        if (!prev) return prev;
        const data = ev.data;
        switch (ev.type) {
          case 'status_change': {
            const nextState =
              typeof data.state === 'string' ? data.state : prev.state;
            const nextStage =
              typeof data.stage === 'string' ? data.stage : prev.stage;
            const nextRunId =
              typeof data.runId === 'string' ? data.runId : prev.runId;
            return {
              ...prev,
              state: nextState,
              stage: nextStage,
              runId: nextRunId,
              turns:
                typeof data.turns === 'number' ? data.turns : prev.turns,
              totalSteps:
                typeof data.totalSteps === 'number'
                  ? data.totalSteps
                  : prev.totalSteps,
              updatedAt: ev.timestamp,
            };
          }
          case 'message': {
            const msg = data.message as TotalumConversationMessage | undefined;
            if (!msg) return prev;
            const existing = [...prev.realtimeConversation];
            const idx = existing.findIndex(
              (m) => m.id && msg.id && m.id === msg.id
            );
            if (idx >= 0) {
              existing[idx] = msg;
            } else {
              existing.push(msg);
            }
            return {
              ...prev,
              realtimeConversation: existing,
              latestMessage:
                typeof msg.message === 'string'
                  ? msg.message
                  : prev.latestMessage,
              updatedAt: ev.timestamp,
            };
          }
          case 'step': {
            const step = data.step as TotalumProgressStep | undefined;
            if (!step) return prev;
            return {
              ...prev,
              steps: [...prev.steps, step],
              updatedAt: ev.timestamp,
            };
          }
          case 'file': {
            const files = Array.isArray(data.files)
              ? (data.files as TotalumChangedFile[])
              : prev.files;
            return { ...prev, files, updatedAt: ev.timestamp };
          }
          case 'build': {
            const nextBuild =
              (data.build as { ok?: boolean } | null | undefined) ?? prev.build;
            const nextTests =
              (data.tests as AgentBridgeSnapshot['tests'] | undefined) ??
              prev.tests;
            const nextPreviewAt =
              typeof data.previewAt === 'string'
                ? data.previewAt
                : prev.previewAt;
            if (nextBuild?.ok === true || nextPreviewAt) {
              void probeLivePreview(liveProjectId, 0);
            }
            return {
              ...prev,
              build: nextBuild,
              tests: nextTests,
              previewAt: nextPreviewAt,
              versionId:
                typeof data.versionId === 'string'
                  ? data.versionId
                  : prev.versionId,
              updatedAt: ev.timestamp,
            };
          }
          case 'done': {
            const nextState =
              typeof data.state === 'string' ? data.state : 'done';
            const nextStage =
              typeof data.stage === 'string' ? data.stage : nextState;
            const credits =
              typeof data.creditsSpent === 'number'
                ? data.creditsSpent
                : prev.creditsSpent;
            if (codeRefreshPendingRef.current) {
              codeRefreshPendingRef.current = false;
              setCodeRefreshSignal((v) => v + 1);
            }
            void probeLivePreview(liveProjectId, 0);
            return {
              ...prev,
              state: nextState,
              stage: nextStage,
              finishedAt:
                typeof data.finishedAt === 'string'
                  ? data.finishedAt
                  : prev.finishedAt,
              creditsSpent: credits,
              versionId:
                typeof data.versionId === 'string'
                  ? data.versionId
                  : prev.versionId,
              updatedAt: ev.timestamp,
            };
          }
          default:
            return prev;
        }
      });
    };

    const unsubscribe = subscribeTotalumAgentEvents({
      accessToken,
      projectId: liveProjectId,
      onSnapshot: (snap) => {
        applyBridgeSnapshot(snap);
      },
      onEvent: (ev) => {
        applyIncrementalEvent(ev);
      },
      onError: (err) => {
        setTimelineState((prev) => ({
          ...prev,
          retryInSeconds: err.retryAfterSeconds ?? null,
          pollError: err.errorMessage,
          needsAuth: err.errorCode === 'AUTH_EXPIRED',
        }));
      },
      onConnectionState: setSseConnectionState,
    });

    return () => {
      unsubscribe();
      setSseConnectionState('closed');
    };
  }, [
    isLiveProject,
    liveProjectId,
    accessToken,
    isRunActive,
    sseSessionKey,
    applyBridgeSnapshot,
    probeLivePreview,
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
            deploymentUrl: dep.deploymentUrl ?? null,
            productionUrl: dep.productionProjectUrl ?? null,
            canRollback: Boolean(dep.canRollback),
            lastSuccessfulDeploymentId: dep.lastSuccessfulDeploymentId ?? null,
          });
          if (isPublishedDeployStatus(st)) {
            void refreshProductionDomain(liveProjectId);
          }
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
  }, [
    isLiveProject,
    liveProjectId,
    accessToken,
    deployState.isDeploying,
    refreshProductionDomain,
  ]);

  // A successful deployment can wait on DNS/certificate verification. Keep
  // checking the domain so the final production URL appears only when ready.
  useEffect(() => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;
    if (!isPublishedDeployStatus(deployState.status)) return;
    if (isVerifiedProductionDomain(productionDomain)) return;

    const timer = window.setInterval(() => {
      void refreshProductionDomain(liveProjectId);
    }, DEPLOY_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [
    isLiveProject,
    liveProjectId,
    accessToken,
    deployState.status,
    productionDomain,
    refreshProductionDomain,
  ]);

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
      if (designSaveTimerRef.current !== null) {
        window.clearTimeout(designSaveTimerRef.current);
      }
      if (designPreviewTimerRef.current !== null) {
        window.clearTimeout(designPreviewTimerRef.current);
      }
    };
  }, []);

  const themeView = useMemo(() => themeViewFromDesign(designSystem), [designSystem]);
  const paletteView = useMemo(
    () => paletteViewFromDesign(designSystem),
    [designSystem]
  );
  const fontView = useMemo(() => fontViewFromDesign(designSystem), [designSystem]);
  const canUndoDesign = designHistory.past.length > 0;
  const canRedoDesign = designHistory.future.length > 0;

  const handleSelectThemePreset = useCallback(
    (theme: ThemePreset) => {
      const themeId: ThemePresetId =
        theme.id === 'structured-mono' || theme.name === 'Structured Grid'
          ? 'structured-grid'
          : (theme.id as ThemePresetId);
      lastDesignHistoryRef.current = { key: '', at: 0 };
      applyDesignSystem((current) => applyThemePresetToDesign(current, themeId));
    },
    [applyDesignSystem]
  );

  const handleSelectPalettePreset = useCallback(
    (palette: ColorPalettePreset) => {
      if (!palette || palette.id === 'custom') return;
      lastDesignHistoryRef.current = { key: '', at: 0 };
      applyDesignSystem((current) =>
        applyPalettePresetToDesign(current, palette.id)
      );
    },
    [applyDesignSystem]
  );

  const handleSelectFontPreset = useCallback(
    (font: FontPreset) => {
      lastDesignHistoryRef.current = { key: '', at: 0 };
      applyDesignSystem((current) =>
        applyFontCombinationToDesign(
          current,
          font.headingFont,
          font.bodyFont
        )
      );
    },
    [applyDesignSystem]
  );

  const canRestorePreviousPalette = useMemo(() => {
    const current = designSystem;
    return designHistory.past.some(
      (item) =>
        item.colorPalette !== current.colorPalette ||
        JSON.stringify(item.colors) !== JSON.stringify(current.colors)
    );
  }, [designHistory, designSystem]);

  const handleRestorePreviousPalette = useCallback(() => {
    const current = designLatestRef.current;
    const previous = [...designHistory.past]
      .reverse()
      .find(
        (item) =>
          item.colorPalette !== current.colorPalette ||
          JSON.stringify(item.colors) !== JSON.stringify(current.colors)
      );
    if (!previous) return;
    lastDesignHistoryRef.current = { key: '', at: 0 };
    applyDesignSystem((currentDesign) => ({
      ...currentDesign,
      colorPalette: previous.colorPalette,
      colors: { ...previous.colors },
    }));
  }, [designHistory, applyDesignSystem]);

  const handleChangeDesignColor = useCallback(
    (key: keyof DesignColors, value: string) => {
      const normalized = normalizeHexColor(value);
      if (!normalized) return;
      applyDesignSystem(
        (current) => ({
          ...current,
          colorPalette: 'custom',
          colors: { ...current.colors, [key]: normalized },
        }),
        { historyGroup: `color:${String(key)}` }
      );
    },
    [applyDesignSystem]
  );

  const handleChangeHeadingFont = useCallback(
    (family: string) => {
      lastDesignHistoryRef.current = { key: '', at: 0 };
      applyDesignSystem((current) =>
        applyFontCombinationToDesign(
          current,
          family,
          current.typography.bodyFontFamily
        )
      );
    },
    [applyDesignSystem]
  );

  const handleChangeBodyFont = useCallback(
    (family: string) => {
      lastDesignHistoryRef.current = { key: '', at: 0 };
      applyDesignSystem((current) =>
        applyFontCombinationToDesign(
          current,
          current.typography.headingFontFamily,
          family
        )
      );
    },
    [applyDesignSystem]
  );

  const handleChangeTypography = useCallback(
    (patch: Partial<ProjectDesignSystem['typography']>) => {
      applyDesignSystem(
        (current) => ({
          ...current,
          typography: { ...current.typography, ...patch },
        }),
        { historyGroup: `typography:${Object.keys(patch).join(',')}` }
      );
    },
    [applyDesignSystem]
  );

  const handleChangeLayout = useCallback(
    (patch: Partial<ProjectDesignSystem['layout']>) => {
      applyDesignSystem(
        (current) => ({
          ...current,
          layout: { ...current.layout, ...patch },
        }),
        { historyGroup: `layout:${Object.keys(patch).join(',')}` }
      );
    },
    [applyDesignSystem]
  );

  const handleUndoDesign = useCallback(() => {
    if (designHistory.past.length === 0) return;
    const prev = designHistory.past[designHistory.past.length - 1]!;
    const current = designLatestRef.current;
    const next: ProjectDesignSystem = {
      ...prev,
      projectId: current.projectId,
      updatedAt: new Date().toISOString(),
    };
    setDesignHistory({
      past: designHistory.past.slice(0, -1),
      future: [current, ...designHistory.future].slice(0, 30),
      projectId: designHistory.projectId,
    });
    lastDesignHistoryRef.current = { key: '', at: 0 };
    designLatestRef.current = next;
    setDesignSystem(next);
    persistDesignState(next);
  }, [designHistory, persistDesignState]);

  const handleRedoDesign = useCallback(() => {
    if (designHistory.future.length === 0) return;
    const nextItem = designHistory.future[0]!;
    const current = designLatestRef.current;
    const next: ProjectDesignSystem = {
      ...nextItem,
      projectId: current.projectId,
      updatedAt: new Date().toISOString(),
    };
    setDesignHistory({
      past: [...designHistory.past.slice(-29), current],
      future: designHistory.future.slice(1),
      projectId: designHistory.projectId,
    });
    lastDesignHistoryRef.current = { key: '', at: 0 };
    designLatestRef.current = next;
    setDesignSystem(next);
    persistDesignState(next);
  }, [designHistory, persistDesignState]);

  const handleResetToSavedDesign = useCallback(() => {
    if (isLiveProject && !designReadyRef.current) return;
    const saved = lastSavedDesignRef.current;
    if (designSaveTimerRef.current !== null) {
      window.clearTimeout(designSaveTimerRef.current);
      designSaveTimerRef.current = null;
    }
    designDirtyRef.current = false;
    const current = designLatestRef.current;
    const next: ProjectDesignSystem = {
      ...saved,
      projectId: current.projectId,
      updatedAt: new Date().toISOString(),
    };
    setDesignHistory((h) => ({
      past: [...h.past.slice(-29), current],
      future: [],
      projectId: h.projectId,
    }));
    designLatestRef.current = next;
    setDesignSystem(next);
    setDesignSaveError(null);
    if (isLiveProject && liveProjectId && accessToken) {
      setDesignSaveState('saved');
      scheduleDesignPreview(accessToken, liveProjectId, next);
    }
  }, [isLiveProject, liveProjectId, accessToken, scheduleDesignPreview]);

  const handleResetToInitialDesign = useCallback(() => {
    lastDesignHistoryRef.current = { key: '', at: 0 };
    applyDesignSystem((current) => {
      const initial = createDefaultDesignSystem(current.projectId);
      return { ...initial, projectId: current.projectId };
    });
  }, [applyDesignSystem]);

  const handleRetryDesignSave = useCallback(() => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;
    if (designSaveTimerRef.current !== null) {
      window.clearTimeout(designSaveTimerRef.current);
      designSaveTimerRef.current = null;
    }
    designDirtyRef.current = true;
    setDesignSaveError(null);
    void flushDesignSave(accessToken, liveProjectId);
  }, [isLiveProject, liveProjectId, accessToken, flushDesignSave]);

  const handleGenerateAiTheme = useCallback(
    async (prompt: string) => {
      if (isLiveProject && !designReadyRef.current) return;
      if (!isLiveProject || !liveProjectId || !accessToken) {
        setAiThemeError('AI theme generation is available for live projects.');
        return;
      }
      const projectId = liveProjectId;
      setAiThemeState('generating');
      setAiThemeError(null);
      try {
        const result = await generateAiDesignSystem(accessToken, projectId, prompt);
        if (liveProjectIdRef.current !== projectId) return;
        if (designSaveTimerRef.current !== null) {
          window.clearTimeout(designSaveTimerRef.current);
          designSaveTimerRef.current = null;
        }
        const prev = designLatestRef.current;
        setDesignHistory((h) => ({
          past: [...h.past.slice(-29), prev],
          future: [],
          projectId: h.projectId || projectId,
        }));
        lastDesignHistoryRef.current = { key: '', at: 0 };
        designDirtyRef.current = false;
        designServerRevisionRef.current = result.designSystem.revision;
        lastSavedDesignRef.current = result.designSystem;
        designLatestRef.current = result.designSystem;
        setDesignSystem(result.designSystem);
        setDesignSaveState('saved');
        setDesignSaveError(null);
        scheduleDesignPreview(accessToken, projectId, result.designSystem);
      } catch (err) {
        setAiThemeError(
          err instanceof Error ? err.message : 'Unable to generate the theme.'
        );
      } finally {
        if (liveProjectIdRef.current === projectId) setAiThemeState('idle');
      }
    },
    [isLiveProject, liveProjectId, accessToken, scheduleDesignPreview]
  );

  const persistPreviewSnapshot = useCallback(() => {
    if (isLiveProject) return;
    try {
      const payload = {
        themeId: themeView.id,
        paletteId: paletteView.id,
        fontId: fontView.id,
        designSystem,
        siteSettings,
      };
      window.localStorage.setItem(
        WORKSPACE_PREVIEW_STORAGE_KEY,
        JSON.stringify(payload)
      );
    } catch {
      try {
        const compactPayload = {
          themeId: themeView.id,
          paletteId: paletteView.id,
          fontId: fontView.id,
          designSystem,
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
    themeView.id,
    paletteView.id,
    fontView.id,
    designSystem,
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
    attachmentName?: string,
    attachments?: UploadedAttachment[],
    requestedMode: AgentMode = 'agent'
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

    setComposerError(null);
    setIsSendingPrompt(true);
    setAwaitingRunStart(true);

    const pendingId = `pending-user-${Date.now()}`;
    setPendingUserMessages((prev) => [
      ...prev,
      {
        id: pendingId,
        content,
        attachmentNames: attachments?.map((a) => a.fileName),
      },
    ]);
    setLeftView('conversation');

    try {
      const started = await startTotalumAgent(accessToken, liveProjectId, {
        prompt: content,
        tier: selectedTier,
        mode: requestedMode,
        attachmentIds: attachments?.map((a) => a.id),
        operationId: generationOperationId(
          null,
          `${liveProjectId}:${content}`
        ),
      });

      clearGenerationOperationId();

      codeRefreshPendingRef.current = true;
      pollingStartRef.current = Date.now();
      setTimelineState((prev) => ({
        ...prev,
        status: started.status || 'init',
        stage: 'queued',
        message: null,
        buildError: null,
        isPolling: true,
        pollingTimedOut: false,
        pollError: null,
      }));
      setSseSessionKey((k) => k + 1);
    } catch (err) {
      setAwaitingRunStart(false);
      setPendingUserMessages((prev) => prev.filter((p) => p.id !== pendingId));
      if (
        err instanceof TotalumApiClientError &&
        err.status > 0 &&
        err.status < 500
      ) {
        clearGenerationOperationId();
      }
      const msg =
        err instanceof Error ? err.message : 'Unable to send prompt to agent.';
      setComposerError(msg);
    } finally {
      setIsSendingPrompt(false);
    }
  };

  const billingPause = liveSnapshot?.billingPause;

  // Mavly Runner dismissal state: closing the mini-game hides it for the
  // remainder of the current generation run (never auto-reopens within a run).
  const [runnerDismissed, setRunnerDismissed] = useState(false);
  const runnerRunKeyRef = useRef<string | null>(null);
  const runnerVisible =
    isLiveProject &&
    leftView === 'conversation' &&
    (isSendingPrompt ||
      awaitingRunStart ||
      (isTotalumRunActive(liveSnapshot?.state) &&
        !liveSnapshot?.failure &&
        !liveSnapshot?.errorMessage &&
        billingPause?.state !== 'paused_insufficient_credits'));
  const runnerRunKey = runnerVisible
    ? `${liveProjectId ?? 'none'}:${isSendingPrompt ? 'sending' : awaitingRunStart ? 'awaiting' : 'active'}`
    : null;
  if (runnerRunKey === null) {
    runnerRunKeyRef.current = null;
  } else if (runnerRunKeyRef.current !== runnerRunKey) {
    runnerRunKeyRef.current = runnerRunKey;
    setRunnerDismissed(false);
  }
  const handleDismissRunner = useCallback(() => {
    setRunnerDismissed(true);
  }, []);
  const showCreditExhaustionModal =
    Boolean(isLiveProject && liveProjectId) &&
    billingPause?.state === 'paused_insufficient_credits';

  const handleBuyCredits = () => {
    const jobId = billingPause?.jobId ?? resumeJobId;
    if (!jobId || !liveProjectId) return;
    onNavigate(
      `/dashboard/pricing?resumeJob=${encodeURIComponent(
        jobId
      )}&project=${encodeURIComponent(liveProjectId)}`
    );
  };

  const handleStopWork = async () => {
    if (!accessToken || !liveProjectId || !billingPause) return;
    setIsStoppingWork(true);
    setStopWorkError(null);
    try {
      await stopTotalumAgentJob(
        accessToken,
        liveProjectId,
        billingPause.operationId
      );
      setAwaitingRunStart(false);
      setLiveSnapshot((prev) =>
        prev
          ? {
              ...prev,
              state: 'cancelled',
              stage: 'cancelled',
              errorMessage: null,
              failure: null,
              billingPause: {
                ...billingPause,
                state: 'cancelled',
                cancelledAt: new Date().toISOString(),
              },
            }
          : prev
      );
      setTimelineState((prev) => ({
        ...prev,
        status: 'cancelled',
        stage: 'cancelled',
        buildError: null,
        message: 'Stopped. Your files and conversation are saved.',
        isPolling: false,
      }));
      setPendingUserMessages([]);
      setComposerError(null);
    } catch (err) {
      setStopWorkError(
        err instanceof Error
          ? err.message
          : 'Unable to stop the job. Please try again.'
      );
    } finally {
      setIsStoppingWork(false);
    }
  };

  // Resume Work from the credit purchase page arrives with resumeJob. The
  // server validates the saved checkpoint and available credits atomically.
  useEffect(() => {
    if (
      !isLiveProject ||
      !liveProjectId ||
      !accessToken ||
      !resumeJobId ||
      resumeAttemptedRef.current
    ) {
      return;
    }
    resumeAttemptedRef.current = true;
    let cancelled = false;
    setIsSendingPrompt(true);
    setComposerError(null);
    void (async () => {
      try {
        const started = await startTotalumAgent(accessToken, liveProjectId, {
          prompt: '',
          tier: selectedTier,
          mode: 'agent',
          operationId: resumeJobId,
          resume: true,
        });
        if (cancelled) return;
        pollingStartRef.current = Date.now();
        setTimelineState((prev) => ({
          ...prev,
          status: started.status || 'resume_pending',
          stage: 'starting',
          buildError: null,
          isPolling: true,
          pollingTimedOut: false,
          pollError: null,
        }));
        setSseSessionKey((k) => k + 1);
        void syncLiveProjectData({ probePreview: true });
      } catch (err) {
        resumeAttemptedRef.current = false;
        if (cancelled) return;
        if (
          err instanceof TotalumApiClientError &&
          err.errorCode === 'INSUFFICIENT_CREDITS'
        ) {
          // Keep the saved checkpoint visible and show the out-of-credits modal.
          void syncLiveProjectData();
        } else {
          setComposerError(
            err instanceof Error
              ? err.message
              : 'Unable to resume the saved job. Please try again.'
          );
        }
      } finally {
        if (!cancelled) setIsSendingPrompt(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    accessToken,
    isLiveProject,
    liveProjectId,
    resumeJobId,
    selectedTier,
    syncLiveProjectData,
  ]);

  const handleTriggerDeploy = async (confirmDestructive = false) => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;

    setDeployState((prev) => ({
      ...prev,
      status: 'queued',
      step: null,
      isDeploying: true,
      needsDestructiveConfirm: false,
      errorMessage: null,
      productionUrl: null,
    }));

    try {
      const started = await deployTotalumProject(
        accessToken,
        liveProjectId,
        confirmDestructive
      );
      setDeployState({
        status: started.status || 'building',
        step: started.step ?? null,
        isDeploying: true,
        needsDestructiveConfirm: false,
        errorMessage: null,
        deploymentUrl: started.deploymentUrl ?? null,
        productionUrl: started.productionProjectUrl ?? null,
        canRollback: false,
        lastSuccessfulDeploymentId: null,
      });
      if (isPublishedDeployStatus(started.status || '')) {
        void refreshProductionDomain(liveProjectId);
      }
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
        deploymentUrl: dep.deploymentUrl ?? null,
        productionUrl: dep.productionProjectUrl ?? null,
        canRollback: Boolean(dep.canRollback),
        lastSuccessfulDeploymentId: dep.lastSuccessfulDeploymentId ?? null,
      });
      if (isPublishedDeployStatus(st)) {
        await refreshProductionDomain(liveProjectId);
      }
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

  const handleRollbackDeploy = async () => {
    if (!isLiveProject || !liveProjectId || !accessToken) return;
    const target = deployState.lastSuccessfulDeploymentId;
    if (!target) {
      setDeployState((prev) => ({
        ...prev,
        errorMessage: 'There is no previous successful deployment to restore.',
      }));
      return;
    }
    setDeployState((prev) => ({
      ...prev,
      isDeploying: true,
      errorMessage: null,
    }));
    try {
      const restored = await rollbackTotalumDeployment(
        accessToken,
        liveProjectId,
        target
      );
      setDeployState((prev) => ({
        ...prev,
        status: restored.status || 'published',
        step: restored.step ?? 'rollback',
        isDeploying: false,
        canRollback: false,
        errorMessage: null,
        productionUrl: restored.productionProjectUrl ?? prev.productionUrl ?? null,
      }));
      void refreshProductionDomain(liveProjectId);
      if (restored.productionProjectUrl) {
        setLiveProject((prev) =>
          prev
            ? {
                ...prev,
                productionUrl: restored.productionProjectUrl ?? prev.productionUrl,
                productionProjectUrl:
                  restored.productionProjectUrl ?? prev.productionProjectUrl,
              }
            : prev
        );
      }
    } catch (err) {
      setDeployState((prev) => ({
        ...prev,
        isDeploying: false,
        errorMessage:
          err instanceof Error ? err.message : 'Unable to restore the deployment.',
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
    const def = createDefaultDesignSystem();
    designLatestRef.current = def;
    lastSavedDesignRef.current = def;
    lastDesignHistoryRef.current = { key: '', at: 0 };
    setDesignHistory({ past: [], future: [], projectId: '' });
    setDesignSystem(def);
    setDesignSaveState('idle');
    setDesignSaveError(null);
    setAiThemeError(null);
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

  const uiMessages = useMemo(
    () =>
      isLiveProject
        ? adaptTotalumSnapshotToUIMessages(liveSnapshot, pendingUserMessages)
        : [],
    [isLiveProject, liveSnapshot, pendingUserMessages]
  );

  const chatStatus = useMemo(
    () => mapSnapshotToChatStatus(liveSnapshot, isSendingPrompt),
    [liveSnapshot, isSendingPrompt]
  );

  const isStyleOpen = leftView === 'style';
  const livePreviewUrl =
    liveProject?.temporalDevelopmentProjectUrl ?? liveProject?.previewUrl ?? null;
  // A production URL exists only when the backend confirms a published Vercel
  // deployment, the assigned domain is verified and SSL/HTTPS is ready, and
  // the backend returns that same verified host as the production URL.
  const confirmedProductionUrl = (() => {
    if (
      !isLiveProject ||
      !isPublishedDeployStatus(deployState.status) ||
      !productionDomain ||
      !isVerifiedProductionDomain(productionDomain)
    ) {
      return null;
    }
    const verifiedHost = productionDomain.hostname.trim().toLowerCase();
    const backendUrl = deployState.productionUrl ?? null;
    const backendHost = hostnameFromUrl(backendUrl);
    if (!backendUrl || !backendHost || backendHost !== verifiedHost) {
      return null;
    }
    if (
      backendHost === 'totalum-project.com' ||
      backendHost.endsWith('.totalum-project.com')
    ) {
      return null;
    }
    return backendUrl;
  })();
  const liveProductionUrl = confirmedProductionUrl;
  const dashboardProject = useMemo(
    () =>
      liveProject
        ? {
            ...liveProject,
            productionUrl: confirmedProductionUrl,
            productionProjectUrl: confirmedProductionUrl,
          }
        : null,
    [liveProject, confirmedProductionUrl]
  );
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
        onRollbackDeploy={
          isLiveProject ? () => void handleRollbackDeploy() : undefined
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
              <div className="flex min-h-0 w-full flex-1 flex-col">
                {/* Additive waiting surface: only while a real run is queued,
                    provisioning or starting. Hands over to AgentChat below
                    as soon as real activity exists. */}
                <TotalumWaitingExperience
                  snapshot={liveSnapshot}
                  isSubmitting={isSendingPrompt}
                />
                <WorkspaceConversation
                messages={messages}
                selectedPalette={paletteView}
                onSelectPalette={handleSelectPalettePreset}
                activePreviewPage={activePreviewPage}
                onSelectPreviewPage={handleSelectPreviewPageFromConversation}
                isLiveProject={isLiveProject}
                uiMessages={uiMessages}
                chatStatus={chatStatus}
                liveSnapshot={liveSnapshot}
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
                  setSseSessionKey((k) => k + 1);
                  void syncLiveProjectData({ probePreview: true });
                }}
                onNavigateLogin={() => onNavigate('/login')}
                  onOpenSampleWorkspace={() => onNavigate('/projectworkspace')}
                />
              </div>
            ) : (
              <WorkspaceStylePanel
                subScreen={styleSubScreen}
                onChangeSubScreen={setStyleSubScreen}
                onCloseStylePanel={handleCloseStylePanel}
                selectedTheme={themeView}
                onSelectTheme={handleSelectThemePreset}
                selectedPalette={paletteView}
                onSelectPalette={handleSelectPalettePreset}
                selectedFont={fontView}
                onSelectFont={handleSelectFontPreset}
                designSystem={designSystem}
                designReady={designReady}
                onChangeColor={handleChangeDesignColor}
                onChangeHeadingFont={handleChangeHeadingFont}
                onChangeBodyFont={handleChangeBodyFont}
                onChangeTypography={handleChangeTypography}
                onChangeLayout={handleChangeLayout}
                saveState={designSaveState}
                saveError={designSaveError}
                onRetrySave={handleRetryDesignSave}
                canUndo={canUndoDesign}
                canRedo={canRedoDesign}
                onUndo={handleUndoDesign}
                onRedo={handleRedoDesign}
                onResetSaved={handleResetToSavedDesign}
                onResetInitial={handleResetToInitialDesign}
                onRestorePreviousPalette={handleRestorePreviousPalette}
                canRestorePreviousPalette={canRestorePreviousPalette}
                isLiveProject={isLiveProject}
                aiThemeState={aiThemeState}
                aiThemeError={aiThemeError}
                onGenerateAiTheme={handleGenerateAiTheme}
                onDismissAiError={() => setAiThemeError(null)}
              />
            )}

            {/* Agent activity sits directly above the Ask Mavly composer. */}
            {isLiveProject && leftView === 'conversation' && (
              <WorkspaceAgentStatusBar
                stageLabel={formatTotalumStage(
                  liveSnapshot?.stage ?? timelineState.stage
                )}
                runActive={isTotalumRunActive(liveSnapshot?.state)}
                sseConnectionState={sseConnectionState}
                creditsSpent={liveSnapshot?.creditsSpent ?? null}
                onRefresh={() =>
                  void syncLiveProjectData({ probePreview: true })
                }
              />
            )}

            {/* Optional Mavly Runner mini-game shown only while generation is actively running */}
            {runnerVisible && !runnerDismissed && (
              <MavlyRunnerPanel onClose={handleDismissRunner} />
            )}

            {/* Persistent Bottom AI Composer */}
            <WorkspaceComposer
              onSendMessage={handleSendMessage}
              isSending={isLiveProject ? isSendingPrompt : false}
              submitError={isLiveProject ? composerError : null}
              onDismissError={() => setComposerError(null)}
              isLiveProject={isLiveProject}
              liveProjectId={liveProjectId}
              accessToken={accessToken}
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
              theme={themeView}
              palette={paletteView}
              font={fontView}
              siteSettings={siteSettings}
              refreshCount={refreshCount}
              isLiveProject={isLiveProject}
              livePreviewUrl={
                isLiveProject ? (designPreviewUrl ?? livePreviewUrl) : livePreviewUrl
              }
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
              project={dashboardProject}
              productionUrl={liveProductionUrl}
              onRefreshProject={handleRefreshLiveProject}
              codeRefreshSignal={codeRefreshSignal}
              agentRunning={isSendingPrompt || timelineState.isPolling}
            />
          </motion.div>
        </main>
      </div>

      <CreditExhaustionModal
        open={showCreditExhaustionModal}
        availableCredits={billingPause?.availableCredits ?? '0'}
        isStopping={isStoppingWork}
        stopError={stopWorkError}
        onBuyCredits={handleBuyCredits}
        onStopWork={() => void handleStopWork()}
      />
    </div>
  );
};
