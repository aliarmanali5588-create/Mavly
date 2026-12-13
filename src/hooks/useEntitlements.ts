import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import {
  fetchEntitlements,
  type EffectiveEntitlements,
} from '../services/entitlementsApi';

interface EntitlementState {
  entitlements: EffectiveEntitlements | null;
  loading: boolean;
  error: boolean;
}

let snapshot: EntitlementState = {
  entitlements: null,
  loading: false,
  error: false,
};
const listeners = new Set<() => void>();
let subscribers = 0;
let currentToken: string | null = null;
let timer: number | null = null;

function emit(next: EntitlementState): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

async function load(): Promise<void> {
  const token = currentToken;
  if (!token) return;
  emit({ ...snapshot, loading: true });
  try {
    const entitlements = await fetchEntitlements(token);
    if (token !== currentToken) return;
    emit({ entitlements, loading: false, error: false });
  } catch {
    if (token !== currentToken) return;
    // Fail closed on the UI side too: keep no permissions when the server
    // cannot verify them.
    emit({ entitlements: null, loading: false, error: true });
  }
}

function onRefresh(): void {
  void load();
}

function attach(): void {
  window.addEventListener('mavly:credits-updated', onRefresh);
  window.addEventListener('focus', onRefresh);
  if (timer === null) timer = window.setInterval(() => void load(), 60000);
}

function detach(): void {
  window.removeEventListener('mavly:credits-updated', onRefresh);
  window.removeEventListener('focus', onRefresh);
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

/**
 * Shared hook for the verified entitlement object. It reacts to confirmed
 * credit and subscription changes by refetching, not by trusting old state.
 */
export function useEntitlements(): {
  entitlements: EffectiveEntitlements | null;
  loading: boolean;
  error: boolean;
  refresh: () => void;
} {
  const { accessToken, status } = useAuth();
  const [state, setState] = useState<EntitlementState>(snapshot);

  useEffect(() => {
    const listener = () => setState(snapshot);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!accessToken || status !== 'authenticated') return;
    subscribers += 1;
    if (subscribers === 1) attach();
    if (currentToken !== accessToken) {
      currentToken = accessToken;
      emit({ entitlements: null, loading: true, error: false });
    }
    void load();
    return () => {
      subscribers = Math.max(0, subscribers - 1);
      if (subscribers === 0) {
        detach();
        currentToken = null;
        emit({ entitlements: null, loading: false, error: false });
      }
    };
  }, [accessToken, status]);

  const refresh = useCallback(() => {
    void load();
  }, []);

  const authenticated = Boolean(accessToken) && status === 'authenticated';

  return {
    entitlements: authenticated ? state.entitlements : null,
    loading: authenticated ? state.loading : false,
    error: authenticated ? state.error : false,
    refresh,
  };
}
