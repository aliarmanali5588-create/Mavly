import { AdminApiError, requestAdminJson } from './adminAnalyticsApi';

export interface AdminSecurityDevice {
  id: string;
  userAgentFamily: string;
  maxAccounts: number;
  exceptionGranted: boolean;
  exceptionReason: string | null;
  riskScore: number;
  isFlagged: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface AdminSecurityAccount {
  deviceId: string;
  userId: string;
  authProvider: string;
  emailDomain: string | null;
  status: string;
  firstLinkedAt: string;
  lastSeenAt: string;
}

export interface AdminSecurityEvent {
  id: string;
  deviceId: string | null;
  userId: string | null;
  eventType: string;
  severity: string;
  riskScore: number;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface AdminSignupAttempt {
  id: string;
  deviceId: string | null;
  userId: string | null;
  emailDomain: string | null;
  authProvider: string;
  outcome: string;
  riskScore: number;
  riskFlags: string[];
  createdAt: string;
}

export interface AdminDeviceSecurityData {
  devices: AdminSecurityDevice[];
  accounts: AdminSecurityAccount[];
  events: AdminSecurityEvent[];
  attempts: AdminSignupAttempt[];
}

function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AdminApiError(
      502,
      'INVALID_SECURITY_RESPONSE',
      'The security registry returned an invalid response.'
    );
  }
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new AdminApiError(
      502,
      'INVALID_SECURITY_RESPONSE',
      `The security registry returned an invalid ${field}.`
    );
  }
  return value;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numberValue(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AdminApiError(
      502,
      'INVALID_SECURITY_RESPONSE',
      `The security registry returned an invalid ${field}.`
    );
  }
  return value;
}

function arrayValue<T>(
  value: unknown,
  field: string,
  map: (entry: unknown) => T
): T[] {
  if (!Array.isArray(value)) {
    throw new AdminApiError(
      502,
      'INVALID_SECURITY_RESPONSE',
      `The security registry returned an invalid ${field} list.`
    );
  }
  return value.map(map);
}

function mapDevice(value: unknown): AdminSecurityDevice {
  const row = objectValue(value);
  return {
    id: stringValue(row.id, 'device ID'),
    userAgentFamily: stringValue(row.user_agent_family, 'browser family'),
    maxAccounts: numberValue(row.max_accounts, 'account limit'),
    exceptionGranted: row.exception_granted === true,
    exceptionReason: optionalString(row.exception_reason),
    riskScore: numberValue(row.risk_score, 'risk score'),
    isFlagged: row.is_flagged === true,
    firstSeenAt: stringValue(row.first_seen_at, 'first seen time'),
    lastSeenAt: stringValue(row.last_seen_at, 'last seen time'),
  };
}

function mapAccount(value: unknown): AdminSecurityAccount {
  const row = objectValue(value);
  return {
    deviceId: stringValue(row.device_id, 'account device ID'),
    userId: stringValue(row.user_id, 'account user ID'),
    authProvider: stringValue(row.auth_provider, 'account provider'),
    emailDomain: optionalString(row.email_domain),
    status: stringValue(row.status, 'account status'),
    firstLinkedAt: stringValue(row.first_linked_at, 'account link time'),
    lastSeenAt: stringValue(row.last_seen_at, 'account last seen time'),
  };
}

function mapEvent(value: unknown): AdminSecurityEvent {
  const row = objectValue(value);
  return {
    id: stringValue(row.id, 'event ID'),
    deviceId: optionalString(row.device_id),
    userId: optionalString(row.user_id),
    eventType: stringValue(row.event_type, 'event type'),
    severity: stringValue(row.severity, 'event severity'),
    riskScore: numberValue(row.risk_score, 'event risk score'),
    details: objectValue(row.details),
    createdAt: stringValue(row.created_at, 'event time'),
  };
}

function mapAttempt(value: unknown): AdminSignupAttempt {
  const row = objectValue(value);
  if (
    !Array.isArray(row.risk_flags) ||
    !row.risk_flags.every((flag) => typeof flag === 'string')
  ) {
    throw new AdminApiError(
      502,
      'INVALID_SECURITY_RESPONSE',
      'The security registry returned invalid signup risk flags.'
    );
  }
  return {
    id: stringValue(row.id, 'signup attempt ID'),
    deviceId: optionalString(row.device_id),
    userId: optionalString(row.user_id),
    emailDomain: optionalString(row.email_domain),
    authProvider: stringValue(row.auth_provider, 'signup provider'),
    outcome: stringValue(row.outcome, 'signup outcome'),
    riskScore: numberValue(row.risk_score, 'signup risk score'),
    riskFlags: row.risk_flags as string[],
    createdAt: stringValue(row.created_at, 'signup attempt time'),
  };
}

export async function fetchAdminDeviceSecurity(
  accessToken: string,
  signal?: AbortSignal
): Promise<AdminDeviceSecurityData> {
  const payload = objectValue(
    await requestAdminJson<unknown>('/api/admin/security/devices', accessToken, {
      signal,
    })
  );
  return {
    devices: arrayValue(payload.devices, 'device', mapDevice),
    accounts: arrayValue(payload.accounts, 'account', mapAccount),
    events: arrayValue(payload.events, 'event', mapEvent),
    attempts: arrayValue(payload.attempts, 'signup attempt', mapAttempt),
  };
}

export async function grantAdminDeviceException(
  accessToken: string,
  deviceId: string,
  maxAccounts: number,
  reason: string
): Promise<void> {
  await requestAdminJson<unknown>(
    `/api/admin/security/devices/${encodeURIComponent(deviceId)}/exception`,
    accessToken,
    {
      method: 'POST',
      body: { maxAccounts, reason },
    }
  );
}
