/**
 * Shared helpers for the Supabase OAuth redirect flow.
 *
 * Every OAuth sign-in returns to `/auth/callback`. The destination after a
 * successful exchange is carried in a `next` query parameter that is always
 * validated as a same-origin path to avoid open redirects.
 */

export type OAuthProviderOption = 'google' | 'github';

export const OAUTH_PROVIDERS: readonly OAuthProviderOption[] = [
  'google',
  'github',
] as const;

export const DEFAULT_AUTH_DESTINATION = '/dashboard';
export const AUTH_CALLBACK_PATH = '/auth/callback';

const FALLBACK_ORIGIN = 'http://localhost';
const PENDING_FLOW_STORAGE_KEY = 'mavly:oauth-flow';
const NEXT_STORAGE_KEY = 'mavly:oauth-next';
const PENDING_FLOW_TTL_MS = 30 * 60 * 1000;

export function isOAuthProviderOption(
  value: unknown
): value is OAuthProviderOption {
  return (
    typeof value === 'string' &&
    (OAUTH_PROVIDERS as readonly string[]).includes(value)
  );
}

function readPublicEnv(key: string): string | undefined {
  const env = (
    import.meta as ImportMeta & {
      env?: Record<string, unknown>;
    }
  ).env;
  const value = env?.[key];
  return typeof value === 'string' ? value.trim() : undefined;
}

function normalizeHttpOrigin(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return FALLBACK_ORIGIN;
}

/**
 * Accepts only internal, same-origin paths. Anything else falls back to the
 * dashboard. Rejects protocol-relative URLs, backslashes, control characters
 * and redirects back into the auth pages (which would loop).
 */
export function sanitizeRedirectPath(
  raw: string | null | undefined,
  origin: string = getOrigin()
): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_AUTH_DESTINATION;

  let candidate = raw.trim();
  if (!candidate) return DEFAULT_AUTH_DESTINATION;

  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    return DEFAULT_AUTH_DESTINATION;
  }

  if (!candidate.startsWith('/')) return DEFAULT_AUTH_DESTINATION;
  if (candidate.startsWith('//')) return DEFAULT_AUTH_DESTINATION;
  if (candidate.includes('\\')) return DEFAULT_AUTH_DESTINATION;
  if (/[\u0000-\u001f\u007f]/.test(candidate)) return DEFAULT_AUTH_DESTINATION;

  const safeOrigin = normalizeHttpOrigin(origin) ?? FALLBACK_ORIGIN;

  try {
    const parsed = new URL(candidate, safeOrigin);
    if (parsed.origin !== safeOrigin) return DEFAULT_AUTH_DESTINATION;

    const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
    if (
      normalizedPath === '/login' ||
      normalizedPath === '/signup' ||
      normalizedPath === AUTH_CALLBACK_PATH ||
      normalizedPath.startsWith(`${AUTH_CALLBACK_PATH}/`)
    ) {
      return DEFAULT_AUTH_DESTINATION;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return DEFAULT_AUTH_DESTINATION;
  }
}

/**
 * Absolute callback URL registered in Supabase's redirect allow list.
 *
 * The callback must stay on the *same origin* that stored the PKCE verifier.
 * A browser stores that verifier per origin, so silently swapping hosts would
 * make the exchange fail. `getAuthOrigin()` therefore never overrides the
 * current browser origin with a different configured host.
 */
export function buildOAuthCallbackUrl(
  next: string | null | undefined,
  origin: string = getOrigin()
): string {
  const safeOrigin = normalizeHttpOrigin(origin) ?? FALLBACK_ORIGIN;
  const destination = sanitizeRedirectPath(next, safeOrigin);
  return `${safeOrigin}${AUTH_CALLBACK_PATH}?next=${encodeURIComponent(destination)}`;
}

/**
 * Resolves the origin used for OAuth initiation and callback URLs.
 *
 * `VITE_AUTH_ORIGIN` is treated as an optional canonical assertion. It is only
 * used when there is no usable browser origin (for example SSR); a mismatch
 * with the current browser origin is ignored so that localhost and Vercel
 * preview deployments always keep their own PKCE verifier.
 */
export function resolveAuthOrigin(
  currentOrigin: string | null | undefined,
  configuredOrigin: string | null | undefined
): string {
  const current = normalizeHttpOrigin(currentOrigin);
  const configured = normalizeHttpOrigin(configuredOrigin);

  if (current && current !== FALLBACK_ORIGIN) return current;
  if (configured) return configured;
  return current ?? FALLBACK_ORIGIN;
}

export function getAuthOrigin(): string {
  return resolveAuthOrigin(getOrigin(), readPublicEnv('VITE_AUTH_ORIGIN'));
}

/** Reads `?next=` from the current login/callback URL. */
export function readNextFromLocation(): string {
  if (typeof window === 'undefined') return DEFAULT_AUTH_DESTINATION;
  const params = new URLSearchParams(window.location.search);
  return sanitizeRedirectPath(params.get('next'));
}

/**
 * Remembers the post-login destination for the callback. Supabase normally
 * preserves the `next` query parameter, but this survives the provider round
 * trip even if it is dropped.
 */
export function rememberOAuthDestination(next: string | null | undefined): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      NEXT_STORAGE_KEY,
      sanitizeRedirectPath(next)
    );
  } catch {
    // Private browsing / disabled storage: the query parameter still works.
  }
}

/** Reads and clears the remembered destination. */
export function readRememberedOAuthDestination(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.sessionStorage.getItem(NEXT_STORAGE_KEY);
    if (!stored) return null;
    window.sessionStorage.removeItem(NEXT_STORAGE_KEY);
    return sanitizeRedirectPath(stored);
  } catch {
    return null;
  }
}

/** Raw `?next=` value from the callback URL, before validation. */
export function readRawNextParam(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('next');
}

export interface PendingOAuthFlow {
  provider: OAuthProviderOption;
  flowId: string | null;
  startedAt: number;
}

function isValidFlowId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 8 &&
    value.length <= 128 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

/**
 * Records which provider and PKCE flow the browser is currently leaving for.
 *
 * The `flowId` returned by `signInWithOAuth` lets the callback select the exact
 * code verifier created by this attempt. Without it, concurrent attempts (for
 * example Google in one tab and GitHub in another) can overwrite the single
 * legacy verifier slot and make a valid callback fail.
 */
export function rememberOAuthFlow(
  provider: OAuthProviderOption,
  flowId: string | null | undefined
): void {
  if (typeof window === 'undefined') return;
  const pending: PendingOAuthFlow = {
    provider,
    flowId: isValidFlowId(flowId) ? flowId : null,
    startedAt: Date.now(),
  };
  try {
    window.sessionStorage.setItem(
      PENDING_FLOW_STORAGE_KEY,
      JSON.stringify(pending)
    );
  } catch {
    // The callback still works through the legacy verifier slot.
  }
}

/** Reads and clears the pending flow recorded by `rememberOAuthFlow`. */
export function readAndClearOAuthFlow(): PendingOAuthFlow | null {
  if (typeof window === 'undefined') return null;
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(PENDING_FLOW_STORAGE_KEY);
    window.sessionStorage.removeItem(PENDING_FLOW_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<PendingOAuthFlow>;
    if (!isOAuthProviderOption(parsed.provider)) return null;
    if (
      typeof parsed.startedAt !== 'number' ||
      !Number.isFinite(parsed.startedAt) ||
      Date.now() - parsed.startedAt > PENDING_FLOW_TTL_MS
    ) {
      return null;
    }
    return {
      provider: parsed.provider,
      flowId: isValidFlowId(parsed.flowId) ? parsed.flowId : null,
      startedAt: parsed.startedAt,
    };
  } catch {
    return null;
  }
}

export function clearOAuthFlowState(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_FLOW_STORAGE_KEY);
    window.sessionStorage.removeItem(NEXT_STORAGE_KEY);
  } catch {
    // Ignore storage access failures.
  }
}

export interface AuthProviderIdentity {
  primary: string | null;
  identities: string[];
}

/**
 * Extracts the provider information Supabase exposes on the user object.
 * `app_metadata.provider` is the primary provider; `identities` includes any
 * linked providers. Never guesses from email address or UI state.
 */
export function getAuthProviderIdentity(user: unknown): AuthProviderIdentity {
  const record =
    user && typeof user === 'object'
      ? (user as {
          app_metadata?: Record<string, unknown> | null;
          identities?: unknown;
        })
      : null;

  const primaryRaw = record?.app_metadata?.provider;
  const primary = typeof primaryRaw === 'string' ? primaryRaw : null;

  const identities: string[] = [];
  if (Array.isArray(record?.identities)) {
    for (const identity of record.identities) {
      const provider =
        identity && typeof identity === 'object'
          ? (identity as { provider?: unknown }).provider
          : null;
      if (typeof provider === 'string' && !identities.includes(provider)) {
        identities.push(provider);
      }
    }
  }

  return { primary, identities };
}

/**
 * Confirms that the session returned by Supabase really belongs to the
 * provider whose button was pressed.
 *
 * A linked account can have a different primary provider while still carrying
 * the expected identity, so either match is accepted. When Supabase returns no
 * provider metadata at all, the caller keeps the flow working rather than
 * blocking a valid login on an unexpected payload shape.
 */
export function userMatchesOAuthProvider(
  user: unknown,
  expected: OAuthProviderOption
): boolean {
  const { primary, identities } = getAuthProviderIdentity(user);
  if (!primary && identities.length === 0) return true;
  return primary === expected || identities.includes(expected);
}

type DiagnosticValue = string | number | boolean | null | undefined;

/**
 * Development-only, credential-free diagnostics. Production builds strip this
 * because `import.meta.env.DEV` is false, and callers only pass provider and
 * routing metadata - never codes, tokens or secrets.
 */
export function logAuthDiagnostic(
  event: string,
  details: Record<string, DiagnosticValue> = {}
): void {
  const env = (
    import.meta as ImportMeta & { env?: Record<string, unknown> }
  ).env;
  if (!env?.DEV) return;
  try {
    console.info(`[mavly-auth] ${event}`, details);
  } catch {
    // Ignore diagnostic logging failures.
  }
}

/**
 * Credential-free failure diagnostic logged in all environments so callback
 * failures can be traced without exposing tokens, codes, or secrets.
 */
export function logAuthFailureDiagnostic(
  event: string,
  details: Record<string, DiagnosticValue> = {}
): void {
  try {
    console.warn(`[mavly-auth] ${event}`, details);
  } catch {
    // Ignore diagnostic logging failures.
  }
}

const PROVIDER_CACHE_TTL_MS = 5 * 60 * 1000;
let providerCache: { at: number; enabled: Record<string, boolean> } | null =
  null;

/**
 * Reads which social providers the Supabase project has enabled.
 *
 * This lets the login page fail with a friendly message instead of sending the
 * browser to a raw JSON "provider is not enabled" page. Returns `null` when the
 * check cannot be made, in which case the normal OAuth flow proceeds.
 *
 * A `null` result is deliberately NOT treated as "provider disabled": a blocked
 * or failed settings request must never be reported to the user as a disabled
 * provider, because that is a false diagnosis of a working configuration.
 */
export async function getEnabledOAuthProviders(): Promise<
  Record<string, boolean> | null
> {
  if (typeof window === 'undefined') return null;
  if (
    providerCache &&
    Date.now() - providerCache.at < PROVIDER_CACHE_TTL_MS
  ) {
    return providerCache.enabled;
  }

  const url = readPublicEnv('VITE_SUPABASE_URL');
  const key = readPublicEnv('VITE_SUPABASE_ANON_KEY');
  if (!url || !key) return null;

  try {
    const response = await fetch(
      `${url.replace(/\/+$/, '')}/auth/v1/settings`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } }
    );
    if (!response.ok) return null;

    const payload = (await response.json()) as {
      external?: Record<string, unknown>;
    };
    const external = payload?.external;
    if (!external || typeof external !== 'object') return null;

    const enabled: Record<string, boolean> = {};
    for (const [provider, value] of Object.entries(external)) {
      enabled[provider] = Boolean(value);
    }

    providerCache = { at: Date.now(), enabled };
    return enabled;
  } catch {
    return null;
  }
}

/**
 * Turns provider/Supabase auth errors into user-facing copy without echoing
 * tokens or raw server payloads.
 */
export function describeOAuthError(
  code?: string | null,
  description?: string | null
): string {
  const normalizedCode = (code ?? '').trim().toLowerCase();
  const normalizedDescription = (description ?? '').trim().toLowerCase();
  // Normalise provider error codes such as `code_verifier_missing` and
  // `redirect_uri_mismatch` so one set of checks covers both styles.
  const haystack = `${normalizedCode} ${normalizedDescription}`.replace(
    /[_-]+/g,
    ' '
  );

  if (
    normalizedCode === 'provider_mismatch' ||
    haystack.includes('provider mismatch')
  ) {
    return 'Sign-in did not use the provider you selected. Please sign out and try again.';
  }

  if (
    normalizedCode === 'access_denied' ||
    haystack.includes('access denied') ||
    haystack.includes('user denied') ||
    haystack.includes('cancelled') ||
    haystack.includes('canceled')
  ) {
    return 'Sign-in was cancelled. You can try again whenever you are ready.';
  }

  if (
    haystack.includes('provider is not enabled') ||
    haystack.includes('unsupported provider')
  ) {
    return 'This sign-in provider is not enabled for Mavly yet. Please try the other option or contact support.';
  }

  if (
    haystack.includes('redirect uri mismatch') ||
    haystack.includes('invalid redirect') ||
    haystack.includes('redirect url') ||
    haystack.includes('redirect to')
  ) {
    return 'The sign-in provider is not configured for Mavly’s callback address. Please contact support.';
  }

  if (
    haystack.includes('invalid client') ||
    haystack.includes('client id') ||
    haystack.includes('client secret') ||
    haystack.includes('unauthorized client')
  ) {
    return 'The sign-in provider credentials are not accepted. Please contact support.';
  }

  if (
    haystack.includes('identity already exists') ||
    haystack.includes('email exists') ||
    haystack.includes('already registered')
  ) {
    return 'This email is already connected to a different sign-in method. Sign in with the original provider or contact support.';
  }

  if (
    haystack.includes('code verifier') ||
    haystack.includes('code challenge') ||
    haystack.includes('both auth code and code verifier') ||
    haystack.includes('flow state') ||
    haystack.includes('invalid request') ||
    haystack.includes('expired') ||
    haystack.includes('reused')
  ) {
    return 'This sign-in link is no longer valid. Please return to the login page and try again.';
  }

  if (
    haystack.includes('failed to fetch') ||
    haystack.includes('network') ||
    haystack.includes('timeout')
  ) {
    return 'We could not reach the authentication service. Check your connection and try again.';
  }

  if (
    haystack.includes('email not confirmed')
  ) {
    return 'Your email address is not confirmed yet. Please confirm it and try again.';
  }

  if (
    haystack.includes('unreserved auth signup') ||
    haystack.includes('verified ip intelligence') ||
    haystack.includes('security challenge')
  ) {
    return 'Your sign-up verification expired before completion. Please return to the login page and try again.';
  }

  if (
    haystack.includes('rate limit') ||
    haystack.includes('too many')
  ) {
    return 'Too many sign-up attempts from this connection. Please wait a moment and try again.';
  }

  if (haystack.includes('disposable')) {
    return 'Disposable email addresses are not supported. Please use a permanent email address.';
  }

  if (
    haystack.includes('bad oauth state') ||
    haystack.includes('bad oauth callback')
  ) {
    return 'The sign-in session expired or was interrupted. Please return to the login page and try again.';
  }

  if (
    normalizedCode === 'server error' ||
    normalizedCode === 'server_error' ||
    normalizedCode === 'unexpected_failure' ||
    haystack.includes('database error saving new user') ||
    haystack.includes('error running hook') ||
    haystack.includes('signup security verification')
  ) {
    return 'We could not finish creating your account right now. Please return to the login page and try again.';
  }

  return 'We could not complete sign-in. Please return to the login page and try again.';
}
