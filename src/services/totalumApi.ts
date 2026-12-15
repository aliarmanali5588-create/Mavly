export const TOTALUM_AGENT_TIERS = ['auto', 'cheap', 'normal', 'expensive'] as const;
export type AgentTier = (typeof TOTALUM_AGENT_TIERS)[number];

export const AGENT_TIER_OPTIONS: ReadonlyArray<{
  id: AgentTier;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    id: 'auto',
    label: 'Auto',
    shortLabel: 'Auto',
    hint: 'Balanced quality and speed (Default)',
  },
  {
    id: 'cheap',
    label: 'Fast',
    shortLabel: 'Fast',
    hint: 'Lightweight edits and lowest credit use',
  },
  {
    id: 'normal',
    label: 'Standard',
    shortLabel: 'Standard',
    hint: 'Reliable multi-file implementation',
  },
  {
    id: 'expensive',
    label: 'Pro',
    shortLabel: 'Pro',
    hint: 'Complex logic and architecture',
  },
];

export interface TotalumCreditLimits {
  maxDevelopmentCreditsPerMonth: number | null;
  maxInfrastructureCreditsPerMonth: number | null;
}

export interface TotalumDeploymentSummary {
  createdAt?: string;
  status?: 'deploying' | 'success' | 'error' | string;
  versionId?: string | null;
}

export interface TotalumPreviewSummary {
  url?: string | null;
  token8?: string | null;
  status?: 'live' | 'deploying' | 'failed' | 'parked' | 'none' | string;
  deployState?: string | null;
}

export interface TotalumMultiPromptState {
  status?: 'executing' | 'paused' | 'done' | 'cancelled' | string;
  totalPrompts?: number;
  currentPromptIndex?: number;
  prompts?: Array<{ order?: number; prompt?: string; status?: string }>;
  startedAt?: string;
  updatedAt?: string;
}

export interface TotalumProjectSummary {
  id: string;
  projectId: string;
  requestedProjectId?: string | null;
  ownerEmail: string;
  label: string;
  description?: string | null;
  defaultTier: AgentTier;
  creditLimits: TotalumCreditLimits;
  /** Totalum's canonical field. */
  agentProcessStatus?: string;
  /** Compatibility alias derived from agentProcessStatus. */
  agentStatus: string;
  agentServerStatus?: string | null;
  previewUrl: string | null;
  productionUrl: string | null;
  temporalDevelopmentProjectUrl?: string | null;
  productionProjectUrl?: string | null;
  deploymentStatus: string;
  deployment?: TotalumDeploymentSummary | null;
  preview?: TotalumPreviewSummary | null;
  previewImageUrl?: string | null;
  lastBuildError?: string | null;
  state?: string | null;
  pausedAt?: string | null;
  totalCreditsSpent?: number | null;
  currentRun?: {
    id?: string;
    state?: string;
    startedAt?: string;
    promptPreview?: string;
  } | null;
  multiPrompt?: TotalumMultiPromptState | null;
  engineVersion?: string;
  liveHostSuffix?: string | null;
  dataResidency?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TotalumProgressStep {
  at?: string;
  kind?: string;
  file?: string;
  task?: string;
  ok?: boolean;
  added?: number;
  removed?: number;
  // Compatibility fields used by the timeline card.
  id?: string;
  title?: string;
  message?: string;
  label?: string;
  status?: string;
  timestamp?: string;
}

export interface TotalumChangedFile {
  path: string;
  change?: 'create' | 'edit' | 'delete' | string;
  added?: number;
  removed?: number;
  // Compatibility aliases.
  action?: 'create' | 'edit' | 'delete' | 'update' | string;
  linesAdded?: number;
  linesRemoved?: number;
}

export interface TotalumSecretNeeded {
  key?: string;
  name?: string;
  description?: string;
}

export interface TotalumConversationMessage {
  id?: string;
  author?: 'user' | 'agent' | string;
  message?: string;
  messageType?: string;
  createdAt?: string;
  versionId?: string;
  secretKeysNeeded?: Record<
    string,
    { isProvided?: boolean; description?: string }
  >;
  files?: Array<{ name?: string; url?: string }>;
  autoMode?: boolean;
  modelUsed?: AgentTier | string;
}

export interface TotalumAgentStatusData {
  projectId?: string;
  status?: string;
  startedAt?: string | null;
  runId?: string;
  realtimeConversation?: TotalumConversationMessage[];
  creditsSpent?: number;
  expectedMinutes?: number | null;
  expectedFinishAt?: string | null;
  multiPrompt?: TotalumMultiPromptState | null;
  latestMessage?: string | null;
  errorMessage?: string | null;
  secretsNeeded?: TotalumSecretNeeded[];
}

export interface TotalumAgentProgressData {
  runId?: string;
  /** Totalum's run state (queued, provisioning, running, finishing, done…). */
  state?: string;
  /** Compatibility alias of `state`. */
  status?: string;
  stage?: string;
  startedAt?: string;
  finishedAt?: string;
  turns?: number;
  steps?: TotalumProgressStep[];
  totalSteps?: number;
  files?: TotalumChangedFile[];
  counts?: {
    reads?: number;
    searches?: number;
    edits?: number;
    commands?: number;
    failedCommands?: number;
  };
  build?: { ok?: boolean } | null;
  tests?: { runs?: number; failed?: number; failedFlows?: string[] } | null;
  versionId?: string;
  failure?: string;
  creditsSpent?: number;
  previewAt?: string;
}

export interface TotalumDeploymentStatusData {
  status?: string;
  createdAt?: string | null;
  deploymentId?: string;
  step?: string;
  progress?: {
    stage?: string;
    failedStage?: string;
    fixAttempt?: number;
    fixAttempts?: number;
  };
  errorDetails?: {
    stage?: string;
    title?: string;
    message?: string;
    logExcerpt?: string;
    versionId?: string;
    fixSummary?: string;
    at?: string;
  };
  liveUrl?: string | null;
  productionProjectUrl?: string | null;
  deploymentUrl?: string | null;
  errorMessage?: string;
  isDeploying?: boolean;
  canRollback?: boolean;
  lastSuccessfulDeploymentId?: string | null;
}

export class TotalumApiClientError extends Error {
  readonly status: number;
  readonly errorCode: string;
  readonly errorDetails?: unknown;
  readonly retryAfterSeconds: number | null;

  constructor(
    message: string,
    options: {
      status: number;
      errorCode: string;
      errorDetails?: unknown;
      retryAfterSeconds?: number | null;
    }
  ) {
    super(message);
    this.name = 'TotalumApiClientError';
    this.status = options.status;
    this.errorCode = options.errorCode;
    this.errorDetails = options.errorDetails;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
  }
}

export async function requestTotalumApi<T>(
  path: string,
  accessToken: string | null,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    timeoutMs?: number;
    /** Keep a documented `data: null` answer instead of returning `{}`. */
    allowNull?: boolean;
  } = {}
): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 28000;
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const response = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body:
        options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const retryAfterHeader = response.headers.get('retry-after');
    const retryAfterSeconds =
      retryAfterHeader && Number.isFinite(Number(retryAfterHeader))
        ? Math.max(1, Math.ceil(Number(retryAfterHeader)))
        : null;

    let payload: {
      errors?: {
        errorCode?: string;
        errorMessage?: string;
        errorDetails?: unknown;
      } | null;
      data?: T | null;
    } | null = null;

    try {
      payload = (await response.json()) as {
        errors?: {
          errorCode?: string;
          errorMessage?: string;
          errorDetails?: unknown;
        } | null;
        data?: T | null;
      };
    } catch {
      payload = null;
    }

    if (!response.ok || (payload && payload.errors)) {
      const code = payload?.errors?.errorCode ?? `HTTP_${response.status}`;
      const message =
        payload?.errors?.errorMessage ??
        `Request failed with status ${response.status}.`;

      if (code === 'ACCOUNT_SUSPENDED') {
        const details = payload?.errors?.errorDetails as
          | { reason?: unknown }
          | undefined;
        window.dispatchEvent(
          new CustomEvent('mavly:account-suspended', {
            detail: {
              reason:
                typeof details?.reason === 'string' ? details.reason : null,
            },
          })
        );
      }

      throw new TotalumApiClientError(message, {
        status: response.status,
        errorCode: code,
        errorDetails: payload?.errors?.errorDetails,
        retryAfterSeconds,
      });
    }

    const data = payload?.data ?? null;
    if (data === null && options.allowNull) return null as T;
    return (data ?? ({} as T)) as T;
  } catch (err) {
    if (err instanceof TotalumApiClientError) {
      throw err;
    }
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new TotalumApiClientError(
      isAbort
        ? 'Request timed out. Please try again.'
        : 'Unable to connect to the Mavly server.',
      {
        status: isAbort ? 504 : 0,
        errorCode: isAbort ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
      }
    );
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export function checkTotalumHealth() {
  return requestTotalumApi<{
    hmacReady: boolean;
    totalumConfigured: boolean;
    supabaseConfigured: boolean;
    ready: boolean;
  }>('/api/totalum/health', null);
}

export async function listTotalumProjects(
  accessToken: string
): Promise<TotalumProjectSummary[]> {
  const res = await requestTotalumApi<{ projects: TotalumProjectSummary[] }>(
    '/api/totalum/projects',
    accessToken
  );
  return Array.isArray(res.projects) ? res.projects : [];
}

export function launchTotalumProject(
  accessToken: string,
  payload: {
    prompt: string;
    label?: string;
    description?: string;
    tier?: AgentTier;
    /** Stable idempotency key for reserve + submit + settle. */
    operationId?: string;
  }
) {
  return requestTotalumApi<{
    project: TotalumProjectSummary;
    projectId: string;
    requestedProjectId?: string;
    label: string;
    agent: {
      started: boolean;
      status: string | null;
      runId: string | null;
      expectedMinutes: number | null;
      warnings?: string[];
    };
    agentRunId: string | null;
    tier: AgentTier;
    creditLimits: TotalumCreditLimits;
  }>('/api/totalum/projects/launch', accessToken, {
    method: 'POST',
    body: payload,
    timeoutMs: 32000,
  });
}

export function getTotalumProject(accessToken: string, projectId: string) {
  return requestTotalumApi<TotalumProjectSummary>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}`,
    accessToken
  );
}

export function renameTotalumProject(
  accessToken: string,
  projectId: string,
  label: string
) {
  return requestTotalumApi<TotalumProjectSummary>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}`,
    accessToken,
    {
      method: 'PATCH',
      body: { label },
    }
  );
}

export type AgentMode = 'agent' | 'plan';

export interface UploadedAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

export interface AgentBridgeSnapshot {
  projectId: string;
  runId: string | null;
  state: string;
  stage: string;
  startedAt: string | null;
  finishedAt: string | null;
  turns: number | null;
  steps: TotalumProgressStep[];
  totalSteps: number | null;
  files: TotalumChangedFile[];
  counts: {
    reads?: number;
    searches?: number;
    edits?: number;
    commands?: number;
    failedCommands?: number;
  } | null;
  build: { ok?: boolean } | null;
  tests: { runs?: number; failed?: number; failedFlows?: string[] } | null;
  versionId: string | null;
  failure: string | null;
  creditsSpent: number | null;
  previewAt: string | null;
  realtimeConversation: TotalumConversationMessage[];
  secretsNeeded: TotalumSecretNeeded[];
  latestMessage: string | null;
  errorMessage: string | null;
  previewUrl: string | null;
  updatedAt: string;
  billingPause?: {
    jobId: string;
    operationId: string;
    state: 'paused_insufficient_credits' | 'resume_pending' | 'cancelled';
    availableCredits: string;
    requiredCredits?: string;
    reason: string;
    checkpointedAt: string | null;
    pausedAt?: string | null;
    cancelledAt?: string | null;
    hasCheckpoint: boolean;
    checkpoint?: Record<string, unknown>;
  };
}

export interface AgentBridgeEvent {
  seq: number;
  type:
    | 'snapshot'
    | 'status_change'
    | 'message'
    | 'step'
    | 'file'
    | 'build'
    | 'error'
    | 'done';
  projectId: string;
  runId: string | null;
  timestamp: string;
  data: Record<string, unknown>;
}

export function startTotalumAgent(
  accessToken: string,
  projectId: string,
  payload: {
    prompt: string;
    tier?: AgentTier;
    mode?: AgentMode;
    attachmentIds?: string[];
    /** Stable idempotency key for reserve + submit + settle. */
    operationId?: string;
    /** Continue a paused job from its saved checkpoint. */
    resume?: boolean;
  }
) {
  return requestTotalumApi<{
    runId?: string;
    agentRunId?: string;
    status?: string;
    tier: AgentTier;
    mode?: AgentMode;
    attachments?: UploadedAttachment[];
  }>(`/api/totalum/projects/${encodeURIComponent(projectId)}/agent/start`, accessToken, {
    method: 'POST',
    body: payload,
  });
}

/** Checkpoints the latest remote snapshot and pauses the job for credits. */
export function pauseTotalumAgentJob(
  accessToken: string,
  projectId: string,
  operationId?: string
) {
  return requestTotalumApi<{
    jobId: string;
    operationId: string;
    projectId: string;
    state: string;
    availableCredits: string;
    requiredCredits?: string;
    checkpointedAt: string | null;
    duplicate: boolean;
  }>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/agent/pause`,
    accessToken,
    { method: 'POST', body: { operationId } }
  );
}

/** Stops a paused or active job without deleting the project or files. */
export function stopTotalumAgentJob(
  accessToken: string,
  projectId: string,
  operationId?: string
) {
  return requestTotalumApi<{
    jobId: string;
    operationId: string;
    projectId: string;
    state: string;
    cancelledAt: string | null;
    checkpointPreserved: boolean;
    projectPreserved: boolean;
    duplicate: boolean;
  }>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/agent/job/stop`,
    accessToken,
    { method: 'POST', body: { operationId } }
  );
}

export function uploadTotalumAttachment(
  accessToken: string,
  projectId: string,
  payload: {
    fileName: string;
    mimeType: string;
    contentBase64: string;
  }
) {
  return requestTotalumApi<UploadedAttachment>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/attachments`,
    accessToken,
    {
      method: 'POST',
      body: payload,
      timeoutMs: 30000,
    }
  );
}

export function deleteTotalumAttachment(
  accessToken: string,
  projectId: string,
  attachmentId: string
) {
  return requestTotalumApi<{ deleted: boolean }>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(attachmentId)}`,
    accessToken,
    { method: 'DELETE' }
  );
}

export function getTotalumAgentHistory(
  accessToken: string,
  projectId: string,
  afterSeq = 0
) {
  const qs = afterSeq > 0 ? `?afterSeq=${afterSeq}` : '';
  return requestTotalumApi<{
    snapshot: AgentBridgeSnapshot;
    events: AgentBridgeEvent[];
    stale: boolean;
  }>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/agent/history${qs}`,
    accessToken
  );
}

export interface SubscribeAgentEventsOptions {
  accessToken: string;
  projectId: string;
  onSnapshot: (snapshot: AgentBridgeSnapshot) => void;
  onEvent: (event: AgentBridgeEvent) => void;
  onError?: (err: {
    errorCode: string;
    errorMessage: string;
    retryAfterSeconds?: number | null;
  }) => void;
  onConnectionState?: (state: 'connecting' | 'connected' | 'reconnecting' | 'closed') => void;
}

/**
 * Authenticated SSE stream client using fetch() + ReadableStream so Supabase JWT
 * stays in the Authorization header. Handles reconnection with Last-Event-ID,
 * duplicate sequence filtering, and tab visibility resyncs.
 */
export function subscribeTotalumAgentEvents(
  options: SubscribeAgentEventsOptions
): () => void {
  let disposed = false;
  let lastSeq = 0;
  let retryAttempt = 0;
  let controller: AbortController | null = null;
  let reconnectTimer: number | null = null;

  const clearReconnect = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const scheduleReconnect = (delayMs?: number) => {
    if (disposed) return;
    clearReconnect();
    const backoff =
      delayMs ?? Math.min(30000, 1500 * Math.pow(2, Math.min(retryAttempt, 4)));
    retryAttempt += 1;
    options.onConnectionState?.('reconnecting');
    reconnectTimer = window.setTimeout(() => {
      if (!disposed) void connect();
    }, backoff);
  };

  const handleVisibility = () => {
    if (disposed || document.visibilityState !== 'visible') return;
    // Fetch latest state immediately when returning to the tab
    void getTotalumAgentHistory(options.accessToken, options.projectId, lastSeq)
      .then((res) => {
        if (disposed) return;
        options.onSnapshot(res.snapshot);
        for (const ev of res.events) {
          if (ev.seq > lastSeq) {
            lastSeq = ev.seq;
            options.onEvent(ev);
          }
        }
      })
      .catch(() => {
        // Reconnect loop handles transient errors
      });
  };

  document.addEventListener('visibilitychange', handleVisibility);

  const connect = async () => {
    if (disposed) return;
    controller?.abort();
    controller = new AbortController();
    options.onConnectionState?.(retryAttempt > 0 ? 'reconnecting' : 'connecting');

    try {
      const qs = lastSeq > 0 ? `?afterSeq=${lastSeq}` : '';
      const response = await fetch(
        `/api/totalum/projects/${encodeURIComponent(options.projectId)}/agent/events${qs}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${options.accessToken}`,
            Accept: 'text/event-stream',
            ...(lastSeq > 0 ? { 'Last-Event-ID': String(lastSeq) } : {}),
          },
          signal: controller.signal,
        }
      );

      if (!response.ok || !response.body) {
        if (response.status === 401 || response.status === 403) {
          options.onError?.({
            errorCode: 'AUTH_EXPIRED',
            errorMessage: 'Session expired. Please sign in again.',
          });
          options.onConnectionState?.('closed');
          return;
        }
        throw new Error(`SSE HTTP ${response.status}`);
      }

      retryAttempt = 0;
      options.onConnectionState?.('connected');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!disposed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const rawBlock = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');

          if (!rawBlock.trim() || rawBlock.startsWith(':')) continue;

          let eventName = 'message';
          let eventId: number | null = null;
          const dataLines: string[] = [];

          for (const line of rawBlock.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('id:')) {
              const parsedId = Number(line.slice(3).trim());
              if (Number.isInteger(parsedId) && parsedId > 0) {
                eventId = parsedId;
              }
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (dataLines.length === 0) continue;
          const payloadStr = dataLines.join('\n');
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(payloadStr) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (eventId !== null) {
            if (eventId <= lastSeq) {
              continue; // Deduplicate already-processed event
            }
            lastSeq = eventId;
          }

          if (eventName === 'snapshot' && parsed.snapshot) {
            options.onSnapshot(parsed.snapshot as AgentBridgeSnapshot);
          } else if (eventName === 'credit') {
            // Same SSE connection, separate credit event. Notify the credit
            // widget without opening a second stream.
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('mavly:credits-updated', { detail: parsed })
              );
            }
          } else if (eventName === 'error') {
            options.onError?.({
              errorCode:
                typeof parsed.errorCode === 'string'
                  ? parsed.errorCode
                  : 'AGENT_ERROR',
              errorMessage:
                typeof parsed.errorMessage === 'string'
                  ? parsed.errorMessage
                  : 'Agent stream error.',
              retryAfterSeconds:
                typeof parsed.retryAfterSeconds === 'number'
                  ? parsed.retryAfterSeconds
                  : null,
            });
          } else if (
            typeof parsed.seq === 'number' &&
            typeof parsed.type === 'string'
          ) {
            options.onEvent(parsed as unknown as AgentBridgeEvent);
          }
        }
      }

      // Stream ended cleanly (e.g. terminal state reached)
      if (!disposed) {
        options.onConnectionState?.('closed');
      }
    } catch (err) {
      if (disposed) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      scheduleReconnect();
    }
  };

  void connect();

  return () => {
    disposed = true;
    clearReconnect();
    document.removeEventListener('visibilitychange', handleVisibility);
    controller?.abort();
  };
}

export function getTotalumAgentStatus(
  accessToken: string,
  projectId: string
) {
  return requestTotalumApi<TotalumAgentStatusData>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/agent/status`,
    accessToken
  );
}

export function getTotalumAgentProgress(
  accessToken: string,
  projectId: string
) {
  return requestTotalumApi<TotalumAgentProgressData>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/agent/progress`,
    accessToken
  );
}

export function getTotalumPreviewStatus(accessToken: string, projectId: string) {
  return requestTotalumApi<{
    status: 'ready' | 'updating' | 'unavailable';
    httpStatus: number | null;
  }>(`/api/totalum/projects/${encodeURIComponent(projectId)}/preview-status`, accessToken);
}

export function deployTotalumProject(
  accessToken: string,
  projectId: string,
  confirmDestructive = false
) {
  void confirmDestructive;
  return requestTotalumApi<{
    status?: string;
    step?: string | null;
    deploymentId?: string;
    deploymentUrl?: string | null;
    productionProjectUrl?: string | null;
    duplicate?: boolean;
    warnings?: string[];
  }>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/deployments/deploy`,
    accessToken,
    {
      method: 'POST',
      body: {
        operationId: crypto.randomUUID(),
      },
      timeoutMs: 58000,
    }
  );
}

export function rollbackTotalumDeployment(
  accessToken: string,
  projectId: string,
  vercelDeploymentId: string
) {
  return requestTotalumApi<{
    status?: string;
    step?: string | null;
    deploymentId?: string | null;
    productionProjectUrl?: string | null;
  }>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/deployments/${encodeURIComponent(vercelDeploymentId)}/rollback`,
    accessToken,
    { method: 'POST', body: {}, timeoutMs: 32000 }
  );
}

export function getTotalumDeploymentStatus(
  accessToken: string,
  projectId: string
) {
  return requestTotalumApi<TotalumDeploymentStatusData>(
    `/api/totalum/projects/${encodeURIComponent(projectId)}/deployments/status`,
    accessToken
  );
}
