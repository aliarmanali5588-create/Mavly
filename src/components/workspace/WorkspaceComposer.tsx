import React, { useRef, useState } from 'react';
import { ArrowUp, Loader2, X } from 'lucide-react';
import { IconCode, IconMap } from '@tabler/icons-react';
import { FixedComposerTextarea } from '../ComposerControls';
import { AttachmentButton } from '../agent-elements/input/attachment-button';
import {
  ModeSelector,
  type ModeOption,
} from '../agent-elements/input/mode-selector';
import {
  AGENT_TIER_OPTIONS,
  deleteTotalumAttachment,
  uploadTotalumAttachment,
  type AgentMode,
  type AgentTier,
  type UploadedAttachment,
} from '../../services/totalumApi';

const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/html',
  'text/css',
  'application/json',
  'application/pdf',
]);

const WORKSPACE_MODES: ModeOption[] = [
  {
    id: 'agent',
    label: 'Agent',
    icon: IconCode,
    description: 'Build and edit project files',
  },
  {
    id: 'plan',
    label: 'Plan',
    icon: IconMap,
    description: 'Unavailable (Totalum executes builds directly)',
    disabled: true,
  },
];

function inferMimeType(file: File): string {
  if (file.type && ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
    return file.type.toLowerCase();
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.html')) return 'text/html';
  if (lower.endsWith('.css')) return 'text/css';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  return file.type.toLowerCase();
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const commaIdx = reader.result.indexOf(',');
        resolve(commaIdx >= 0 ? reader.result.slice(commaIdx + 1) : reader.result);
      } else {
        reject(new Error('Failed to read file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface WorkspaceComposerProps {
  onSendMessage: (
    content: string,
    attachmentName?: string,
    attachments?: UploadedAttachment[],
    mode?: AgentMode
  ) => void;
  tier?: AgentTier;
  onChangeTier?: (tier: AgentTier) => void;
  isSending?: boolean;
  submitError?: string | null;
  onDismissError?: () => void;
  isLiveProject?: boolean;
  liveProjectId?: string | null;
  accessToken?: string | null;
}

export const WorkspaceComposer: React.FC<WorkspaceComposerProps> = ({
  onSendMessage,
  tier,
  onChangeTier,
  isSending = false,
  submitError = null,
  onDismissError,
  isLiveProject = false,
  liveProjectId = null,
  accessToken = null,
}) => {
  const [text, setText] = useState('');
  const [agentMode, setAgentMode] = useState<AgentMode>('agent');
  const [uploadedAttachments, setUploadedAttachments] = useState<
    UploadedAttachment[]
  >([]);
  const [localSampleFileName, setLocalSampleFileName] = useState<string | null>(
    null
  );
  const [isUploading, setIsUploading] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const hasConfirmedAttachment = isLiveProject
    ? uploadedAttachments.length > 0
    : localSampleFileName !== null;

  const canSubmit =
    !isSending &&
    !isUploading &&
    (text.trim().length > 0 || hasConfirmedAttachment);

  const submitMessage = () => {
    if (!canSubmit) return;
    const trimmed = text.trim();

    if (isLiveProject) {
      const firstAttachment = uploadedAttachments[0];
      const fallbackPrompt = firstAttachment
        ? `Attached ${firstAttachment.fileName} for project reference.`
        : '';
      const messageContent = trimmed || fallbackPrompt;
      if (!messageContent) return;

      onSendMessage(
        messageContent,
        firstAttachment?.fileName,
        uploadedAttachments,
        agentMode
      );
      setText('');
      setUploadedAttachments([]);
      setAttachmentError(null);
      return;
    }

    if (!trimmed && !localSampleFileName) return;
    onSendMessage(
      trimmed || `Attached ${localSampleFileName} for layout reference.`,
      localSampleFileName ?? undefined,
      undefined,
      agentMode
    );
    setText('');
    setLocalSampleFileName(null);
    setAttachmentError(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitMessage();
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setAttachmentError(null);

    if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
      setAttachmentError('File must be between 1 byte and 4 MB.');
      return;
    }

    const mimeType = inferMimeType(file);
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      setAttachmentError(
        'Supported types: PNG, JPG, WebP, GIF, SVG, TXT, MD, JSON, CSV, HTML, CSS, PDF.'
      );
      return;
    }

    if (!isLiveProject || !liveProjectId || !accessToken) {
      if (isLiveProject && !accessToken) {
        setAttachmentError('Sign in to upload attachments to this project.');
        return;
      }
      setLocalSampleFileName(file.name);
      textareaRef.current?.focus();
      return;
    }

    setIsUploading(true);
    try {
      const contentBase64 = await readFileAsBase64(file);
      const uploaded = await uploadTotalumAttachment(accessToken, liveProjectId, {
        fileName: file.name,
        mimeType,
        contentBase64,
      });
      setUploadedAttachments((prev) => [...prev.slice(-4), uploaded]);
      textareaRef.current?.focus();
    } catch (err) {
      setAttachmentError(
        err instanceof Error ? err.message : 'Unable to upload attachment.'
      );
    } finally {
      setIsUploading(false);
    }
  };

  const handleRemoveUploadedAttachment = async (attachmentId: string) => {
    setUploadedAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
    if (liveProjectId && accessToken) {
      try {
        await deleteTotalumAttachment(accessToken, liveProjectId, attachmentId);
      } catch {
        // Non-fatal if already pruned
      }
    }
  };

  const combinedError = submitError || attachmentError;

  return (
    <div className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] p-3 sm:p-3.5">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitMessage();
        }}
        className="rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)] p-2.5 sm:p-3 transition-colors duration-150 focus-within:border-[var(--color-accent)] focus-within:bg-[var(--color-surface-elevated)]"
      >
        {isUploading && (
          <div className="mb-2 flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1.5 text-[12px] text-[var(--color-text-secondary)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--color-accent)]" />
            <span>Uploading attachment...</span>
          </div>
        )}

        {isLiveProject && uploadedAttachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {uploadedAttachments.map((att) => (
              <div
                key={att.id}
                className="flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1 text-[11.5px] text-[var(--color-text-secondary)]"
              >
                <span className="max-w-[160px] truncate font-medium text-[var(--color-text-primary)]">
                  {att.fileName}
                </span>
                <span className="text-[10.5px] text-[var(--color-text-muted)]">
                  {formatBytes(att.size)}
                </span>
                <button
                  type="button"
                  onClick={() => void handleRemoveUploadedAttachment(att.id)}
                  aria-label={`Remove ${att.fileName}`}
                  className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {!isLiveProject && localSampleFileName && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1.5 text-[12px] text-[var(--color-text-secondary)]">
            <span className="truncate font-medium">
              Attachment preview: {localSampleFileName}
            </span>
            <button
              type="button"
              onClick={() => setLocalSampleFileName(null)}
              aria-label="Remove attachment"
              className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {combinedError && (
          <div
            role="alert"
            className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--color-danger)]"
          >
            <span>{combinedError}</span>
            <button
              type="button"
              onClick={() => {
                setAttachmentError(null);
                onDismissError?.();
              }}
              aria-label="Dismiss error"
              className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        <label htmlFor="workspace-ai-composer" className="sr-only">
          Ask Mavly
        </label>
        <FixedComposerTextarea
          ref={textareaRef}
          sizeVariant="workspace"
          id="workspace-ai-composer"
          value={text}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          placeholder="Ask Mavly..."
          className="bg-transparent text-[13.5px] leading-[1.55] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:outline-none"
        />

        <div className="mt-2 flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.gif,.svg,.txt,.md,.json,.csv,.html,.css,.pdf"
              onChange={(e) => void handleFileChange(e)}
              className="sr-only"
              aria-label="Attach reference file"
            />
            <span
              className={
                isSending || isUploading ? 'opacity-50 pointer-events-none' : ''
              }
            >
              <AttachmentButton
                onClick={() => {
                  if (!isSending && !isUploading) {
                    fileInputRef.current?.click();
                  }
                }}
              />
            </span>

            <ModeSelector
              modes={WORKSPACE_MODES}
              value={agentMode}
              onChange={(next) => {
                if (next === 'agent') setAgentMode('agent');
              }}
              className="h-7 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 text-[11.5px] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)]"
            />

            {tier && onChangeTier && (
              <label className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 text-[11.5px] font-medium text-[var(--color-text-primary)]">
                <span className="text-[10.5px] text-[var(--color-text-muted)]">
                  Tier:
                </span>
                <select
                  value={tier}
                  onChange={(e) => onChangeTier(e.target.value as AgentTier)}
                  aria-label="Select agent tier"
                  disabled={isSending}
                  className="cursor-pointer bg-transparent text-[11.5px] font-medium text-[var(--color-text-primary)] focus:outline-none"
                >
                  {AGENT_TIER_OPTIONS.map((opt) => (
                    <option
                      key={opt.id}
                      value={opt.id}
                      className="bg-[var(--color-surface-elevated)] text-[var(--color-text-primary)]"
                    >
                      {opt.shortLabel}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden text-[11px] text-[var(--color-text-muted)] sm:inline">
              Enter to send
            </span>
            <button
              type="submit"
              disabled={!canSubmit}
              aria-label="Send message"
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                canSubmit
                  ? 'cursor-pointer bg-[var(--color-accent)] text-[var(--color-accent-contrast)] hover:bg-[var(--color-accent-hover)]'
                  : 'cursor-not-allowed border border-[var(--color-border)] bg-[var(--color-surface-elevated)] text-[var(--color-text-muted)] opacity-55'
              }`}
            >
              {isSending ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
              ) : (
                <ArrowUp className="h-4 w-4" strokeWidth={2} />
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
