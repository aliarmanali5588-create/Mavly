import crypto from 'node:crypto';
import type { ServerConfig } from './config.ts';
import { callTotalumApi } from './totalumClient.ts';

export interface AgentAttachmentRecord {
  id: string;
  projectId: string;
  ownerId: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
  textPreview?: string;
}

export interface AgentBridgeSnapshot {
  projectId: string;
  runId: string | null;
  state: string;
  stage: string;
  startedAt: string | null;
  finishedAt: string | null;
  turns: number | null;
  steps: Array<Record<string, unknown>>;
  totalSteps: number | null;
  files: Array<Record<string, unknown>>;
  counts: Record<string, unknown> | null;
  build: { ok?: boolean } | null;
  tests: { runs?: number; failed?: number; failedFlows?: string[] } | null;
  versionId: string | null;
  failure: string | null;
  creditsSpent: number | null;
  previewAt: string | null;
  realtimeConversation: Array<Record<string, unknown>>;
  secretsNeeded: Array<{ key: string; description?: string }>;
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

export type AgentBridgeEventType =
  | 'snapshot'
  | 'status_change'
  | 'message'
  | 'step'
  | 'file'
  | 'build'
  | 'error'
  | 'done';

export interface AgentBridgeEvent {
  seq: number;
  type: AgentBridgeEventType;
  projectId: string;
  runId: string | null;
  timestamp: string;
  data: Record<string, unknown>;
}

const TERMINAL_STATES = new Set([
  'done',
  'completed',
  'failed',
  'error',
  'cancelled',
  'incomplete',
  'idle',
]);

export function isTerminalAgentState(state: string | null | undefined): boolean {
  if (!state) return false;
  return TERMINAL_STATES.has(state.trim().toLowerCase());
}

const projectSnapshots = new Map<string, AgentBridgeSnapshot>();
const projectEvents = new Map<string, AgentBridgeEvent[]>();
const projectSeq = new Map<string, number>();
const recordedRunCredits = new Map<string, number>();
const projectAttachments = new Map<string, AgentAttachmentRecord>();

const MAX_EVENTS_PER_PROJECT = 400;
const MAX_ATTACHMENTS_PER_PROJECT = 25;

function nextSeq(projectId: string): number {
  const next = (projectSeq.get(projectId) ?? 0) + 1;
  projectSeq.set(projectId, next);
  return next;
}

export function appendProjectEvent(
  projectId: string,
  type: AgentBridgeEventType,
  runId: string | null,
  data: Record<string, unknown>
): AgentBridgeEvent {
  const event: AgentBridgeEvent = {
    seq: nextSeq(projectId),
    type,
    projectId,
    runId,
    timestamp: new Date().toISOString(),
    data,
  };
  const list = projectEvents.get(projectId) ?? [];
  list.push(event);
  if (list.length > MAX_EVENTS_PER_PROJECT) {
    list.splice(0, list.length - MAX_EVENTS_PER_PROJECT);
  }
  projectEvents.set(projectId, list);
  return event;
}

export function getProjectSnapshot(
  projectId: string
): AgentBridgeSnapshot | null {
  return projectSnapshots.get(projectId) ?? null;
}

export function getProjectEventsSince(
  projectId: string,
  afterSeq = 0
): AgentBridgeEvent[] {
  const list = projectEvents.get(projectId) ?? [];
  if (afterSeq <= 0) return list;
  return list.filter((e) => e.seq > afterSeq);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractConversationSummary(raw: unknown): {
  messages: Array<Record<string, unknown>>;
  latestMessage: string | null;
  errorMessage: string | null;
  secretsNeeded: Array<{ key: string; description?: string }>;
} {
  const messages = Array.isArray(raw)
    ? raw.filter((item): item is Record<string, unknown> => Boolean(asObject(item)))
    : [];

  let latestMessage: string | null = null;
  let errorMessage: string | null = null;
  const secretsNeeded: Array<{ key: string; description?: string }> = [];
  const seenSecrets = new Set<string>();

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!;
    const text = asString(msg.message);
    if (!latestMessage && text && msg.messageType !== 'starting') {
      latestMessage = text;
    }
    if (
      !errorMessage &&
      (msg.messageType === 'error' || msg.messageType === 'limit-reached') &&
      text
    ) {
      errorMessage = text;
    }
    const secretMap = asObject(msg.secretKeysNeeded);
    if (secretMap) {
      for (const [key, val] of Object.entries(secretMap)) {
        if (seenSecrets.has(key)) continue;
        seenSecrets.add(key);
        const details = asObject(val);
        const description = details ? asString(details.description) : null;
        secretsNeeded.push({
          key,
          ...(description ? { description } : {}),
        });
      }
    }
  }

  return { messages, latestMessage, errorMessage, secretsNeeded };
}

export interface FetchSnapshotResult {
  ok: boolean;
  snapshot: AgentBridgeSnapshot | null;
  error?: {
    errorCode: string;
    errorMessage: string;
    status: number;
    retryAfterSeconds: number | null;
  };
}

export async function fetchAndBuildAgentSnapshot(
  config: ServerConfig,
  projectId: string,
  fallbackPreviewUrl: string | null = null
): Promise<FetchSnapshotResult> {
  const [statusRes, progressRes] = await Promise.all([
    callTotalumApi<Record<string, unknown>>(
      config,
      `/projects/${encodeURIComponent(projectId)}/agent/status`,
      { method: 'GET', timeoutMs: 15000 }
    ),
    callTotalumApi<Record<string, unknown>>(
      config,
      `/projects/${encodeURIComponent(projectId)}/agent/progress`,
      { method: 'GET', timeoutMs: 15000 }
    ),
  ]);

  if (!statusRes.ok && !progressRes.ok) {
    const primary = statusRes.error ?? progressRes.error!;
    return {
      ok: false,
      snapshot: null,
      error: {
        errorCode: primary.errorCode,
        errorMessage: primary.errorMessage,
        status: statusRes.status || progressRes.status || 502,
        retryAfterSeconds:
          statusRes.retryAfterSeconds ?? progressRes.retryAfterSeconds ?? null,
      },
    };
  }

  const statusData = statusRes.ok && statusRes.data ? statusRes.data : {};
  const progressData = progressRes.ok && progressRes.data ? progressRes.data : {};

  const conv = extractConversationSummary(statusData.realtimeConversation);
  const state =
    asString(progressData.state) ??
    asString(progressData.status) ??
    asString(statusData.status) ??
    'idle';
  const stage = asString(progressData.stage) ?? state;
  const runId =
    asString(progressData.runId) ?? asString(statusData.runId) ?? null;

  const creditsSpent =
    asNumber(progressData.creditsSpent) ??
    asNumber(statusData.creditsSpent) ??
    null;

  if (runId && creditsSpent !== null && isTerminalAgentState(state)) {
    const dedupKey = `${projectId}:${runId}`;
    if (!recordedRunCredits.has(dedupKey)) {
      recordedRunCredits.set(dedupKey, creditsSpent);
    }
  }

  const steps = Array.isArray(progressData.steps)
    ? progressData.steps.filter((s): s is Record<string, unknown> =>
        Boolean(asObject(s))
      )
    : [];
  const files = Array.isArray(progressData.files)
    ? progressData.files.filter((f): f is Record<string, unknown> =>
        Boolean(asObject(f))
      )
    : [];

  const buildObj = asObject(progressData.build);
  const testsObj = asObject(progressData.tests);
  const countsObj = asObject(progressData.counts);

  const snapshot: AgentBridgeSnapshot = {
    projectId,
    runId,
    state,
    stage,
    startedAt:
      asString(progressData.startedAt) ?? asString(statusData.startedAt),
    finishedAt: asString(progressData.finishedAt),
    turns: asNumber(progressData.turns),
    steps,
    totalSteps: asNumber(progressData.totalSteps),
    files,
    counts: countsObj,
    build: buildObj
      ? {
          ok: typeof buildObj.ok === 'boolean' ? buildObj.ok : undefined,
        }
      : null,
    tests: testsObj
      ? {
          runs: asNumber(testsObj.runs) ?? undefined,
          failed: asNumber(testsObj.failed) ?? undefined,
          failedFlows: Array.isArray(testsObj.failedFlows)
            ? testsObj.failedFlows.filter(
                (item): item is string => typeof item === 'string'
              )
            : undefined,
        }
      : null,
    versionId: asString(progressData.versionId),
    failure: asString(progressData.failure),
    creditsSpent,
    previewAt: asString(progressData.previewAt),
    realtimeConversation: conv.messages,
    secretsNeeded: conv.secretsNeeded,
    latestMessage: conv.latestMessage,
    errorMessage:
      asString(progressData.failure) ?? conv.errorMessage ?? null,
    previewUrl: fallbackPreviewUrl,
    updatedAt: new Date().toISOString(),
  };

  return { ok: true, snapshot };
}

function stableMessageKey(msg: Record<string, unknown>, index: number): string {
  const id = asString(msg.id);
  if (id) return `id:${id}`;
  const author = asString(msg.author) ?? 'agent';
  const createdAt = asString(msg.createdAt) ?? '';
  return `idx:${index}:${author}:${createdAt}`;
}

function stableStepKey(step: Record<string, unknown>, index: number): string {
  const id = asString(step.id);
  if (id) return id;
  return `${index}:${asString(step.at) ?? ''}:${asString(step.kind) ?? ''}:${asString(step.file) ?? ''}:${asString(step.task) ?? ''}`;
}

export function diffAndRecordSnapshot(
  projectId: string,
  next: AgentBridgeSnapshot
): AgentBridgeEvent[] {
  const prev = projectSnapshots.get(projectId) ?? null;
  const emitted: AgentBridgeEvent[] = [];

  if (!prev) {
    projectSnapshots.set(projectId, next);
    emitted.push(
      appendProjectEvent(projectId, 'snapshot', next.runId, {
        snapshot: next,
      })
    );
    return emitted;
  }

  if (
    prev.state !== next.state ||
    prev.stage !== next.stage ||
    prev.runId !== next.runId
  ) {
    emitted.push(
      appendProjectEvent(projectId, 'status_change', next.runId, {
        state: next.state,
        stage: next.stage,
        runId: next.runId,
        turns: next.turns,
        totalSteps: next.totalSteps,
        counts: next.counts,
      })
    );
  }

  // Diff realtimeConversation messages without duplicating
  const prevMsgMap = new Map<string, string>();
  prev.realtimeConversation.forEach((msg, idx) => {
    prevMsgMap.set(stableMessageKey(msg, idx), JSON.stringify(msg));
  });
  next.realtimeConversation.forEach((msg, idx) => {
    const key = stableMessageKey(msg, idx);
    const serialized = JSON.stringify(msg);
    if (prevMsgMap.get(key) !== serialized) {
      emitted.push(
        appendProjectEvent(projectId, 'message', next.runId, {
          messageKey: key,
          message: msg,
        })
      );
    }
  });

  // Diff steps
  const prevStepKeys = new Set(
    prev.steps.map((s, idx) => stableStepKey(s, idx))
  );
  next.steps.forEach((step, idx) => {
    const key = stableStepKey(step, idx);
    if (!prevStepKeys.has(key)) {
      emitted.push(
        appendProjectEvent(projectId, 'step', next.runId, {
          stepKey: key,
          step,
        })
      );
    }
  });

  // Diff files
  const prevFilesJson = JSON.stringify(prev.files);
  const nextFilesJson = JSON.stringify(next.files);
  if (prevFilesJson !== nextFilesJson && next.files.length > 0) {
    emitted.push(
      appendProjectEvent(projectId, 'file', next.runId, {
        files: next.files,
      })
    );
  }

  // Diff build/tests/previewAt
  if (
    JSON.stringify(prev.build) !== JSON.stringify(next.build) ||
    JSON.stringify(prev.tests) !== JSON.stringify(next.tests) ||
    prev.previewAt !== next.previewAt
  ) {
    emitted.push(
      appendProjectEvent(projectId, 'build', next.runId, {
        build: next.build,
        tests: next.tests,
        previewAt: next.previewAt,
        versionId: next.versionId,
      })
    );
  }

  // Diff error
  if (
    (next.failure && next.failure !== prev.failure) ||
    (next.errorMessage && next.errorMessage !== prev.errorMessage)
  ) {
    emitted.push(
      appendProjectEvent(projectId, 'error', next.runId, {
        errorCode: next.state === 'failed' ? 'RUN_FAILED' : 'AGENT_ERROR',
        errorMessage: next.failure ?? next.errorMessage,
      })
    );
  }

  // Terminal transition
  if (!isTerminalAgentState(prev.state) && isTerminalAgentState(next.state)) {
    emitted.push(
      appendProjectEvent(projectId, 'done', next.runId, {
        state: next.state,
        stage: next.stage,
        finishedAt: next.finishedAt,
        creditsSpent: next.creditsSpent,
        versionId: next.versionId,
        build: next.build,
        tests: next.tests,
      })
    );
  }

  projectSnapshots.set(projectId, next);
  return emitted;
}

export function storeAttachment(
  record: Omit<AgentAttachmentRecord, 'id' | 'uploadedAt'>
): AgentAttachmentRecord {
  const id = crypto.randomUUID();
  const full: AgentAttachmentRecord = {
    ...record,
    id,
    uploadedAt: new Date().toISOString(),
  };

  // Prune oldest if project exceeds cap
  const existingForProject = Array.from(projectAttachments.values()).filter(
    (a) => a.projectId === record.projectId && a.ownerId === record.ownerId
  );
  if (existingForProject.length >= MAX_ATTACHMENTS_PER_PROJECT) {
    existingForProject.sort((a, b) =>
      a.uploadedAt.localeCompare(b.uploadedAt)
    );
    const oldest = existingForProject[0];
    if (oldest) projectAttachments.delete(oldest.id);
  }

  projectAttachments.set(id, full);
  return full;
}

export function getOwnedAttachments(
  projectId: string,
  ownerId: string,
  ids: string[]
): AgentAttachmentRecord[] {
  const result: AgentAttachmentRecord[] = [];
  for (const id of ids) {
    const rec = projectAttachments.get(id);
    if (rec && rec.projectId === projectId && rec.ownerId === ownerId) {
      result.push(rec);
    }
  }
  return result;
}

export function deleteOwnedAttachment(
  projectId: string,
  ownerId: string,
  attachmentId: string
): boolean {
  const rec = projectAttachments.get(attachmentId);
  if (!rec || rec.projectId !== projectId || rec.ownerId !== ownerId) {
    return false;
  }
  return projectAttachments.delete(attachmentId);
}
