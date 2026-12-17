import type { CloudflareClient, CloudflareDnsRecord } from './cloudflareClient.ts';
import type { CloudflareConfig } from './config.ts';

/**
 * Namespace safety and idempotent DNS record reconciliation.
 *
 * Mavly only ever writes CNAME records for `<project>.sites.mavly.xyz` inside
 * its own zone. Unmanaged records are never modified or deleted.
 */

export const RESERVED_LABELS = new Set([
  'www',
  'mail',
  'email',
  'smtp',
  'imap',
  'pop',
  'mx',
  'api',
  'admin',
  'app',
  'dashboard',
  'auth',
  'cdn',
  'static',
  'assets',
  'root',
]);

export interface HostnameCheck {
  ok: boolean;
  hostname: string;
  label: string | null;
  reason?:
    | 'INVALID_SYNTAX'
    | 'OUTSIDE_NAMESPACE'
    | 'ROOT_OR_APEX'
    | 'RESERVED_LABEL'
    | 'CONFIG_UNAVAILABLE';
  message: string;
}

export function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.$/, '');
}

export function validateCustomerHostname(
  raw: string,
  config: Pick<CloudflareConfig, 'customerSubdomainSuffix'>
): HostnameCheck {
  const hostname = normalizeHostname(raw);
  const suffix = config.customerSubdomainSuffix;
  if (!hostname || hostname.length > 253 || /[\s/:?#@]/.test(hostname)) {
    return {
      ok: false,
      hostname,
      label: null,
      reason: 'INVALID_SYNTAX',
      message: 'The hostname is not a valid DNS name.',
    };
  }
  if (!suffix) {
    return {
      ok: false,
      hostname,
      label: null,
      reason: 'CONFIG_UNAVAILABLE',
      message: 'The customer subdomain suffix is not configured.',
    };
  }
  if (!hostname.endsWith(`.${suffix}`)) {
    return {
      ok: false,
      hostname,
      label: null,
      reason: 'OUTSIDE_NAMESPACE',
      message: `Only hostnames under ${suffix} can be managed automatically.`,
    };
  }
  const label = hostname.slice(0, -(suffix.length + 1));
  if (!label || label.includes('.')) {
    return {
      ok: false,
      hostname,
      label: label || null,
      reason: 'ROOT_OR_APEX',
      message: 'The hostname must have exactly one label before the customer suffix.',
    };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
    return {
      ok: false,
      hostname,
      label,
      reason: 'INVALID_SYNTAX',
      message: 'The hostname label is not valid.',
    };
  }
  if (RESERVED_LABELS.has(label)) {
    return {
      ok: false,
      hostname,
      label,
      reason: 'RESERVED_LABEL',
      message: `The label "${label}" is reserved by Mavly.`,
    };
  }
  return { ok: true, hostname, label, message: '' };
}

export function ownershipComment(projectId: string): string {
  return `Managed by Mavly - project ${projectId}`;
}

export function isOwnedByProject(
  record: Pick<CloudflareDnsRecord, 'comment'>,
  projectId: string
): boolean {
  return (record.comment ?? '').trim() === ownershipComment(projectId);
}

export type ReconcileAction = 'created' | 'reused' | 'updated';

export interface ReconcileSuccess {
  ok: true;
  action: ReconcileAction;
  record: CloudflareDnsRecord;
}

export interface ReconcileFailure {
  ok: false;
  code:
    | 'DNS_CONFLICT_UNMANAGED'
    | 'DNS_CONFLICT_TYPE'
    | 'DNS_LOOKUP_FAILED'
    | 'DNS_CREATE_FAILED'
    | 'DNS_UPDATE_FAILED'
    | 'DNS_TARGET_MISSING'
    | 'NAMESPACE_REJECTED';
  message: string;
  recordId: string | null;
}

export type ReconcileResult = ReconcileSuccess | ReconcileFailure;

export interface ReconcileInput {
  hostname: string;
  target: string;
  projectId: string;
  storedRecordId: string | null;
}

function matchingName(record: CloudflareDnsRecord, hostname: string): boolean {
  return normalizeHostname(record.name) === hostname;
}

/**
 * Create, reuse or update exactly one Mavly-managed CNAME record.
 * A conflict returns an error and changes nothing.
 */
export async function reconcileCnameRecord(params: {
  client: CloudflareClient;
  config: CloudflareConfig;
  input: ReconcileInput;
}): Promise<ReconcileResult> {
  const { client, config, input } = params;
  const check = validateCustomerHostname(input.hostname, config);
  if (!check.ok) {
    return {
      ok: false,
      code: 'NAMESPACE_REJECTED',
      message: check.message,
      recordId: null,
    };
  }
  const hostname = check.hostname;
  const target = input.target.trim().toLowerCase().replace(/\.$/, '');
  if (!target) {
    return {
      ok: false,
      code: 'DNS_TARGET_MISSING',
      message: 'Totalum did not return a DNS target for this domain.',
      recordId: null,
    };
  }

  const listed = await client.listRecords({ name: hostname });
  if (!listed.ok) {
    return {
      ok: false,
      code: 'DNS_LOOKUP_FAILED',
      message: listed.error?.message ?? 'Cloudflare DNS records could not be read.',
      recordId: null,
    };
  }

  const records = (listed.data ?? []).filter((record) => matchingName(record, hostname));
  const incompatible = records.filter((record) => record.type !== 'CNAME');
  if (incompatible.length > 0) {
    return {
      ok: false,
      code: 'DNS_CONFLICT_TYPE',
      message: `An existing ${incompatible[0].type} record uses this hostname. Mavly will not remove it. Ask an administrator to review it.`,
      recordId: incompatible[0].id,
    };
  }

  const existing = records.find((record) => record.type === 'CNAME') ?? null;
  const comment = ownershipComment(input.projectId);

  if (!existing) {
    const created = await client.createRecord({
      type: 'CNAME',
      name: hostname,
      content: target,
      proxied: false,
      ttl: config.ttl,
      comment,
    });
    if (created.ok && created.data) {
      return { ok: true, action: 'created', record: created.data };
    }
    // The create may have succeeded while the response was lost. Look again
    // before reporting failure so a retry never creates a second record.
    const recovered = await client.listRecords({ name: hostname, type: 'CNAME' });
    const match = (recovered.data ?? []).find(
      (record) =>
        matchingName(record, hostname) &&
        record.type === 'CNAME' &&
        record.content.trim().toLowerCase().replace(/\.$/, '') === target &&
        isOwnedByProject(record, input.projectId)
    );
    if (recovered.ok && match) {
      return { ok: true, action: 'reused', record: match };
    }
    return {
      ok: false,
      code: 'DNS_CREATE_FAILED',
      message: created.error?.message ?? 'Cloudflare could not create the DNS record.',
      recordId: null,
    };
  }

  const sameTarget =
    existing.content.trim().toLowerCase().replace(/\.$/, '') === target;
  const owned =
    isOwnedByProject(existing, input.projectId) ||
    (input.storedRecordId !== null && existing.id === input.storedRecordId);

  if (sameTarget && owned) {
    return { ok: true, action: 'reused', record: existing };
  }

  if (!owned) {
    return {
      ok: false,
      code: 'DNS_CONFLICT_UNMANAGED',
      message:
        'A DNS record for this hostname exists but was not created by Mavly. Mavly will not overwrite it. Ask an administrator to review it.',
      recordId: existing.id,
    };
  }

  if (!sameTarget) {
    const updated = await client.updateRecord(existing.id, {
      type: 'CNAME',
      name: hostname,
      content: target,
      proxied: false,
      ttl: config.ttl,
      comment,
    });
    if (updated.ok && updated.data) {
      return { ok: true, action: 'updated', record: updated.data };
    }
    return {
      ok: false,
      code: 'DNS_UPDATE_FAILED',
      message: updated.error?.message ?? 'Cloudflare could not update the DNS record.',
      recordId: existing.id,
    };
  }

  return { ok: true, action: 'reused', record: existing };
}

export interface ManagedRecordLookup {
  ok: boolean;
  record: CloudflareDnsRecord | null;
  code?: 'DNS_LOOKUP_FAILED' | 'DNS_RECORD_NOT_FOUND' | 'DNS_OWNERSHIP_UNVERIFIED';
  message?: string;
}

/**
 * Confirm a record is present, has the stored id and still carries the Mavly
 * ownership comment. Anything else blocks deletion.
 */
export async function findManagedRecord(params: {
  client: CloudflareClient;
  hostname: string;
  projectId: string;
  storedRecordId: string | null;
}): Promise<ManagedRecordLookup> {
  if (!params.storedRecordId) {
    return {
      ok: false,
      record: null,
      code: 'DNS_OWNERSHIP_UNVERIFIED',
      message: 'No Mavly-managed DNS record id is stored for this domain.',
    };
  }
  const listed = await params.client.listRecords({
    name: normalizeHostname(params.hostname),
  });
  if (!listed.ok) {
    return {
      ok: false,
      record: null,
      code: 'DNS_LOOKUP_FAILED',
      message: listed.error?.message ?? 'Cloudflare DNS records could not be read.',
    };
  }
  const record =
    (listed.data ?? []).find((entry) => entry.id === params.storedRecordId) ?? null;
  if (!record) {
    return {
      ok: false,
      record: null,
      code: 'DNS_RECORD_NOT_FOUND',
      message: 'The stored Cloudflare record is no longer present.',
    };
  }
  if (!isOwnedByProject(record, params.projectId)) {
    return {
      ok: false,
      record,
      code: 'DNS_OWNERSHIP_UNVERIFIED',
      message: 'The Cloudflare record ownership marker does not match this project.',
    };
  }
  return { ok: true, record };
}
