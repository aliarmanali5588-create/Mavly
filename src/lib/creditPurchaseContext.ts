export interface ResumePurchaseContext {
  resumeJob: string;
  project: string;
}

export interface PendingCreditPurchase {
  resumeJob: string;
  project: string;
  checkoutRef: string;
  startedAt: number;
  balanceBefore: number | null;
}

const STORAGE_KEY = 'mavly_pending_credit_purchase';

function readStorage(): PendingCreditPurchase | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingCreditPurchase>;
    if (
      typeof parsed.resumeJob !== 'string' ||
      typeof parsed.project !== 'string' ||
      typeof parsed.checkoutRef !== 'string' ||
      typeof parsed.startedAt !== 'number'
    ) {
      return null;
    }
    return {
      resumeJob: parsed.resumeJob,
      project: parsed.project,
      checkoutRef: parsed.checkoutRef,
      startedAt: parsed.startedAt,
      balanceBefore:
        typeof parsed.balanceBefore === 'number' ? parsed.balanceBefore : null,
    };
  } catch {
    return null;
  }
}

/** Reads resume job + project from the current URL (set by Buy Credits). */
export function readResumePurchaseContext(): ResumePurchaseContext | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const resumeJob = params.get('resumeJob')?.trim() ?? '';
  const project = params.get('project')?.trim() ?? '';
  if (!resumeJob || !project) return null;
  return { resumeJob, project };
}

export function createCheckoutRef(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
      return crypto.randomUUID().replace(/-/g, '').slice(0, 32);
    }
  } catch {
    // fall through to timestamp/random id
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function storePendingCreditPurchase(
  input: PendingCreditPurchase
): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(input));
  } catch {
    // Storage can be unavailable in private mode; the URL still carries context.
  }
}

export function readPendingCreditPurchase(): PendingCreditPurchase | null {
  return readStorage();
}

export function clearPendingCreditPurchase(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}
