import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../context/AuthContext';
import { fetchCreditSummary, type CreditSummary } from '../services/creditsApi';

/**
 * One shared, verified credit-balance store.
 *
 * The sidebar, Credits page and workspace header all subscribe to the same
 * snapshot, so they always show the same backend balance and only one request
 * is in flight at a time. It refreshes on an interval, on window focus, and
 * on the `mavly:credits-updated` event sent after a settlement.
 */

export interface CreditBalanceState {
  summary: CreditSummary | null;
  loading: boolean;
  error: boolean;
}

const EMPTY: CreditBalanceState = {
  summary: null,
  loading: false,
  error: false,
};

let snapshot: CreditBalanceState = EMPTY;
let currentToken: string | null = null;
let subscribers = 0;
let timer: number | null = null;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(next: CreditBalanceState): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function load(force = false): Promise<void> {
  const token = currentToken;
  if (!token) return;
  if (inFlight && !force) return;

  emit({ ...snapshot, loading: true });
  inFlight = (async () => {
    try {
      const summary = await fetchCreditSummary(token);
      if (token !== currentToken) return;
      emit({ summary, loading: false, error: false });
    } catch {
      if (token !== currentToken) return;
      // Never replace a missing balance with sample data.
      emit({ summary: snapshot.summary, loading: false, error: true });
    } finally {
      inFlight = null;
    }
  })();
  await inFlight;
}

function onWindowFocus(): void {
  void load();
}

function onCreditsUpdated(): void {
  void load(true);
}

function attach(): void {
  window.addEventListener('focus', onWindowFocus);
  window.addEventListener('mavly:credits-updated', onCreditsUpdated);
  if (timer === null) {
    timer = window.setInterval(() => void load(), 30000);
  }
}

function detach(): void {
  window.removeEventListener('focus', onWindowFocus);
  window.removeEventListener('mavly:credits-updated', onCreditsUpdated);
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

function acquire(token: string): void {
  subscribers += 1;
  if (subscribers === 1) attach();
  if (currentToken !== token) {
    currentToken = token;
    emit({ summary: null, loading: true, error: false });
    void load(true);
  } else if (!snapshot.summary && !snapshot.loading) {
    void load();
  }
}

function release(): void {
  subscribers = Math.max(0, subscribers - 1);
  if (subscribers === 0) {
    detach();
    currentToken = null;
    inFlight = null;
    emit(EMPTY);
  }
}

export function useCreditBalance(): {
  summary: CreditSummary | null;
  loading: boolean;
  error: boolean;
  refresh: () => void;
} {
  const { accessToken, status } = useAuth();
  const state = useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);

  useEffect(() => {
    if (!accessToken || status !== 'authenticated') return;
    acquire(accessToken);
    return () => release();
  }, [accessToken, status]);

  const refresh = useCallback(() => {
    void load(true);
  }, []);

  const authenticated = Boolean(accessToken) && status === 'authenticated';

  return {
    summary: authenticated ? state.summary : null,
    loading: authenticated ? state.loading : false,
    error: authenticated ? state.error : false,
    refresh,
  };
}
