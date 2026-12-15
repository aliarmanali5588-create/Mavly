export interface ClientDeviceSignals {
  screen: string;
  timezone: string;
  platform: string;
  language: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  touchPoints?: number;
  canvasHash?: string;
  webglRenderer?: string;
  clientStorageId?: string;
}

const CLIENT_ANCHOR_KEY = 'mavly:device_anchor';
const DEVICE_LIMIT_ATTEMPT_KEY = 'mavly:device_limit_attempt';
const DEVICE_SIGNUP_RESERVATION_KEY = 'mavly:device_signup_reservation';

function setDeviceLimitAttempt(value: boolean): void {
  try {
    if (value) {
      window.sessionStorage.setItem(DEVICE_LIMIT_ATTEMPT_KEY, '1');
    } else {
      window.sessionStorage.removeItem(DEVICE_LIMIT_ATTEMPT_KEY);
    }
  } catch {
    // The Supabase Auth hook remains authoritative when storage is unavailable.
  }
}

export function consumeDeviceLimitAttempt(): boolean {
  try {
    const attempted =
      window.sessionStorage.getItem(DEVICE_LIMIT_ATTEMPT_KEY) === '1';
    window.sessionStorage.removeItem(DEVICE_LIMIT_ATTEMPT_KEY);
    return attempted;
  } catch {
    return false;
  }
}

export async function releaseDeviceSignupReservation(): Promise<void> {
  let reservationId: string | null = null;
  try {
    reservationId = window.sessionStorage.getItem(
      DEVICE_SIGNUP_RESERVATION_KEY
    );
    window.sessionStorage.removeItem(DEVICE_SIGNUP_RESERVATION_KEY);
  } catch {
    return;
  }
  if (!reservationId) return;

  try {
    const response = await fetch('/api/security/device/cancel', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({ reservationId }),
    });
    if (!response.ok) {
      console.warn(
        '[device-security] reservation cleanup was not confirmed; it will expire automatically.'
      );
    }
  } catch (error) {
    console.warn(
      '[device-security] reservation cleanup failed; it will expire automatically.',
      error
    );
  }
}

async function sha256Hex(input: string): Promise<string | undefined> {
  try {
    if (!window.crypto?.subtle) return undefined;
    const data = new TextEncoder().encode(input);
    const digest = await window.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

function getOrCreateClientAnchor(): string | undefined {
  try {
    let existing = window.localStorage.getItem(CLIENT_ANCHOR_KEY);
    if (!existing && window.crypto?.randomUUID) {
      existing = window.crypto.randomUUID();
      window.localStorage.setItem(CLIENT_ANCHOR_KEY, existing);
    }
    return existing ?? undefined;
  } catch {
    return undefined;
  }
}

function getWebglRenderer(): string | undefined {
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl') ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return undefined;
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      if (typeof renderer === 'string' && renderer.trim()) {
        return renderer.trim().slice(0, 120);
      }
    }
    const vendor = gl.getParameter(gl.RENDERER);
    return typeof vendor === 'string' ? vendor.trim().slice(0, 120) : undefined;
  } catch {
    return undefined;
  }
}

async function getCanvasHash(): Promise<string | undefined> {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 40;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.textBaseline = 'top';
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#576A5A';
    ctx.fillRect(4, 4, 48, 24);
    ctx.fillStyle = '#181C19';
    ctx.fillText('mavly-device-check', 10, 10);
    return await sha256Hex(canvas.toDataURL());
  } catch {
    return undefined;
  }
}

export async function collectDeviceSignals(): Promise<ClientDeviceSignals> {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    userAgentData?: { platform?: string };
  };
  const timezone =
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown';
  const screenStr = `${window.screen.width}x${window.screen.height}x${window.screen.colorDepth}`;
  const platform =
    nav.userAgentData?.platform || nav.platform || 'unknown';
  const [canvasHash] = await Promise.all([getCanvasHash()]);

  return {
    screen: screenStr,
    timezone,
    platform,
    language: nav.language || 'unknown',
    hardwareConcurrency:
      typeof nav.hardwareConcurrency === 'number'
        ? nav.hardwareConcurrency
        : undefined,
    deviceMemory:
      typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    touchPoints:
      typeof nav.maxTouchPoints === 'number' ? nav.maxTouchPoints : undefined,
    canvasHash,
    webglRenderer: getWebglRenderer(),
    clientStorageId: getOrCreateClientAnchor(),
  };
}

export interface DeviceCheckResult {
  allowed: boolean;
  errorCode?: string;
  errorMessage?: string;
  accountCount?: number;
  maxAccounts?: number;
  reservationId?: string;
  riskScore?: number;
}

interface SignupChallenge {
  nonce: string;
  difficultyBits: number;
}

async function findChallengeProof(
  nonce: string,
  difficultyBits: number
): Promise<number | null> {
  for (let counter = 0; counter < 16_777_216; counter += 1) {
    const digestHex = await sha256Hex(`${nonce}:${counter}`);
    if (!digestHex) return null;
    const fullBytes = Math.floor(difficultyBits / 8);
    const remainingBits = difficultyBits % 8;
    const digest = digestHex.match(/../g)?.map((part) => parseInt(part, 16));
    if (
      digest &&
      digest.slice(0, fullBytes).every((byte) => byte === 0) &&
      (remainingBits === 0 ||
        (digest[fullBytes]! >>> (8 - remainingBits)) === 0)
    ) {
      return counter;
    }
    if (counter > 0 && counter % 1024 === 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }
  }
  return null;
}

async function completeSignupChallenge(
  reservationId: string,
  challenge: SignupChallenge
): Promise<boolean> {
  const counter = await findChallengeProof(
    challenge.nonce,
    challenge.difficultyBits
  );
  if (counter === null) return false;

  const response = await fetch('/api/security/device/challenge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      reservationId,
      nonce: challenge.nonce,
      counter,
    }),
  });
  const payload = (await response.json().catch(() => null)) as {
    data?: { verified?: boolean } | null;
  } | null;
  return response.ok && payload?.data?.verified === true;
}

export async function precheckDeviceEligibility(params: {
  email?: string;
  authProvider: string;
}): Promise<DeviceCheckResult> {
  const signals = await collectDeviceSignals();
  let response: Response;
  try {
    response = await fetch('/api/security/device/precheck', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({
        signals,
        email: params.email,
        authProvider: params.authProvider,
      }),
    });
  } catch {
    void releaseDeviceSignupReservation();
    return {
      allowed: false,
      errorCode: 'DEVICE_SECURITY_UNAVAILABLE',
      errorMessage:
        'Signup security could not be verified. Existing accounts can still sign in.',
    };
  }

  const payload = (await response.json().catch(() => null)) as {
    errors?: { errorCode?: string; errorMessage?: string } | null;
    data?: {
      allowed?: boolean;
      accountCount?: number;
      maxAccounts?: number;
      reservationId?: string;
      riskScore?: number;
      challengeRequired?: boolean;
      challenge?: SignupChallenge | null;
    } | null;
  } | null;

  if (!response.ok || payload?.errors) {
    const errorCode =
      payload?.errors?.errorCode ?? `HTTP_${response.status}`;
    /* IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
    setDeviceLimitAttempt(errorCode === 'DEVICE_ACCOUNT_LIMIT_REACHED');
    */
    // IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED: Deactivated to prevent modal display
    setDeviceLimitAttempt(false);
    try {
      window.sessionStorage.removeItem(DEVICE_SIGNUP_RESERVATION_KEY);
    } catch {
      // The server-side reservation remains bounded by its expiry.
    }
    return {
      allowed: false,
      errorCode,
      errorMessage:
        payload?.errors?.errorMessage ?? 'Unable to verify device eligibility.',
      accountCount: payload?.data?.accountCount,
      maxAccounts: payload?.data?.maxAccounts,
    };
  }

  setDeviceLimitAttempt(false);
  try {
    window.sessionStorage.removeItem(DEVICE_SIGNUP_RESERVATION_KEY);
    const reservationId = payload?.data?.reservationId;
    if (typeof reservationId === 'string') {
      window.sessionStorage.setItem(
        DEVICE_SIGNUP_RESERVATION_KEY,
        reservationId
      );
    }

    if (
      payload?.data?.challengeRequired &&
      reservationId &&
      payload.data.challenge
    ) {
      const verified = await completeSignupChallenge(
        reservationId,
        payload.data.challenge
      );
      if (!verified) {
        void releaseDeviceSignupReservation();
        return {
          allowed: false,
          errorCode: 'SECURITY_CHALLENGE_FAILED',
          errorMessage:
            'Additional security verification could not be completed. Please try again.',
        };
      }
    }
  } catch {
    void releaseDeviceSignupReservation();
    return {
      allowed: false,
      errorCode: 'DEVICE_SECURITY_STORAGE_UNAVAILABLE',
      errorMessage:
        'Signup security could not be verified. Please try again shortly.',
    };
  }
  return {
    allowed: payload?.data?.allowed !== false,
    accountCount: payload?.data?.accountCount,
    maxAccounts: payload?.data?.maxAccounts,
    reservationId: payload?.data?.reservationId,
    riskScore: payload?.data?.riskScore,
  };
}

export async function recordDeviceSession(params: {
  accessToken: string;
  authProvider?: string;
}): Promise<DeviceCheckResult> {
  const signals = await collectDeviceSignals();
  const response = await fetch('/api/security/device/login', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    credentials: 'include',
    body: JSON.stringify({
      signals,
      authProvider: params.authProvider ?? 'session',
    }),
  });

  const payload = (await response.json().catch(() => null)) as {
    errors?: { errorCode?: string; errorMessage?: string } | null;
    data?: {
      allowed?: boolean;
      accountCount?: number;
      maxAccounts?: number;
    } | null;
  } | null;

  if (!response.ok || payload?.errors) {
    return {
      allowed: false,
      errorCode: payload?.errors?.errorCode ?? `HTTP_${response.status}`,
      errorMessage:
        payload?.errors?.errorMessage ??
        'Device security activity could not be recorded.',
      accountCount: payload?.data?.accountCount,
      maxAccounts: payload?.data?.maxAccounts,
    };
  }

  return {
    allowed: payload?.data?.allowed !== false,
    accountCount: payload?.data?.accountCount,
    maxAccounts: payload?.data?.maxAccounts,
  };
}
