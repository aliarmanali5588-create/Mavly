/**
 * Stable client operation id for one paid generation submission.
 *
 * The server treats the id as the idempotency key for reservation, Totalum
 * submission and settlement. Reusing it across a double click, a retry after a
 * network error or a page reload ensures at most one Totalum run is created.
 *
 * It is derived per (user, prompt) and stored locally so a retry of the same
 * prompt reuses it. A successful or definitively rejected submission clears it.
 */

const STORAGE_KEY = 'mavly.generation.operation.v1';

interface StoredOperation {
  id: string;
  userId: string;
  prompt: string;
  updatedAt: number;
}

function read(): StoredOperation | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOperation>;
    if (
      typeof parsed.id !== 'string' ||
      typeof parsed.userId !== 'string' ||
      typeof parsed.prompt !== 'string'
    ) {
      return null;
    }
    return {
      id: parsed.id,
      userId: parsed.userId,
      prompt: parsed.prompt,
      updatedAt: Number(parsed.updatedAt ?? 0),
    };
  } catch {
    return null;
  }
}

function createId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Returns the operation id for this exact submission, creating one when the
 * stored id belongs to a different user or prompt.
 */
export function generationOperationId(
  userId: string | null,
  prompt: string
): string {
  const owner = userId ?? 'anonymous';
  const stored = read();
  if (stored && stored.userId === owner && stored.prompt === prompt) {
    return stored.id;
  }

  const id = createId();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          id,
          userId: owner,
          prompt,
          updatedAt: Date.now(),
        } satisfies StoredOperation)
      );
    } catch {
      // Storage is a convenience; a per-call id is still safe.
    }
  }
  return id;
}

/**
 * True only for errors that definitively end this operation id. Retryable
 * server states (pending verification, registration retry, 5xx, timeouts)
 * must keep the id so the next click replays the same operation instead of
 * starting a second remote project or credit reservation.
 */
export function shouldClearGenerationOperationId(input: {
  status: number;
  errorCode: string;
}): boolean {
  if (input.errorCode === 'LAUNCH_OPERATION_EXPIRED') return true;
  if (input.status <= 0 || input.status >= 500) return false;
  if (
    input.errorCode === 'GENERATION_SUBMISSION_PENDING' ||
    input.errorCode === 'PROJECT_NOT_PERSISTED'
  ) {
    return false;
  }
  return true;
}

/** Clears the stored id after a terminal outcome (success or rejection). */
export function clearGenerationOperationId(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
