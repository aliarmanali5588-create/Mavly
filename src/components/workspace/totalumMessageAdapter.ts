import type { ChatStatus, UIMessage } from 'ai';
import type {
  AgentBridgeSnapshot,
  TotalumChangedFile,
  TotalumConversationMessage,
  TotalumProgressStep,
} from '../../services/totalumApi';

const ACTIVE_STATES = new Set([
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

const STAGE_LABELS: Record<string, string> = {
  queued: 'Queued',
  sandbox: 'Preparing sandbox',
  starting: 'Starting agent',
  thinking: 'Thinking',
  working: 'Working',
  build: 'Building project',
  deploy: 'Deploying preview',
  fixing: 'Fixing build issue',
  'wrapping-up': 'Wrapping up',
  'entry-page': 'Preparing entry page',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  paused: 'Paused — credits needed',
  paused_insufficient_credits: 'Paused — credits needed',
  resume_pending: 'Resuming',
  incomplete: 'Incomplete',
};

export function formatTotalumStage(stage: string | null | undefined): string {
  if (!stage) return 'Queued';
  const norm = stage.trim().toLowerCase();
  return STAGE_LABELS[norm] ?? norm;
}

export function isTotalumRunActive(state: string | null | undefined): boolean {
  if (!state) return false;
  return ACTIVE_STATES.has(state.trim().toLowerCase());
}

export function mapSnapshotToChatStatus(
  snapshot: AgentBridgeSnapshot | null,
  isSendingPrompt: boolean
): ChatStatus {
  if (isSendingPrompt) return 'submitted';
  if (!snapshot) return 'ready';
  const norm = snapshot.state.trim().toLowerCase();
  if (norm === 'failed' || norm === 'error' || Boolean(snapshot.failure)) {
    return 'error';
  }
  if (isTotalumRunActive(norm)) {
    return 'streaming';
  }
  return 'ready';
}

function buildToolPartForStep(
  step: TotalumProgressStep,
  index: number,
  runId: string
): Record<string, unknown> | null {
  const kind = (step.kind ?? '').trim().toLowerCase();
  const toolCallId = step.id || `${runId}-step-${index}`;
  const isDone = step.ok !== undefined || step.status === 'done';
  const state = step.ok === false
    ? 'output-error'
    : isDone
      ? 'output-available'
      : 'input-available';

  // BashTool ONLY when backend explicitly provides a real shell command AND output
  const rawStep = step as Record<string, unknown>;
  if (
    kind === 'bash' &&
    typeof rawStep.command === 'string' &&
    rawStep.command.trim() &&
    typeof rawStep.output === 'string'
  ) {
    return {
      type: 'tool-Bash',
      toolCallId,
      state,
      input: {
        command: rawStep.command,
        description: step.title ?? step.task ?? undefined,
      },
      output: rawStep.output,
    };
  }

  // File read / search steps
  if (kind === 'read' && step.file) {
    return {
      type: 'tool-Read',
      toolCallId,
      state,
      input: { file_path: step.file },
      output: isDone ? { ok: step.ok ?? true } : undefined,
    };
  }

  if (kind === 'search') {
    return {
      type: 'tool-Grep',
      toolCallId,
      state,
      input: { pattern: step.task ?? step.label ?? step.file ?? 'search' },
      output: isDone ? { ok: step.ok ?? true } : undefined,
    };
  }

  // File edit / create steps (only if file path is provided)
  if ((kind === 'edit' || kind === 'write' || kind === 'create') && step.file) {
    const isCreate = kind === 'write' || kind === 'create';
    return {
      type: isCreate ? 'tool-Write' : 'tool-Edit',
      toolCallId,
      state,
      input: {
        file_path: step.file,
      },
      output: isDone
        ? {
            ok: step.ok ?? true,
            added: step.added,
            removed: step.removed,
          }
        : undefined,
    };
  }

  // Generic command/task (e.g. task: "build" or "install") — NEVER fabricate bash output
  const title =
    step.title ||
    step.label ||
    (step.task ? `Task: ${step.task}` : null) ||
    (step.file ? `${kind || 'File'}: ${step.file}` : null) ||
    (kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : null);

  if (!title) return null;

  return {
    type: `tool-${kind ? kind.replace(/[^a-zA-Z0-9]/g, '') || 'Activity' : 'Activity'}`,
    toolCallId,
    state,
    input: {
      title,
      ...(step.file ? { file_path: step.file } : {}),
      ...(step.task ? { task: step.task } : {}),
    },
    output: isDone ? { ok: step.ok ?? true } : undefined,
  };
}

function buildFileParts(
  files: TotalumChangedFile[],
  runId: string
): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  for (const file of files) {
    if (!file.path) continue;
    const action = (file.change ?? file.action ?? 'edit').toLowerCase();
    const added = file.added ?? file.linesAdded ?? 0;
    const removed = file.removed ?? file.linesRemoved ?? 0;

    if (action === 'delete' || action === 'remove') {
      parts.push({
        type: 'tool-DeleteFile',
        toolCallId: `${runId}-file-del-${file.path}`,
        state: 'output-available',
        input: { file_path: file.path },
        output: { deleted: true, removed },
      });
      continue;
    }

    const isCreate = action === 'create' || action === 'add';
    parts.push({
      type: isCreate ? 'tool-Write' : 'tool-Edit',
      toolCallId: `${runId}-file-${action}-${file.path}`,
      state: 'output-available',
      input: {
        file_path: file.path,
      },
      output: {
        change: action,
        added,
        removed,
      },
    });
  }
  return parts;
}

function stableConvId(msg: TotalumConversationMessage, index: number): string {
  if (msg.id) return msg.id;
  const author = msg.author ?? 'agent';
  const createdAt = msg.createdAt ?? String(index);
  return `totalum-${author}-${createdAt}-${index}`;
}

export function adaptTotalumSnapshotToUIMessages(
  snapshot: AgentBridgeSnapshot | null,
  localPendingUserMessages: Array<{
    id: string;
    content: string;
    attachmentNames?: string[];
  }> = []
): UIMessage[] {
  if (!snapshot && localPendingUserMessages.length === 0) {
    return [];
  }

  const messages: UIMessage[] = [];
  const seenIds = new Set<string>();

  const conv = snapshot?.realtimeConversation ?? [];
  for (let i = 0; i < conv.length; i += 1) {
    const item = conv[i]!;
    const id = stableConvId(item, i);
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const role = item.author === 'user' ? 'user' : 'assistant';
    const text = typeof item.message === 'string' ? item.message : '';
    const parts: Array<Record<string, unknown>> = [];

    if (text) {
      parts.push({ type: 'text', text });
    }

    if (Array.isArray(item.files) && item.files.length > 0) {
      for (const f of item.files) {
        if (f.name) {
          parts.push({
            type: 'file',
            filename: f.name,
            mediaType: 'application/octet-stream',
            url: f.url ?? '',
          });
        }
      }
    }

    if (parts.length > 0) {
      messages.push({
        id,
        role,
        parts,
      } as unknown as UIMessage);
    }
  }

  // Append any optimistic user prompt not yet echoed in realtimeConversation
  const existingUserTexts = new Set(
    conv
      .filter((m) => m.author === 'user' && typeof m.message === 'string')
      .map((m) => m.message!.trim())
  );
  for (const pending of localPendingUserMessages) {
    if (existingUserTexts.has(pending.content.trim())) continue;
    if (seenIds.has(pending.id)) continue;
    seenIds.add(pending.id);
    const parts: Array<Record<string, unknown>> = [
      { type: 'text', text: pending.content },
    ];
    for (const fname of pending.attachmentNames ?? []) {
      parts.push({
        type: 'file',
        filename: fname,
        mediaType: 'application/octet-stream',
        url: '',
      });
    }
    messages.push({
      id: pending.id,
      role: 'user',
      parts,
    } as unknown as UIMessage);
  }

  // Attach real Totalum progress activity (stage, steps, files, build, tests)
  // to a dedicated live activity assistant message keyed by runId
  if (snapshot) {
    const runKey = snapshot.runId || 'latest';
    const activityParts: Array<Record<string, unknown>> = [];
    const active = isTotalumRunActive(snapshot.state);
    const normStage = snapshot.stage.trim().toLowerCase();

    // User-facing stage status via ThinkingTool ONLY when stage is actually 'thinking'
    if (normStage === 'thinking' && active) {
      activityParts.push({
        type: 'tool-Thinking',
        toolCallId: `${runKey}-stage-thinking`,
        state: 'input-available',
        input: {
          thinking: 'Planning project changes...',
        },
      });
    }

    // Steps from agent/progress
    snapshot.steps.forEach((step, idx) => {
      const part = buildToolPartForStep(step, idx, runKey);
      if (part) activityParts.push(part);
    });

    // Confirmed file changes from agent/progress data.files
    if (snapshot.files.length > 0) {
      const fileParts = buildFileParts(snapshot.files, runKey);
      activityParts.push(...fileParts);
    }

    // Build status ONLY when real build data or build/fixing stage is reported
    if (snapshot.build && typeof snapshot.build.ok === 'boolean') {
      activityParts.push({
        type: 'tool-Build',
        toolCallId: `${runKey}-build-result`,
        state: snapshot.build.ok ? 'output-available' : 'output-error',
        input: {
          title: snapshot.build.ok ? 'Build succeeded' : 'Build failed',
        },
        output: { ok: snapshot.build.ok },
      });
    } else if (normStage === 'build' && active) {
      activityParts.push({
        type: 'tool-Build',
        toolCallId: `${runKey}-build-running`,
        state: 'input-available',
        input: { title: 'Building project' },
      });
    } else if (normStage === 'fixing' && active) {
      activityParts.push({
        type: 'tool-Fixing',
        toolCallId: `${runKey}-fixing-running`,
        state: 'input-available',
        input: { title: 'Fixing build issue' },
      });
    }

    // Test results ONLY when real test counts are returned
    if (snapshot.tests && typeof snapshot.tests.runs === 'number') {
      const failed = snapshot.tests.failed ?? 0;
      activityParts.push({
        type: 'tool-Tests',
        toolCallId: `${runKey}-tests-result`,
        state: failed > 0 ? 'output-error' : 'output-available',
        input: {
          title: `Tests: ${snapshot.tests.runs} run, ${failed} failed`,
        },
        output: snapshot.tests,
      });
    }

    if (activityParts.length > 0) {
      messages.push({
        id: `totalum-activity-${runKey}`,
        role: 'assistant',
        parts: activityParts,
      } as unknown as UIMessage);
    }
  }

  return messages;
}
