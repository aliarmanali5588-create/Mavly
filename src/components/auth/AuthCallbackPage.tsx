import React, { useEffect, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../../lib/supabaseClient';
import {
  DEFAULT_AUTH_DESTINATION,
  describeOAuthError,
  getAuthProviderIdentity,
  logAuthDiagnostic,
  logAuthFailureDiagnostic,
  readAndClearOAuthFlow,
  readRawNextParam,
  readRememberedOAuthDestination,
  sanitizeRedirectPath,
  userMatchesOAuthProvider,
} from '../../lib/authOAuth';
import { MavlyLogo } from '../MavlyLogo';
import { DeviceLimitModal } from './DeviceLimitModal';
import {
  consumeDeviceLimitAttempt,
  releaseDeviceSignupReservation,
} from '../../lib/deviceFingerprint';

const AUTH_URL_PARAMS = [
  'code',
  'error',
  'error_code',
  'error_description',
  'state',
  'sb',
  'sb_flow_id',
  'access_token',
  'refresh_token',
  'expires_in',
  'expires_at',
  'token_type',
  'type',
  'provider_token',
  'provider_refresh_token',
] as const;

/** Single-flight guard so React StrictMode double-mounts share one code exchange. */
let activeCallbackRun: { key: string; promise: Promise<void> } | null = null;

function isValidAuthCode(value: string): boolean {
  return /^[A-Za-z0-9._~-]{8,512}$/.test(value);
}

/**
 * Removes single-use OAuth parameters from the address bar. This is the
 * callback's replay guard: reloading the page cannot submit the same
 * authorization code again, and a failed attempt cannot loop indefinitely.
 */
function cleanAuthParamsFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    for (const key of AUTH_URL_PARAMS) {
      url.searchParams.delete(key);
    }

    if (url.hash && url.hash.length > 1) {
      const hashParams = new URLSearchParams(url.hash.slice(1));
      for (const key of AUTH_URL_PARAMS) {
        hashParams.delete(key);
      }
      const remaining = hashParams.toString();
      url.hash = remaining ? `#${remaining}` : '';
    }

    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  } catch {
    // History rewriting is best-effort; Supabase codes are single-use.
  }
}

/**
 * Handles the redirect from Supabase OAuth for both Google and GitHub.
 *
 * The Supabase client has automatic URL detection disabled. This page performs
 * exactly one code exchange using the PKCE flow id recorded when the provider
 * was selected, verifies that the returned session belongs to the provider the
 * user actually clicked, and then leaves the callback (so it can never loop).
 */
export const AuthCallbackPage: React.FC = () => {
  const [error, setError] = useState<string | null>(null);
  const [deviceLimitReached, _setDeviceLimitReached] = useState(false);
  const [isCompleting, setIsCompleting] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const fail = (message: string) => {
      if (cancelled) return;
      setError(message);
      setIsCompleting(false);
    };

    if (!isSupabaseConfigured || !supabase) {
      fail(
        'Authentication is not configured. Please contact support if this continues.'
      );
      return;
    }

    const client = supabase;
    const callbackKey = window.location.href;

    const run = async (): Promise<void> => {
      const pendingFlow = readAndClearOAuthFlow();
      const rawNext = readRawNextParam();
      const rememberedNext = readRememberedOAuthDestination();
      const next = rawNext
        ? sanitizeRedirectPath(rawNext)
        : rememberedNext ?? DEFAULT_AUTH_DESTINATION;

      const query = new URLSearchParams(window.location.search);
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));

      const providerError =
        query.get('error') ??
        query.get('error_code') ??
        hash.get('error') ??
        hash.get('error_code');
      const providerErrorDescription =
        query.get('error_description') ?? hash.get('error_description');

      if (providerError || providerErrorDescription) {
        cleanAuthParamsFromUrl();
        consumeDeviceLimitAttempt();
        void releaseDeviceSignupReservation();
        logAuthFailureDiagnostic('oauth_callback_provider_error', {
          provider: pendingFlow?.provider ?? null,
          error_code: providerError ?? null,
          has_description: Boolean(providerErrorDescription),
        });
        /* IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
        if (
          providerErrorDescription?.includes('DEVICE_ACCOUNT_LIMIT_REACHED') ||
          (precheckReachedLimit &&
            providerError?.toLowerCase().includes('hook'))
        ) {
          setDeviceLimitReached(true);
          setIsCompleting(false);
          return;
        }
        */
        fail(describeOAuthError(providerError, providerErrorDescription));
        return;
      }

      const code = (query.get('code') ?? '').trim();
      const urlFlowId = (
        query.get('sb_flow_id') ??
        hash.get('sb_flow_id') ??
        ''
      ).trim();
      const effectiveFlowId = pendingFlow?.flowId ?? (urlFlowId || null);
      const hashAccessToken = (hash.get('access_token') ?? '').trim();
      const hashRefreshToken = (hash.get('refresh_token') ?? '').trim();

      try {
        // With detectSessionInUrl disabled this resolves the session from
        // storage only; it never exchanges the callback code behind our back.
        const { error: initError } = await client.auth.initialize();
        if (initError) {
          logAuthDiagnostic('oauth_callback_init_warning', {
            provider: pendingFlow?.provider ?? null,
            error_code: initError.code ?? null,
            has_code: Boolean(code),
          });
          // A stale or revoked previous session must not block a fresh OAuth
          // code. If there is no new code to exchange, the init error is fatal.
          if (!code && !(hashAccessToken && hashRefreshToken)) throw initError;
        }

        if (code) {
          if (!isValidAuthCode(code)) {
            throw new Error('The sign-in callback contained an invalid code.');
          }

          let exchangeResult = await client.auth.exchangeCodeForSession(
            code,
            effectiveFlowId ? { flowId: effectiveFlowId } : undefined
          );

          // If a flow-scoped verifier was missing (e.g. cross-tab or mobile
          // handoff), try the default verifier slot once before failing.
          if (exchangeResult.error && effectiveFlowId) {
            const msg = (exchangeResult.error.message ?? '').toLowerCase();
            if (
              msg.includes('code verifier') ||
              msg.includes('flow state') ||
              msg.includes('pkce')
            ) {
              exchangeResult = await client.auth.exchangeCodeForSession(code);
            }
          }

          if (exchangeResult.error) {
            const { data: existingAfterError } = await client.auth.getSession();
            if (!existingAfterError.session?.user) {
              throw exchangeResult.error;
            }
          } else if (!exchangeResult.data.session) {
            throw new Error('The sign-in session could not be established.');
          }
        } else if (hashAccessToken && hashRefreshToken) {
          const { error: setSessionError } = await client.auth.setSession({
            access_token: hashAccessToken,
            refresh_token: hashRefreshToken,
          });
          if (setSessionError) throw setSessionError;
        } else {
          // A reload or back-navigation after a successful exchange has no
          // code left. An existing session means the callback already
          // completed, so leave instead of reporting a false error.
          const { data: existing, error: existingError } =
            await client.auth.getSession();
          if (existingError) throw existingError;
          if (!existing.session?.user) {
            throw new Error(
              'The sign-in link is missing its authorization code.'
            );
          }
        }

        const { data: verified, error: verifyError } =
          await client.auth.getSession();
        if (verifyError) throw verifyError;
        if (!verified.session?.user) {
          throw new Error('We could not verify your session.');
        }

        const expectedProvider = pendingFlow?.provider ?? null;
        const identity = getAuthProviderIdentity(verified.session.user);
        logAuthDiagnostic('oauth_callback_session', {
          expected_provider: expectedProvider,
          primary_provider: identity.primary,
          identities: identity.identities.join(','),
          flow_id_present: Boolean(effectiveFlowId),
        });

        if (
          expectedProvider &&
          !userMatchesOAuthProvider(verified.session.user, expectedProvider)
        ) {
          consumeDeviceLimitAttempt();
          void releaseDeviceSignupReservation();
          try {
            await client.auth.signOut({ scope: 'local' });
          } catch {
            // Local session is cleared by Supabase on a best-effort basis.
          }
          cleanAuthParamsFromUrl();
          logAuthFailureDiagnostic('oauth_callback_provider_mismatch', {
            expected_provider: expectedProvider,
            primary_provider: identity.primary,
          });
          fail(describeOAuthError('provider_mismatch'));
          return;
        }

        consumeDeviceLimitAttempt();
        await releaseDeviceSignupReservation();
        if (!cancelled) setIsCompleting(false);
        cleanAuthParamsFromUrl();
        window.location.replace(next);
      } catch (err) {
        consumeDeviceLimitAttempt();
        void releaseDeviceSignupReservation();
        cleanAuthParamsFromUrl();
        const message = err instanceof Error ? err.message : '';
        const codeFromError =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : '';
        logAuthFailureDiagnostic('oauth_callback_failed', {
          provider: pendingFlow?.provider ?? null,
          error_code: codeFromError || null,
          error_name: err instanceof Error ? err.name : 'unknown',
          had_code: Boolean(code),
          had_flow_id: Boolean(effectiveFlowId),
        });
        fail(describeOAuthError(codeFromError, message));
      }
    };

    if (!activeCallbackRun || activeCallbackRun.key !== callbackKey) {
      activeCallbackRun = { key: callbackKey, promise: run() };
    }
    void activeCallbackRun.promise;

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--color-background)] px-4 py-10">
      <DeviceLimitModal
        open={deviceLimitReached}
        onClose={() => window.location.replace('/login')}
      />
      <section
        aria-label={error ? 'Sign-in problem' : 'Completing sign-in'}
        aria-live="polite"
        className="w-full max-w-[400px] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 text-center shadow-[var(--color-shadow-card)] sm:p-9"
      >
        <div className="mb-7 flex justify-center">
          <MavlyLogo size="auth" />
        </div>

        {error ? (
          <>
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2.5 text-left text-[12.5px] text-[var(--color-danger)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <div className="mt-6 flex flex-col gap-3">
              <a
                href="/login"
                className="inline-flex h-11 w-full items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] text-[14px] font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-accent)]"
              >
                Back to sign in
              </a>
              <a
                href="/"
                className="text-[12.5px] font-medium text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text-primary)]"
              >
                Return to Mavly
              </a>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-center gap-2 text-[14px] font-medium text-[var(--color-text-primary)]">
              <Loader2
                aria-hidden="true"
                className="h-4 w-4 animate-spin text-[var(--color-accent)]"
                strokeWidth={2}
              />
              <span>Completing sign-in…</span>
            </div>
            <p className="mt-2 text-[12.5px] text-[var(--color-text-muted)]">
              {isCompleting
                ? 'Securing your Mavly session.'
                : 'Redirecting to your workspace.'}
            </p>
          </>
        )}
      </section>
    </main>
  );
};
